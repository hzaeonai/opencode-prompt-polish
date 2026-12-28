/** Server half orchestration: settings, credential memory, model routing, guarded rewrites and local usage aggregates. */

import { REQUEST_TIMEOUT_MS, requestCustomText } from "./custom.ts"
import { PromptPolishError, describeError } from "./errors.ts"
import { DRAFT_LIMIT, buildNativePrompt, codePointLength, normalizeRewrite } from "./prompt.ts"
import {
  API_KEY_ENV_NAME,
  SETTINGS_STORAGE_KEY,
  isAction,
  normalizeSettings,
  validateApiKey,
  validateCustomSettings,
  validateSettings,
} from "./settings.ts"
import type { Action, Mode, PluginSettings, SettingsResult } from "./settings.ts"
import {
  USAGE_STORAGE_KEY,
  emptyUsageStore,
  estimateModelUsage,
  isUsageRange,
  normalizeUsageStore,
  recordUsage,
  summarizeUsage,
  type ModelUsage,
  type UsageCall,
  type UsageRange,
  type UsageStore,
  type UsageSummary,
} from "./usage.ts"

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

interface NativeGenerateOwner {
  text?: (input: NativeGenerateInput) => Promise<{ text?: unknown }>
}

export interface BackendContext {
  options?: unknown
  storage: StorageLike
  /** Current host location for stateless text generation. */
  experimental?: {
    generate?: NativeGenerateOwner
  }
  /** Deprecated 2.x alias kept as a fallback for hosts that predate the experimental namespace move. */
  generate?: NativeGenerateOwner
}

/** How long a keyless 401 waits for a hot-reloaded GUI to restore the server's memory-only key. */
export const KEY_RECOVERY_TIMEOUT_MS = 1800
const KEY_RECOVERY_POLL_MS = 50

export interface RuntimeKeyStore {
  get(): string
  set(value: string): void
}

// OpenCode calls setup(ctx) once per workspace in the same server process. Keep the runtime key
// process-wide so a key synced from any workspace also authenticates the others' custom requests.
const PROCESS_RUNTIME_API_KEY_SLOT = Symbol.for("opencode-prompt-polish.runtimeApiKey")
const processRuntimeKeyStore: RuntimeKeyStore = {
  get() {
    const value = (globalThis as unknown as Record<symbol, unknown>)[PROCESS_RUNTIME_API_KEY_SLOT]
    return typeof value === "string" ? value : ""
  },
  set(value) {
    ;(globalThis as unknown as Record<symbol, unknown>)[PROCESS_RUNTIME_API_KEY_SLOT] = value
  },
}

export interface BackendDependencies {
  timeoutMs?: number
  fetch?: typeof fetch
  env?: Record<string, string | undefined>
  now?: () => number
  /** Override only for deterministic tests; production waits up to 1.8 seconds. */
  keyRecoveryTimeoutMs?: number
  /** Isolate runtime key memory in tests; defaults to the process-wide key shared by all workspaces. */
  runtimeKeyStore?: RuntimeKeyStore
}

