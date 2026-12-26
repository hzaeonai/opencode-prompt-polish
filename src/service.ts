/** Server half orchestration: settings persistence, model routing, and guarded rewrites. */

import { REQUEST_TIMEOUT_MS, requestCustomText } from "./custom.ts"
import { PromptPolishError, describeError } from "./errors.ts"
import { DRAFT_LIMIT, buildNativePrompt, codePointLength, normalizeRewrite } from "./prompt.ts"
import {
  SETTINGS_STORAGE_KEY,
  isAction,
  normalizeSettings,
  validateCustomSettings,
  validateSettings,
} from "./settings.ts"
import type { Action, Mode, PluginSettings, SettingsResult } from "./settings.ts"

export interface ModelSelection {
  providerID: string
  modelID: string
  variant?: string
}

export interface RefineInput {
  text: string
  action: Action
  selection: ModelSelection
}

export interface RefineResult {
  ok: boolean
  text: string
  action: Action
  mode: Mode
  providerID: string
  modelID: string
  variant: string
  error: string
}

export interface StorageLike {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  remove(key: string): Promise<void>
}

interface NativeGenerateInput {
  model: { providerID: string; id: string; variant?: string }
  prompt: string
}

export interface BackendContext {
  options?: unknown
  storage: StorageLike
  experimental?: {
    generate?: {
      text?: (input: NativeGenerateInput) => Promise<{ text?: unknown }>
    }
  }
}

export interface BackendDependencies {
  timeoutMs?: number
  fetch?: typeof fetch
  env?: Record<string, string | undefined>
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new PromptPolishError(`模型请求超时（${Math.round(timeoutMs / 1000)} 秒），草稿保持不变。`, "TIMEOUT"))
    }, timeoutMs)
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

function selectionOf(value: unknown): ModelSelection | undefined {
  if (!value || typeof value !== "object") return undefined
  const raw = value as Record<string, unknown>
  if (typeof raw.providerID !== "string" || typeof raw.modelID !== "string") return undefined
  const providerID = raw.providerID.trim()
  const modelID = raw.modelID.trim()
  const variant = typeof raw.variant === "string" ? raw.variant.trim() : ""
  if (!providerID || !modelID || providerID.length > 256 || modelID.length > 256) return undefined
  return variant ? { providerID, modelID, variant } : { providerID, modelID }
}

/** Framework-free backend, also used by the server plugin and direct tests. */
export class PromptPolishBackend {
  private readonly ctx: BackendContext
  private readonly base: PluginSettings
  private readonly timeoutMs: number
  private readonly fetchImpl: typeof fetch | undefined
  private readonly env: Record<string, string | undefined> | undefined

  constructor(ctx: BackendContext, dependencies: BackendDependencies = {}) {
    this.ctx = ctx
    this.base = normalizeSettings(ctx.options)
    this.timeoutMs = dependencies.timeoutMs ?? REQUEST_TIMEOUT_MS
    this.fetchImpl = dependencies.fetch
    this.env = dependencies.env
  }

  baseSettings(): PluginSettings {
    return normalizeSettings(this.base)
  }

  private async readStored(): Promise<PluginSettings | undefined> {
    const value = await this.ctx.storage.get(SETTINGS_STORAGE_KEY)
    if (value === undefined || value === null) return undefined
    return normalizeSettings(value)
  }

  async effectiveSettings(): Promise<PluginSettings> {
    return (await this.readStored()) ?? this.baseSettings()
  }

  async getSettings(): Promise<SettingsResult> {
    try {
      const stored = await this.readStored()
      return { ok: true, settings: stored ?? this.baseSettings(), saved: stored !== undefined, error: "" }
    } catch (error) {
      return {
        ok: false,
        settings: this.baseSettings(),
        saved: false,
        error: `读取设置失败：${describeError(error)}`,
      }
    }
  }

  async updateSettings(value: unknown): Promise<SettingsResult> {
    const next = normalizeSettings(value)
    const invalid = validateSettings(next)
    if (invalid) {
      let current = this.baseSettings()
      try {
        current = await this.effectiveSettings()
      } catch {
        // The validation error is the actionable message.
      }
      return { ok: false, settings: current, saved: false, error: invalid }
    }
    try {
      await this.ctx.storage.set(SETTINGS_STORAGE_KEY, next)
      return { ok: true, settings: next, saved: true, error: "" }
    } catch (error) {
      let current = this.baseSettings()
      try {
        current = await this.effectiveSettings()
      } catch {
        // Report the write failure below.
      }
      return { ok: false, settings: current, saved: false, error: `保存设置失败：${describeError(error)}` }
    }
  }

