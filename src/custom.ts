/** Server-side transport for an explicit OpenAI-compatible Chat Completions endpoint. */

import { PromptPolishError, clipLine, describeError, redactSensitiveText } from "./errors.ts"
import { systemPrompt, userPrompt } from "./prompt.ts"
import { apiKeyAllowedForUrl, validateApiKey } from "./settings.ts"
import type { Action, CustomSettings } from "./settings.ts"
import { estimateModelUsage, type ModelUsage } from "./usage.ts"

export const REQUEST_TIMEOUT_MS = 90000

export interface CustomRequestOptions {
  timeoutMs?: number
  signal?: AbortSignal
  fetch?: typeof fetch
  apiKey?: string
}

export interface CustomTextResult {
  text: string
  usage: ModelUsage
}

/** Build the endpoint candidates without guessing provider APIs beyond Chat Completions. */
export function customEndpointCandidates(raw: string): string[] {
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  } catch {
    throw new PromptPolishError("模型 URL 格式不正确。", "INVALID_URL")
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new PromptPolishError("模型 URL 只支持 http:// 或 https://。", "INVALID_URL")
  }
  parsed.hash = ""
  const pathname = parsed.pathname.replace(/\/+$/g, "")
  const withPath = (next: string): string => {
    const copy = new URL(parsed.toString())
    copy.pathname = next || "/"
    return copy.toString()
  }

  if (/\/chat\/completions$/i.test(pathname)) return [parsed.toString()]
  if (/\/v\d+(?:\.\d+)?$/i.test(pathname)) return [withPath(`${pathname}/chat/completions`)]
  if (!pathname) return [withPath("/v1/chat/completions"), withPath("/chat/completions")]
  return [withPath(`${pathname}/chat/completions`), withPath(`${pathname}/v1/chat/completions`)]
}

function contentText(value: unknown): string {
  if (typeof value === "string") return value
  if (!Array.isArray(value)) return ""
  const parts: string[] = []
  for (const part of value) {
    if (typeof part === "string") parts.push(part)
    else if (part && typeof part === "object") {
      const text = (part as Record<string, unknown>).text
      if (typeof text === "string") parts.push(text)
    }
  }
  return parts.join("")
}

/** Extract final text from one Chat Completions response. Never returns reasoning fields as the answer. */
export function extractChatCompletion(data: unknown, secrets: readonly string[] = []): string {
  if (!data || typeof data !== "object") {
    throw new PromptPolishError("自定义模型响应不是合法 JSON 对象。", "INVALID_RESPONSE")
  }
  const payload = data as Record<string, unknown>
  const choices = Array.isArray(payload.choices) ? payload.choices : []
  const choice = choices[0] as Record<string, unknown> | undefined
  if (!choice) {
    const detail = redactSensitiveText(describeError((payload.error as unknown) ?? payload), secrets)
    throw new PromptPolishError(`自定义模型没有返回可用结果${detail ? `：${detail}` : "。"}`, "INVALID_RESPONSE")
  }
  const finish = typeof choice.finish_reason === "string" ? choice.finish_reason : ""
  if (finish === "length") {
    throw new PromptPolishError("模型输出达到长度上限而被截断，已取消写回。请换用输出上限更大的模型或缩短草稿。", "TRUNCATED")
  }
  if (finish === "content_filter") {
    throw new PromptPolishError("模型因内容策略没有完成输出，草稿保持不变。", "CONTENT_FILTER")
  }
  const message = choice.message && typeof choice.message === "object" ? (choice.message as Record<string, unknown>) : {}
  const text = contentText(message.content) || contentText(choice.text)
  if (!text.trim()) throw new PromptPolishError("自定义模型返回了空内容。", "EMPTY_OUTPUT")
  return text
}

function tokenCount(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined
  return Math.floor(value)
}

/** Prefer actual provider usage; return undefined when either side is absent. */
function providerUsage(data: unknown): ModelUsage | undefined {
  if (!data || typeof data !== "object") return undefined
  const usage = (data as Record<string, unknown>).usage
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return undefined
  const raw = usage as Record<string, unknown>
  const input = tokenCount(raw.prompt_tokens ?? raw.input_tokens)
  const output = tokenCount(raw.completion_tokens ?? raw.output_tokens)
  if (input === undefined || output === undefined) return undefined
  return { inputTokens: input, outputTokens: output, estimated: false }
}