interface ModelHooks {
  onInvoke: () => void
  onUsage: (usage: ModelUsage) => void
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(new PromptPolishError("请求已取消。", "ABORTED"))
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const guard = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new PromptPolishError(`模型请求超时（${Math.round(timeoutMs / 1000)} 秒），草稿保持不变。`, "TIMEOUT"))
    }, timeoutMs)
    if (signal) {
      onAbort = () => reject(new PromptPolishError("请求已取消。", "ABORTED"))
      signal.addEventListener("abort", onAbort, { once: true })
    }
  })
  return Promise.race([promise, guard]).finally(() => {
    if (timer) clearTimeout(timer)
    if (signal && onAbort) signal.removeEventListener("abort", onAbort)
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
  private readonly now: () => number
  private readonly keyRecoveryTimeoutMs: number
  private readonly runtimeKeyStore: RuntimeKeyStore
  private usageCache: UsageStore | undefined
  private usageWrite: Promise<void> = Promise.resolve()

  constructor(ctx: BackendContext, dependencies: BackendDependencies = {}) {
    this.ctx = ctx
    this.base = normalizeSettings(ctx.options)
    this.timeoutMs = dependencies.timeoutMs ?? REQUEST_TIMEOUT_MS
    this.fetchImpl = dependencies.fetch
    this.env = dependencies.env
    this.now = dependencies.now ?? Date.now
    this.keyRecoveryTimeoutMs = dependencies.keyRecoveryTimeoutMs ?? KEY_RECOVERY_TIMEOUT_MS
    this.runtimeKeyStore = dependencies.runtimeKeyStore ?? processRuntimeKeyStore
  }

  baseSettings(): PluginSettings {
    return normalizeSettings(this.base)
  }

  private activeApiKey(): string {
    const runtimeApiKey = this.runtimeKeyStore.get()
    if (runtimeApiKey) return runtimeApiKey
    const env = this.env ?? process.env
    return (env[API_KEY_ENV_NAME] ?? "").trim()
  }

  hasApiKey(): boolean {
    return this.activeApiKey().length > 0
  }

  /** Keeps a key only in process-wide memory shared by every workspace backend; never persisted or returned. */
  setApiKey(value: unknown): { apiKeySet: boolean } {
    if (typeof value !== "string") throw new PromptPolishError("API Key 格式无效。", "INVALID_API_KEY")
    const raw = value.trim()
    const invalid = validateApiKey(raw)
    if (invalid) throw new PromptPolishError(invalid, "INVALID_API_KEY")
    this.runtimeKeyStore.set(raw)
    return { apiKeySet: this.hasApiKey() }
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
    const keyState = () => ({ apiKeySet: this.hasApiKey() })
    try {
      const stored = await this.readStored()
      return { ok: true, settings: stored ?? this.baseSettings(), saved: stored !== undefined, ...keyState(), error: "" }
    } catch (error) {
      return {
        ok: false,
        settings: this.baseSettings(),
        saved: false,
        ...keyState(),
        error: `读取设置失败：${describeError(error)}`,
      }
    }
  }

  async updateSettings(value: unknown): Promise<SettingsResult> {
    const keyState = () => ({ apiKeySet: this.hasApiKey() })
    const next = normalizeSettings(value)
    const invalid = validateSettings(next)
    if (invalid) {
      let current = this.baseSettings()
      try {
        current = await this.effectiveSettings()
      } catch {
        // The validation error is the actionable message.
      }
      return { ok: false, settings: current, saved: false, ...keyState(), error: invalid }
    }
    try {
      await this.ctx.storage.set(SETTINGS_STORAGE_KEY, next)
      return { ok: true, settings: next, saved: true, ...keyState(), error: "" }
    } catch (error) {
      let current = this.baseSettings()
      try {
        current = await this.effectiveSettings()
      } catch {
        // Report the write failure below.
      }
      return { ok: false, settings: current, saved: false, ...keyState(), error: `保存设置失败：${describeError(error)}` }
    }
  }

  async resetSettings(): Promise<SettingsResult> {
    const keyState = () => ({ apiKeySet: this.hasApiKey() })
    this.runtimeKeyStore.set("")
    try {
      await this.ctx.storage.remove(SETTINGS_STORAGE_KEY)
      return { ok: true, settings: this.baseSettings(), saved: false, ...keyState(), error: "" }
    } catch (error) {
      let current = this.baseSettings()
      try {
        current = await this.effectiveSettings()
      } catch {
        // Report the removal failure below.
      }
      return { ok: false, settings: current, saved: false, ...keyState(), error: `恢复默认设置失败：${describeError(error)}` }
    }
  }

  private async loadUsage(): Promise<UsageStore> {
    if (this.usageCache) return this.usageCache
    let next = emptyUsageStore()
    try {
      next = normalizeUsageStore(await this.ctx.storage.get(USAGE_STORAGE_KEY))
    } catch {
      // Usage accounting is best-effort and must never break polishing.
    }
    this.usageCache = next
    return next
  }

  private persistUsage(store: UsageStore): Promise<void> {
    const snapshot = JSON.parse(JSON.stringify(store)) as UsageStore
    this.usageWrite = this.usageWrite
      .catch(() => undefined)
      .then(async () => {
        await this.ctx.storage.set(USAGE_STORAGE_KEY, snapshot)
      })
    return this.usageWrite.catch(() => undefined)
  }

  private async recordUsage(call: UsageCall): Promise<void> {
    try {
      const store = await this.loadUsage()
      const next = recordUsage(store, call)
      this.usageCache = next
      await this.persistUsage(next)
    } catch {
      // Keep polishing independent from statistics persistence.
    }
  }

  async getUsage(range: unknown): Promise<UsageSummary> {
    const selected: UsageRange = isUsageRange(range) ? range : "today"
    return summarizeUsage(await this.loadUsage(), selected, this.now())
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
    hooks: ModelHooks,
    signal?: AbortSignal,
  ): Promise<{ text: string; providerID: string; modelID: string; variant: string }> {
    if (!selection) {
      throw new PromptPolishError("当前输入框没有可用的模型选择，请先选择模型或切换到自定义模式。", "MODEL_UNAVAILABLE")
    }
    // OpenCode 2.6.x exposes both ctx.experimental.generate.text (preferred) and the
    // deprecated ctx.generate.text alias, which is scheduled for removal. Prefer the new
    // path and fall back to the legacy alias so the plugin spans the host migration.
    let owner: NativeGenerateOwner | undefined
    let generate: NativeGenerateOwner["text"]
    for (const candidate of [this.ctx.experimental?.generate, this.ctx.generate]) {
      if (candidate && typeof candidate.text === "function") {
        owner = candidate
        generate = candidate.text
        break
      }
    }
    if (!owner || typeof generate !== "function") {
      throw new PromptPolishError("当前 OpenCode 版本不支持跟随输入框模型，请切换到自定义模式或升级 OpenCode。", "NATIVE_UNAVAILABLE")
    }
    const model = selection.variant
      ? { providerID: selection.providerID, id: selection.modelID, variant: selection.variant }
      : { providerID: selection.providerID, id: selection.modelID }
    const prompt = buildNativePrompt(action, text)
    hooks.onInvoke()
    const generated = await withTimeout(
      Promise.resolve().then(() => generate.call(owner, {
        model,
        prompt,
      })),
      this.timeoutMs,
      signal,
    )
    const raw = generated && typeof generated === "object" ? generated.text : undefined
    hooks.onUsage(estimateModelUsage(prompt, typeof raw === "string" ? raw : ""))
    return {
      text: normalizeRewrite(raw, text, action),
      providerID: selection.providerID,
      modelID: selection.modelID,
      variant: selection.variant ?? "",
    }
  }

  /** Wait briefly for setApiKey (e.g. GUI reconnect/on-demand resync) without delaying keyed calls. */
  private async waitForActiveApiKey(timeoutMs: number, signal?: AbortSignal): Promise<string> {
    const deadline = Date.now() + timeoutMs
    while (!signal?.aborted) {
      const key = this.activeApiKey()
      if (key) return key
      const remaining = deadline - Date.now()
      if (remaining <= 0) return ""
      await new Promise<void>((resolve) => setTimeout(resolve, Math.min(KEY_RECOVERY_POLL_MS, remaining)))
    }
    return ""
  }

  private async customRefine(
    action: Action,
    text: string,
    settings: PluginSettings,
    hooks: ModelHooks,
    signal?: AbortSignal,
  ): Promise<{ text: string; providerID: string; modelID: string; variant: string }> {
    const invalid = validateCustomSettings(settings.custom)
    if (invalid) throw new PromptPolishError(invalid, "INVALID_CUSTOM_SETTINGS")
    hooks.onInvoke()
    const sentKey = this.activeApiKey()
    const requestOptions = {
      timeoutMs: this.timeoutMs,
      signal,
      fetch: this.fetchImpl,
    }
    let response: Awaited<ReturnType<typeof requestCustomText>>
    try {
      response = await requestCustomText(settings.custom, action, text, { ...requestOptions, apiKey: sentKey })
    } catch (error) {
      // A hot-reloaded server VM loses its memory-only key before the GUI resyncs it. Only a
      // keyless attempt may wait for recovery, and it retries at most once; keyed calls never wait.
      if (sentKey || !(error instanceof PromptPolishError) || error.status !== 401) throw error
      const recoveredKey = await this.waitForActiveApiKey(this.keyRecoveryTimeoutMs, signal)
      if (signal?.aborted) throw new PromptPolishError("请求已取消。", "ABORTED")
      if (!recoveredKey) throw error
      response = await requestCustomText(settings.custom, action, text, { ...requestOptions, apiKey: recoveredKey })
    }
    hooks.onUsage(response.usage)
    return {
      text: normalizeRewrite(response.text, text, action),
      providerID: "custom",
      modelID: settings.custom.model,
      variant: settings.custom.reasoningEffort,
    }
  }

  async refine(input: RefineInput, signal?: AbortSignal): Promise<RefineResult> {
    const action: Action = isAction(input?.action) ? input.action : "polish"
    let mode: Mode = "current"
    let modelInvoked = false
    let usage: ModelUsage | undefined
    const hooks: ModelHooks = {
      onInvoke: () => {
        modelInvoked = true
      },
      onUsage: (value) => {
        usage = value
      },
    }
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
          ? await this.customRefine(action, text, settings, hooks, signal)
          : await this.nativeRefine(action, text, selectionOf(input.selection), hooks, signal)
      if (modelInvoked) await this.recordUsage({ at: this.now(), ok: true, usage })
      return { ok: true, action, mode, ...result, error: "" }
    } catch (error) {
      if (modelInvoked) await this.recordUsage({ at: this.now(), ok: false, usage })
      return this.failure(action, mode, error)
    }
  }
}