  async resetSettings(): Promise<SettingsResult> {
    try {
      await this.ctx.storage.remove(SETTINGS_STORAGE_KEY)
      return { ok: true, settings: this.baseSettings(), saved: false, error: "" }
    } catch (error) {
      let current = this.baseSettings()
      try {
        current = await this.effectiveSettings()
      } catch {
        // Report the removal failure below.
      }
      return { ok: false, settings: current, saved: false, error: `恢复默认设置失败：${describeError(error)}` }
    }
  }

  private failure(action: Action, mode: Mode, error: unknown): RefineResult {
    return {
      ok: false,
      text: "",
      action,
      mode,
      providerID: "",
      modelID: "",
      variant: "",
      error: describeError(error),
    }
  }

  private async nativeRefine(
    action: Action,
    text: string,
    selection: ModelSelection | undefined,
  ): Promise<{ text: string; providerID: string; modelID: string; variant: string }> {
    if (!selection) {
      throw new PromptPolishError("当前输入框没有可用的模型选择，请先选择模型或切换到自定义模式。", "MODEL_UNAVAILABLE")
    }
    const owner = this.ctx.experimental?.generate
    const generate = owner?.text
    if (!owner || typeof generate !== "function") {
      throw new PromptPolishError("当前 OpenCode 版本不支持跟随输入框模型，请切换到自定义模式或升级 OpenCode。", "NATIVE_UNAVAILABLE")
    }
    const model = selection.variant
      ? { providerID: selection.providerID, id: selection.modelID, variant: selection.variant }
      : { providerID: selection.providerID, id: selection.modelID }
    const generated = await withTimeout(
      Promise.resolve().then(() => generate.call(owner, {
        model,
        prompt: buildNativePrompt(action, text),
      })),
      this.timeoutMs,
    )
    const raw = generated && typeof generated === "object" ? generated.text : undefined
    return {
      text: normalizeRewrite(raw, text, action),
      providerID: selection.providerID,
      modelID: selection.modelID,
      variant: selection.variant ?? "",
    }
  }

  private async customRefine(
    action: Action,
    text: string,
    settings: PluginSettings,
    signal?: AbortSignal,
  ): Promise<{ text: string; providerID: string; modelID: string; variant: string }> {
    const invalid = validateCustomSettings(settings.custom)
    if (invalid) throw new PromptPolishError(invalid, "INVALID_CUSTOM_SETTINGS")
    const raw = await requestCustomText(settings.custom, action, text, {
      timeoutMs: this.timeoutMs,
      signal,
      fetch: this.fetchImpl,
      env: this.env,
    })
    return {
      text: normalizeRewrite(raw, text, action),
      providerID: "custom",
      modelID: settings.custom.model,
      variant: settings.custom.reasoningEffort,
    }
  }

  async refine(input: RefineInput, signal?: AbortSignal): Promise<RefineResult> {
    const action: Action = isAction(input?.action) ? input.action : "polish"
    let mode: Mode = "current"
    try {
      if (Array.isArray(input) || !input || typeof input !== "object") {
        throw new PromptPolishError("润色请求格式不正确。", "INVALID_INPUT")
      }
      if (!isAction(input.action)) throw new PromptPolishError("按钮动作无效。", "INVALID_ACTION")
      const text = typeof input.text === "string" ? input.text : ""
      if (!text.trim()) throw new PromptPolishError("输入框草稿为空。", "EMPTY_DRAFT")
      if (codePointLength(text) > DRAFT_LIMIT) {
        throw new PromptPolishError(`草稿超过 ${DRAFT_LIMIT} 字，请缩短后再试。`, "DRAFT_TOO_LONG")
      }
      if (signal?.aborted) throw new PromptPolishError("请求已取消。", "ABORTED")

      const settings = await this.effectiveSettings()
      mode = settings.mode
      const result =
        settings.mode === "custom"
          ? await this.customRefine(action, text, settings, signal)
          : await this.nativeRefine(action, text, selectionOf(input.selection))
      return { ok: true, action, mode, ...result, error: "" }
    } catch (error) {
      return this.failure(action, mode, error)
    }
  }
}
