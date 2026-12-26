/** Plugin settings: normalization, validation, and credential policy. */

export const ACTIONS = ["polish", "expand"] as const
export type Action = (typeof ACTIONS)[number]

export const MODES = ["current", "custom"] as const
export type Mode = (typeof MODES)[number]

export const REASONING_EFFORTS = ["off", "low", "medium", "high"] as const
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number]

export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return value === "off" || value === "low" || value === "medium" || value === "high"
}

/** Normalize legacy/free-form values to the shared four-level selector; empty/default/unknown -> off. */
export function normalizeReasoningEffort(value: unknown): ReasoningEffort {
  if (typeof value !== "string") return "off"
  const effort = value.trim().toLowerCase()
  return isReasoningEffort(effort) ? effort : "off"
}

export const API_KEY_ENV_NAME = "OPENCODE_PROMPT_POLISH_API_KEY"
/** Official Secrets limit: 2560 UTF-8 bytes, not UTF-16 code units. */
export const API_KEY_MAX_LENGTH = 2560
/** Strict dotted-quad IPv4 loopback: every octet must be 0-255. */
const LOOPBACK_IPV4 = /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/

export interface CustomSettings {
  /** OpenAI-compatible endpoint or base URL. */
  url: string
  /** Model ID sent in the request body. */
  model: string
  /** Optional provider-specific reasoning_effort; off omits the field. */
  reasoningEffort: ReasoningEffort
}

export interface PluginSettings {
  action: Action
  mode: Mode
  custom: CustomSettings
}

export interface SettingsResult {
  ok: boolean
  settings: PluginSettings
  saved: boolean
  apiKeySet: boolean
  error: string
}

export const SETTINGS_STORAGE_KEY = "settings:v1"

export const DEFAULT_SETTINGS: PluginSettings = Object.freeze({
  action: "polish",
  mode: "current",
  custom: Object.freeze({
    url: "",
    model: "",
    reasoningEffort: "off",
  }),
})

export function isAction(value: unknown): value is Action {
  return value === "polish" || value === "expand"
}

export function isMode(value: unknown): value is Mode {
  return value === "current" || value === "custom"
}

function clean(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : ""
}

/** Lenient normalization for config-file defaults and persisted records. Legacy apiKeyEnv is dropped. */
export function normalizeSettings(value: unknown): PluginSettings {
  const input = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  const custom =
    input.custom && typeof input.custom === "object" && !Array.isArray(input.custom)
      ? (input.custom as Record<string, unknown>)
      : {}
  return {
    action: isAction(input.action) ? input.action : DEFAULT_SETTINGS.action,
    mode: isMode(input.mode) ? input.mode : DEFAULT_SETTINGS.mode,
    custom: {
      url: clean(custom.url, 2048),
      model: clean(custom.model, 256),
      reasoningEffort: normalizeReasoningEffort(custom.reasoningEffort),
    },
  }
}

function hasControlCharacter(value: string): boolean {
  return /[\u0000-\u001f\u007f]/.test(value)
}

/** Returns a user-facing error for an API key value, or "" when acceptable. Never echoes the value. */
export function validateApiKey(value: string): string {
  if (Buffer.byteLength(value, "utf8") > API_KEY_MAX_LENGTH) {
    return `API Key 不能超过 ${API_KEY_MAX_LENGTH} 个 UTF-8 字节。`
  }
  if (/[\r\n\u0000]/.test(value)) return "API Key 不能包含换行或空字节。"
  return ""
}

/** A configured key may only travel over HTTPS or to a loopback HTTP endpoint. */
export function apiKeyAllowedForUrl(rawUrl: string): boolean {
  let url: URL
  try {
    url = new URL(rawUrl.trim())
  } catch {
    return false
  }
  if (url.protocol === "https:") return true
  if (url.protocol !== "http:") return false
  const host = url.hostname.toLowerCase()
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    host === "[::1]" ||
    LOOPBACK_IPV4.test(host)
  )
}

/** Check the custom endpoint fields. Returns a Chinese user-facing error, or an empty string. */
export function validateCustomSettings(custom: CustomSettings): string {
  if (!custom.url) return "自定义模式需要填写模型 URL。"
  if (!custom.model) return "自定义模式需要填写模型 ID。"
  let parsed: URL
  try {
    parsed = new URL(custom.url)
  } catch {
    return "模型 URL 格式不正确，请填写完整的 http:// 或 https:// 地址。"
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "模型 URL 只支持 http:// 或 https://。"
  }
  if (parsed.username || parsed.password) {
    return "模型 URL 不要包含用户名或密码，请改用 API Key。"
  }
  if (hasControlCharacter(custom.model)) return "模型 ID 不能包含控制字符。"
  if (!isReasoningEffort(custom.reasoningEffort)) return "推理强度无效。"
  return ""
}

/** Validate a complete settings update before saving. */
export function validateSettings(settings: PluginSettings): string {
  if (!isAction(settings.action)) return "按钮动作无效。"
  if (!isMode(settings.mode)) return "模型来源无效。"
  if (settings.mode === "custom") return validateCustomSettings(settings.custom)
  return ""
}

/** Custom mode is usable only when all required fields are valid. */
export function customReady(settings: PluginSettings): boolean {
  if (settings.mode !== "custom") return true
  return validateCustomSettings(settings.custom) === ""
}