function upstreamDetail(body: string, secrets: readonly string[] = []): string {
  if (!body.trim()) return ""
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>
    const nested = parsed.error ?? parsed
    return clipLine(redactSensitiveText(describeError(nested), secrets), 240)
  } catch {
    return clipLine(redactSensitiveText(body, secrets), 240)
  }
}

/**
 * Run one custom rewrite. A single logical request is sent: alternate candidate URLs are tried
 * only after a 404/405, before any model output exists.
 */
export async function requestCustomText(
  custom: CustomSettings,
  action: Action,
  draft: string,
  options: CustomRequestOptions = {},
): Promise<CustomTextResult> {
  const candidates = customEndpointCandidates(custom.url)
  const apiKey = (options.apiKey ?? "").trim()
  const secrets = apiKey ? [apiKey] : []
  const keyError = apiKey ? validateApiKey(apiKey) : ""
  if (keyError) throw new PromptPolishError(keyError, "INVALID_API_KEY")
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json",
  }
  if (apiKey) headers.authorization = `Bearer ${apiKey}`

  const messages = [
    { role: "system", content: systemPrompt(action) },
    { role: "user", content: userPrompt(action, draft) },
  ]
  const body: Record<string, unknown> = {
    model: custom.model,
    messages,
    stream: false,
  }
  const effort = custom.reasoningEffort.trim().toLowerCase()
  if (effort === "low" || effort === "medium" || effort === "high") body.reasoning_effort = effort

  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS
  const runFetch = options.fetch ?? fetch
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const parent = options.signal
  const onAbort = () => controller.abort()
  if (parent) {
    if (parent.aborted) controller.abort()
    else parent.addEventListener("abort", onAbort, { once: true })
  }

  let lastFallback: PromptPolishError | undefined
  try {
    for (let index = 0; index < candidates.length; index += 1) {
      if (parent?.aborted) throw new PromptPolishError("请求已取消。", "ABORTED")
      if (apiKey && !apiKeyAllowedForUrl(candidates[index]!)) {
        throw new PromptPolishError("已配置 API Key 时，自定义模型只允许 HTTPS 或本机回环 HTTP 地址。", "INSECURE_ENDPOINT")
      }
      let response: Response
      try {
        response = await runFetch(candidates[index]!, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: controller.signal,
          redirect: "error",
        })
      } catch (error) {
        if (timedOut) {
          throw new PromptPolishError(`自定义模型请求超时（${Math.round(timeoutMs / 1000)} 秒）。`, "TIMEOUT")
        }
        if (parent?.aborted) throw new PromptPolishError("请求已取消。", "ABORTED")
        throw new PromptPolishError(`无法连接自定义模型：${redactSensitiveText(describeError(error), secrets)}`, "NETWORK")
      }

      let rawBody = ""
      try {
        rawBody = await response.text()
      } catch (error) {
        if (timedOut) {
          throw new PromptPolishError(`自定义模型请求超时（${Math.round(timeoutMs / 1000)} 秒）。`, "TIMEOUT")
        }
        if (parent?.aborted) throw new PromptPolishError("请求已取消。", "ABORTED")
        throw new PromptPolishError(`读取自定义模型响应失败：${redactSensitiveText(describeError(error), secrets)}`, "NETWORK")
      }

      if ((response.status === 404 || response.status === 405) && index < candidates.length - 1) {
        lastFallback = new PromptPolishError(`自定义模型返回 HTTP ${response.status}。`, "UPSTREAM_HTTP")
        continue
      }
      if (!response.ok) {
        const detail = upstreamDetail(rawBody, secrets)
        throw new PromptPolishError(
          `自定义模型返回 HTTP ${response.status}${detail ? `：${detail}` : ""}`,
          "UPSTREAM_HTTP",
          response.status,
        )
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(rawBody)
      } catch {
        throw new PromptPolishError("自定义模型响应不是合法 JSON。", "INVALID_RESPONSE")
      }
      const text = extractChatCompletion(parsed, secrets)
      const usage =
        providerUsage(parsed) ??
        estimateModelUsage(
          messages.map((message) => message.content).join("\n"),
          text,
        )
      return { text, usage }
    }
    throw lastFallback ?? new PromptPolishError("自定义模型没有可用端点。", "INVALID_URL")
  } finally {
    clearTimeout(timer)
    parent?.removeEventListener("abort", onAbort)
  }
}
