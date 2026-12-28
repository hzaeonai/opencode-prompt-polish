/** Desktop half: native composer button and settings page. */

import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import {
  applying,
  expireUndo,
  idle,
  isLocked,
  isUndo,
  onComposerText,
  remainingSeconds,
  requesting,
  undoOpacity,
  undoing,
  type Action,
  type Phase,
} from "./state"
import { canResyncKey, shouldSyncAfterRead, shouldSyncBeforeCustomRefine, shouldUploadKeychainSecret } from "./key-sync"
import { resolveWindowContract } from "./compat"
import { utf8ByteLength } from "./utf8"

const RPC_ID = "opencode-prompt-polish"
const SETTINGS_PAGE_ID = "prompt-polish"
const DRAFT_LIMIT = 12000
const ACK_TIMEOUT_MS = 1500
const WATCH_STEP_SECONDS = 0.05
const REQUEST_RPC_TIMEOUT_SECONDS = 95
const API_KEY_SECRET = "custom_model_api_key"
const API_KEY_MAX_LENGTH = 2560
const API_KEY_ENV_NAME = "OPENCODE_PROMPT_POLISH_API_KEY"
const USAGE_RANGE_KEY = "prompt-polish-usage-range"
type UsageRange = "today" | "last7" | "last30" | "all"
const USAGE_RANGES: UsageRange[] = ["today", "last7", "last30", "all"]
const USAGE_LABELS: Record<UsageRange, string> = { today: "今日", last7: "近 7 天", last30: "近 30 天", all: "全部" }

type Mode = "current" | "custom"
type ReasoningEffort = "off" | "low" | "medium" | "high"
const EFFORT_OPTIONS: ReadonlyArray<{ value: ReasoningEffort; label: string }> = [
  { value: "off", label: "关闭" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
]
const EFFORT_TRIGGER_KEY = "prompt-polish-effort-trigger"

function normalizeEffort(value: unknown): ReasoningEffort {
  if (typeof value !== "string") return "off"
  const effort = value.trim().toLowerCase()
  return effort === "low" || effort === "medium" || effort === "high" ? effort : "off"
}

interface CustomSettings {
  url: string
  model: string
  reasoningEffort: ReasoningEffort
}

interface UsageSummary {
  range: UsageRange
  requests: number
  successes: number
  failures: number
  inputTokens: number
  outputTokens: number
  totalTokens: number
  estimatedRequests: number
  estimated: boolean
}

interface Settings {
  action: Action
  mode: Mode
  custom: CustomSettings
}

interface SettingsResponse {
  ok: boolean
  settings: Settings
  saved: boolean
  apiKeySet: boolean
  error: string
}

interface ApiKeyResponse {
  apiKeySet: boolean
}

interface RefineResponse {
  ok: boolean
  text: string
  action: Action
  mode: Mode
  providerID: string
  modelID: string
  variant: string
  error: string
}

interface ComposerScope {
  draft: boolean
  server?: string
  directory?: string
  sessionID?: string
}

interface SlotScopeProps {
  server?: string
  directory?: string
  sessionId?: string
}

const DEFAULT_SETTINGS: Settings = {
  action: "polish",
  mode: "current",
  custom: { url: "", model: "", reasoningEffort: "off" },
}

function cloneSettings(value: Settings): Settings {
  return {
    action: value.action,
    mode: value.mode,
    custom: {
      url: value.custom.url,
      model: value.custom.model,
      reasoningEffort: value.custom.reasoningEffort,
    },
  }
}

function normalizeSettings(value: unknown): Settings {
  const raw = value && typeof value === "object" ? (value as Record<string, unknown>) : {}
  const customRaw =
    raw.custom && typeof raw.custom === "object" ? (raw.custom as Record<string, unknown>) : {}
  const text = (input: unknown): string => (typeof input === "string" ? input.trim() : "")
  return {
    action: raw.action === "expand" ? "expand" : "polish",
    mode: raw.mode === "custom" ? "custom" : "current",
    custom: {
      url: text(customRaw.url),
      model: text(customRaw.model),
      reasoningEffort: normalizeEffort(customRaw.reasoningEffort),
    },
  }
}

function validationError(settings: Settings): string {
  if (settings.action !== "polish" && settings.action !== "expand") return "按钮动作无效。"
  if (settings.mode !== "current" && settings.mode !== "custom") return "模型来源无效。"
  if (settings.mode !== "custom") return ""
  if (!settings.custom.url) return "自定义模式需要填写模型 URL。"
  if (!settings.custom.model) return "自定义模式需要填写模型 ID。"
  if (!/^https?:\/\/[^\s/]+/i.test(settings.custom.url)) {
    return "模型 URL 只支持 http:// 或 https://，并需要填写主机地址。"
  }
  if (/^https?:\/\/[^/@\s]+@/.test(settings.custom.url)) {
    return "模型 URL 不要包含用户名或密码，请改用 API Key。"
  }
  if (/\s/.test(settings.custom.model)) return "模型 ID 不能包含空白字符。"
  return ""
}

function customReady(settings: Settings): boolean {
  return validationError(settings) === ""
}

function formatCount(value: number): string {
  return Math.max(0, Math.floor(value)).toLocaleString("en-US")
}

function emptyUsage(range: UsageRange): UsageSummary {
  return { range, requests: 0, successes: 0, failures: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, estimatedRequests: 0, estimated: false }
}

function actionLabel(action: Action): string {
  return action === "expand" ? "扩写" : "润色"
}

function iconFor(action: Action): string {
  return action === "expand" ? "prompt-expand" : "prompt-polish"
}

function codePointLength(value: string): number {
  let count = 0
  for (const _ of value) count += 1
  return count
}

function textStamp(value: string): string {
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return `${value.length}:${(hash >>> 0).toString(36)}`
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function unwrapPayload<T>(raw: unknown): T | undefined {
  if (raw && typeof raw === "object" && "output" in raw) return (raw as { output?: T }).output
  return raw as T | undefined
}

const NOTE_STYLE = {
  size: 12,
  weight: "regular" as const,
  lineHeight: 16,
  color: "text-faint" as const,
  wrap: true,
}

const TRIGGER_TEXT: UiTextProps = {
  size: 13,
  weight: "medium",
  lineHeight: 16,
  color: "text-chrome",
  truncate: true,
  shrink: true,
  minW: 0,
}

const ACTION_TRIGGER_KEY = "prompt-polish-action-trigger"
const MODE_TRIGGER_KEY = "prompt-polish-mode-trigger"

// Host primitives and service methods this desktop window relies on. The Desktop GUI
// contract is experimental; probing it first turns an upstream rename or capability
// change into a disabled window (server RPC and settings stay loaded) instead of a throw.
const WINDOW_CONTRACT = {
  primitives: [
    "GetService",
    "CreateSignal",
    "CreateEditor",
    "AddSlot",
    "AddSettingsPage",
    "AddCommand",
    "Disposing.Connect",
  ],
  services: {
    Server: ["IsLive", "RpcAsync", "Connected.Connect"],
    Composer: [
      "Active",
      "Directory",
      "InsertText",
      "Model",
      "SetText",
      "Submitted.Connect",
      "Text",
      "TextChanged.Connect",
    ],
    App: ["Route", "RouteChanged.Connect"],
    Tabs: ["List"],
    Layout: ["OpenSettings"],
    Toast: ["Error", "Info", "Success"],
    Menu: ["OpenAsync"],
    Secrets: ["Available", "DeleteAsync", "GetAsync", "SetAsync"],
  },
}

export default plugin.defineWindow((ctx) => {
  const contract = resolveWindowContract(ctx, WINDOW_CONTRACT)
  const hasTaskRuntime = typeof task !== "undefined" && typeof task?.spawn === "function"
  if (!contract.ok || !hasTaskRuntime) {
    const missing = [...(contract.ok ? [] : contract.missing), ...(hasTaskRuntime ? [] : ["task.spawn"])]
    console.error("[opencode-prompt-polish] Desktop host contract mismatch; window UI disabled:", missing.join(", "))
    return
  }
  const Server = ctx.GetService("Server")
  const Composer = ctx.GetService("Composer")
  const App = ctx.GetService("App")
  const Tabs = ctx.GetService("Tabs")
  const Layout = ctx.GetService("Layout")
  const Toast = ctx.GetService("Toast")
  const Menu = ctx.GetService("Menu")
  const Secrets = ctx.GetService("Secrets")

  const changed = ctx.CreateSignal()
  const buttonChanged = ctx.CreateSignal()

  // OpenCode 2.6.7 caches the composer dock using host composer scope epochs; a plugin-only
  // signal invalidates the slot surface but not that enclosing cache. Inserting an empty string is
  // a content-preserving composer edit that bumps the host scope so the toolbar repaints now.
  function paintButton(): void {
    try {
      Composer.InsertText("")
    } catch {
      // The signal still updates settings pages or older hosts without composer scope support.
    }
    buttonChanged.Fire()
  }

  let settings: Settings | null = null
  let draft: Settings = normalizeSettings(cloneSettings(DEFAULT_SETTINGS))
  let saved = false
  let settingsStatus: "loading" | "ready" | "error" = "loading"
  let settingsError = ""
  let saving = false
  let resetting = false
  let actionError = ""
  let loadSequence = 0
  let apiKeySet = false
  let keychainAvailable = false
  let keychainKeySet = false
  let cachedApiKey = ""
  let apiKeyRevision = 0
  let usageRange: UsageRange = "today"
  let usageSummary: UsageSummary = emptyUsage("today")
  let usageLoading = false
  let usageError = ""
  let usageSequence = 0

  const urlEditor = ctx.CreateEditor("")
  const modelEditor = ctx.CreateEditor("")
  const apiKeyEditor = ctx.CreateEditor("")

  let phase: Phase = idle()
  let attemptSequence = 0
  let watchToken = 0
  let watchTimer: number | null = null
  let watchActive = false
  let loadingRendered = false
  let loadingWaiters: Array<() => void> = []
  let idleRendered = false
  let phaseAt = 0

  function setEditor(editor: Editor, value: string): void {
    if (editor.Text() !== value) editor.SetText(value)
  }

  function applySettings(value: Settings, savedFlag?: boolean, keySet?: boolean): void {
    const next = normalizeSettings(value)
    settings = cloneSettings(next)
    draft = normalizeSettings(next)
    if (savedFlag !== undefined) saved = savedFlag
    if (keySet !== undefined) apiKeySet = keySet
    settingsStatus = "ready"
    settingsError = ""
    setEditor(urlEditor, next.custom.url)
    setEditor(modelEditor, next.custom.model)
    changed.Fire()
    paintButton()
  }

  function formSettings(): Settings {
    return normalizeSettings({
      action: draft.action,
      mode: draft.mode,
      custom: {
        url: urlEditor.Text(),
        model: modelEditor.Text(),
        reasoningEffort: draft.custom.reasoningEffort,
      },
    })
  }

  function currentDirectory(): string | undefined {
    try {
      const route = App.Route()
      if (route.directory) return route.directory
    } catch {
      // Older route snapshots may not expose directory.
    }
    try {
      const tabs = Tabs.List()
      return tabs.find((tab) => tab.active)?.directory ?? tabs[0]?.directory
    } catch {
      return undefined
    }
  }

  async function rpc<T>(method: string, input: unknown, timeout?: number): Promise<{
    ok: boolean
    status: number
    error?: string
    json?: T
  }> {
    const directory = currentDirectory()
    const options: { directory?: string; timeout?: number } = {}
    if (directory) options.directory = directory
    if (timeout !== undefined) options.timeout = timeout
    const res = await Server.RpcAsync<unknown>(RPC_ID, method, input, options)
    return {
      ok: res.ok,
      status: res.status,
      error: res.error,
      json: unwrapPayload<T>(res.json),
    }
  }

  async function syncKeychainKey(): Promise<void> {
    let available = false
    try {
      available = Boolean(Secrets.Available())
    } catch {
      available = false
    }
    keychainAvailable = available
    if (!available) {
      keychainKeySet = false
      cachedApiKey = ""
      changed.Fire()
      return
    }
    try {
      const secret = await Secrets.GetAsync(API_KEY_SECRET)
      const key = typeof secret === "string" ? secret.trim() : ""
      if (!key) {
        keychainKeySet = false
        cachedApiKey = ""
        changed.Fire()
        return
      }
      // The same cached key was already applied by reconnect/on-demand sync or a previous read.
      // Reading the settings page must not blindly resend credentials on every refresh.
      if (!shouldUploadKeychainSecret(keychainKeySet, cachedApiKey, key)) {
        changed.Fire()
        return
      }
      cachedApiKey = key
      apiKeyRevision += 1
      const res = await rpc<ApiKeyResponse>("setApiKey", { apiKey: key })
      if (cachedApiKey !== key) return
      if (!res.ok || !res.json) {
        keychainKeySet = true
        actionError = res.error ?? "系统钥匙串中的 API Key 未能同步到服务端。"
        changed.Fire()
        return
      }
      keychainKeySet = true
      apiKeySet = res.json.apiKeySet === true
    } catch {
      keychainKeySet = false
      cachedApiKey = ""
      actionError = "无法读取系统钥匙串中的 API Key。"
    } finally {
      changed.Fire()
    }
  }

  // OpenCode hot reload can replace the server VM (clearing its memory-only key) while this GUI VM
  // stays alive. Re-sync only on reconnect or an explicit on-demand trigger; never poll on a timer.
  let resyncInFlight: { key: string; revision: number; promise: Promise<void> } | undefined
  const resyncKey = (): Promise<void> => {
    const key = cachedApiKey
    if (!canResyncKey(keychainKeySet, key, Server.IsLive())) return Promise.resolve()
    const revision = apiKeyRevision
    if (resyncInFlight && resyncInFlight.key === key && resyncInFlight.revision === revision) {
      return resyncInFlight.promise
    }
    // Reconnect and the on-demand read it triggers may race; coalesce the same key/revision to one RPC.
    const entry = { key, revision, promise: Promise.resolve() }
    resyncInFlight = entry
    entry.promise = (async () => {
      try {
        const res = await rpc<ApiKeyResponse>("setApiKey", { apiKey: key })
        if (revision !== apiKeyRevision || cachedApiKey !== key) return
        if (res.ok && res.json?.apiKeySet && !apiKeySet) {
          apiKeySet = true
          changed.Fire()
        }
      } catch {
        // The next reconnect or on-demand read retries; there is no background heartbeat.
      } finally {
        if (resyncInFlight === entry) resyncInFlight = undefined
      }
    })()
    return entry.promise
  }

  async function loadUsage(range: UsageRange = usageRange): Promise<void> {
    const sequence = ++usageSequence
    usageRange = range
    usageLoading = true
    usageError = ""
    changed.Fire()
    if (!Server.IsLive()) {
      if (sequence === usageSequence) {
        usageLoading = false
        usageSummary = emptyUsage(range)
        usageError = "服务未连接"
        changed.Fire()
      }
      return
    }
    try {
      const res = await rpc<UsageSummary>("getUsage", { range })
      if (sequence !== usageSequence) return
      if (!res.ok || !res.json) throw new Error(res.error ?? `RPC 请求失败（HTTP ${res.status}）`)
      const n = (value: unknown): number =>
        typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
      const raw = res.json
      usageSummary = {
        range,
        requests: n(raw.requests),
        successes: n(raw.successes),
        failures: n(raw.failures),
        inputTokens: n(raw.inputTokens),
        outputTokens: n(raw.outputTokens),
        totalTokens: n(raw.totalTokens),
        estimatedRequests: n(raw.estimatedRequests),
        estimated: raw.estimated === true,
      }
    } catch (error) {
      if (sequence === usageSequence) {
        usageError = errorText(error)
        usageSummary = emptyUsage(range)
      }
    } finally {
      if (sequence === usageSequence) {
        usageLoading = false
        changed.Fire()
      }
    }
  }

  async function loadSettings(): Promise<void> {
    const sequence = ++loadSequence
    settingsStatus = "loading"
    settingsError = ""
    actionError = ""
    changed.Fire()
    paintButton()
    if (!Server.IsLive()) {
      settingsStatus = "error"
      settingsError = "OpenCode 服务未连接，无法读取提示词润色设置。"
      changed.Fire()
      paintButton()
      return
    }
    try {
      const res = await rpc<SettingsResponse>("getSettings", {})
      if (sequence !== loadSequence) return
      if (!res.ok || !res.json) throw new Error(res.error ?? `RPC 请求失败（HTTP ${res.status}）`)
      if (!res.json.ok) throw new Error(res.json.error || "读取设置失败")
      const serverKeySet = res.json.apiKeySet === true
      applySettings(res.json.settings, res.json.saved, serverKeySet)
      // On-demand: a hot-reloaded server reports no key while this GUI still holds the keychain cache.
      if (shouldSyncAfterRead(serverKeySet, keychainKeySet, cachedApiKey)) await resyncKey()
      await syncKeychainKey()
      await loadUsage(usageRange)
    } catch (error) {
      if (sequence !== loadSequence) return
      settingsStatus = "error"
      settingsError = errorText(error)
      changed.Fire()
      paintButton()
    }
  }

  /**
   * Host `setTimeout` observer driven by the frame clock (the same timer API official plugins use
   * for delayed UI redraws). Each wake re-arms before `Fire`; returning to idle keeps retrying
   * until `renderButton` has actually rendered the idle button, so a missed wake cannot leave the
   * undo icon on screen. The serial token ignores callbacks from a cancelled chain.
   */
  function stopWatch(): void {
    if (watchTimer !== null) {
      clearTimeout(watchTimer)
      watchTimer = null
    }
    watchToken += 1
    watchActive = false
    loadingRendered = false
    idleRendered = false
    releaseLoadingWaiters()
  }

  function releaseLoadingWaiters(): void {
    const waiters = loadingWaiters
    loadingWaiters = []
    for (const resolve of waiters) resolve()
  }

  function markLoadingRendered(): void {
    if (loadingRendered) return
    loadingRendered = true
    releaseLoadingWaiters()
  }

  function waitForLoadingRendered(): Promise<void> {
    if (loadingRendered) return Promise.resolve()
    return new Promise<void>((resolve) => {
      loadingWaiters.push(resolve)
    })
  }

  function armWatch(token: number): void {
    if (token !== watchToken || watchTimer !== null) return
    watchTimer = setTimeout(
      () => {
        if (token !== watchToken) return
        watchTimer = null
        tickWatch(token)
      },
      Math.max(1, Math.round(WATCH_STEP_SECONDS * 1000)),
    )
  }

  function beginWatch(): void {
    stopWatch()
    watchActive = true
    armWatch(watchToken)
  }

  function tickWatch(token: number): void {
    if (token !== watchToken) return
    const now = Date.now()
    if (phase.kind === "requesting") {
      armWatch(token)
      // Retry until renderButton has actually built the spinner; the first Fire may race with
      // the host frame in which the click arrived and must not leave the button looking idle.
      if (!loadingRendered) paintButton()
      return
    }
    if (phase.kind === "applying") {
      const next = onComposerText(phase, Composer.Text(), now)
      if (next !== phase) {
        phase = next
        phaseAt = now
        armWatch(token)
        paintButton()
      } else if (now - phaseAt >= ACK_TIMEOUT_MS) {
        phase = idle()
        idleRendered = false
        armWatch(token)
        paintButton()
        Toast.Error("未能写回输入框", "输入框没有接受这次文本更改，请点击输入框后重试。")
      } else {
        armWatch(token)
      }
      return
    }
    if (phase.kind === "undoing") {
      const next = onComposerText(phase, Composer.Text(), now)
      if (next !== phase) {
        phase = next
        if (phase.kind === "idle") idleRendered = false
        armWatch(token)
        paintButton()
      } else if (now - phaseAt >= ACK_TIMEOUT_MS) {
        phase = idle()
        idleRendered = false
        armWatch(token)
        paintButton()
        Toast.Error("未能撤回草稿", "输入框没有接受这次文本更改，请点击输入框后重试。")
      } else {
        armWatch(token)
      }
      return
    }
    if (phase.kind === "undo") {
      const next = expireUndo(onComposerText(phase, Composer.Text(), now), now)
      if (next !== phase) {
        phase = next
        if (phase.kind === "idle") idleRendered = false
        armWatch(token)
        paintButton()
        return
      }
      armWatch(token)
      paintButton()
      return
    }
    // Idle after expiry/reset: confirm the idle button actually rendered before retiring the timer.
    if (idleRendered) {
      stopWatch()
      return
    }
    armWatch(token)
    paintButton()
  }

  function settleStaleUndo(now: number): boolean {
    if (phase.kind !== "undo" || now < phase.deadline) return false
    phase = idle()
    return true
  }

  function resetInteraction(): void {
    // Leave the active watch token alone: its next host-scheduled tick commits the idle frame.
    attemptSequence += 1
    phase = idle()
    releaseLoadingWaiters()
  }

  function scopeFrom(props: SlotScopeProps): ComposerScope {
    let route: { server?: string; directory?: string } = {}
    try {
      const current = App.Route()
      route = { server: current.server, directory: current.directory }
    } catch {
      // Use slot props and the composer directory as fallbacks.
    }
    let directory = props.directory ?? route.directory
    if (!directory) {
      try {
        directory = Composer.Directory()
      } catch {
        directory = undefined
      }
    }
    return {
      draft: !props.sessionId,
      server: props.server ?? route.server,
      directory,
      sessionID: props.sessionId,
    }
  }

  function scopeIsActive(scope: ComposerScope): boolean {
    if (!Composer.Active()) return false
    const route = App.Route()
    if (scope.draft) {
      if (route.kind !== "draft") return false
    } else if (route.kind !== "session" || route.sessionId !== scope.sessionID) {
      return false
    }
    if (scope.server && route.server && scope.server !== route.server) return false
    if (scope.directory && route.directory && scope.directory !== route.directory) return false
    try {
      if (scope.directory && Composer.Directory() !== scope.directory) return false
    } catch {
      return false
    }
    return true
  }

  function readSelection(): { providerID: string; modelID: string; variant?: string } {
    const model = Composer.Model()
    if (!model) return { providerID: "", modelID: "" }
    const selection: { providerID: string; modelID: string; variant?: string } = {
      providerID: model.providerId,
      modelID: model.modelId,
    }
    if (model.variant) selection.variant = model.variant
    return selection
  }

  async function undoClick(): Promise<void> {
    if (phase.kind !== "undo") return
    const previous = phase
    const next = undoing(previous)
    if (!next || next.kind !== "undoing") return
    phase = next
    phaseAt = Date.now()
    paintButton()
    try {
      Composer.SetText(next.before)
    } catch (error) {
      if (phase === next) {
        phase = previous
        paintButton()
        Toast.Error("撤回失败", errorText(error))
      }
    }
  }

  function isRequesting(attempt: number): boolean {
    return phase.kind === "requesting" && phase.attempt === attempt
  }

  async function runAction(props: SlotScopeProps): Promise<void> {
    if (isLocked(phase) || phase.kind === "undo") return
    const scope = scopeFrom(props)
    if (!scopeIsActive(scope)) return
    if (!Server.IsLive()) {
      Toast.Error("无法润色", "OpenCode 服务未连接，请稍后重试。")
      return
    }
    let before = Composer.Text()
    if (!before.trim()) {
      Toast.Info("还没有可润色的草稿", `先在输入框写下你想${settings?.action === "expand" ? "扩写" : "润色"}的内容。`)
      return
    }
    if (codePointLength(before) > DRAFT_LIMIT) {
      Toast.Info("草稿过长", `最多支持 ${DRAFT_LIMIT} 字，请缩短后再试。`)
      return
    }

    const attempt = ++attemptSequence
    const initialAction = settings?.action ?? "polish"
    const current = phase
    if (current.kind !== "idle") return
    phase = requesting(initialAction, attempt)
beginWatch()
    paintButton()

    let action: Action = initialAction
    try {
      // Do not start any RPC until the host has actually built the loading spinner for this click.
      // Waiting on the render confirmation (not only a clock tick) prevents a fast reply from
      // replacing the idle icon straight with undo before a spinner frame ever existed.
      await waitForLoadingRendered()
      if (!isRequesting(attempt)) return
      const settingsResponse = await rpc<SettingsResponse>("getSettings", {})
      if (phase.kind !== "requesting" || phase.attempt !== attempt) {
        if (phase.kind === "idle") paintButton()
        return
      }
      if (!settingsResponse.ok || !settingsResponse.json) {
        throw new Error(settingsResponse.error ?? `RPC 请求失败（HTTP ${settingsResponse.status}）`)
      }
      if (!settingsResponse.json.ok) throw new Error(settingsResponse.json.error || "读取设置失败")
      const serverKeySet = settingsResponse.json.apiKeySet === true
      applySettings(settingsResponse.json.settings, settingsResponse.json.saved, serverKeySet)
      if (phase.kind !== "requesting" || phase.attempt !== attempt) {
        if ((phase as Phase).kind === "idle") paintButton()
        return
      }
      if (!scopeIsActive(scope)) {
        resetInteraction()
        return
      }

      // On-demand: getSettings says the hot-reloaded server lost its key, while this GUI still
      // caches the keychain value. Sync once before deciding whether the custom call is keyless.
      let syncedForAction = false
      if (shouldSyncAfterRead(serverKeySet, keychainKeySet, cachedApiKey)) {
        syncedForAction = true
        await resyncKey()
        if (phase.kind !== "requesting" || phase.attempt !== attempt) {
          if ((phase as Phase).kind === "idle") paintButton()
          return
        }
        if (!scopeIsActive(scope)) {
          resetInteraction()
          return
        }
      }

      const latest = settings
      if (!latest) throw new Error("设置尚未就绪。")
      const invalid = validationError(latest)
      if (invalid) throw new Error(invalid)
      action = latest.action
      if (phase.action !== action) {
        phase = requesting(action, attempt)
        paintButton()
      }

      // Custom mode must not knowingly send a keyless refine while the keychain cache still has a
      // key. This is a second on-demand entry point (e.g. state changed after a failed read sync),
      // capped to one sync attempt per click together with the getSettings trigger above.
      if (!syncedForAction && shouldSyncBeforeCustomRefine(latest.mode, apiKeySet, cachedApiKey)) {
        syncedForAction = true
        await resyncKey()
        if (phase.kind !== "requesting" || phase.attempt !== attempt) {
          if ((phase as Phase).kind === "idle") paintButton()
          return
        }
        if (!scopeIsActive(scope)) {
          resetInteraction()
          return
        }
      }

      const refreshedText = Composer.Text()
      if (refreshedText !== before) {
        before = refreshedText
        if (!before.trim()) {
          phase = idle()
          paintButton()
          return
        }
        if (codePointLength(before) > DRAFT_LIMIT) {
          phase = idle()
          paintButton()
          Toast.Info("草稿过长", `最多支持 ${DRAFT_LIMIT} 字，请缩短后再试。`)
          return
        }
      }

      const selection = readSelection()
      const result = await rpc<RefineResponse>(
        "refine",
        { text: before, action, selection },
        REQUEST_RPC_TIMEOUT_SECONDS,
      )
      if (phase.kind !== "requesting" || phase.attempt !== attempt) {
        if (phase.kind === "idle") paintButton()
        return
      }
      if (!scopeIsActive(scope)) {
        resetInteraction()
        return
      }
      if (!result.ok || !result.json) {
        throw new Error(result.error ?? `RPC 请求失败（HTTP ${result.status}）`)
      }
      if (!result.json.ok) throw new Error(result.json.error || `${actionLabel(action)}失败`)
      const after = result.json.text
      if (typeof after !== "string" || !after.trim()) throw new Error("模型没有返回可用内容。")
      void loadUsage(usageRange)

      if (Composer.Text() !== before) {
        phase = idle()
        paintButton()
        Toast.Info("草稿已变化", "结果没有写回，避免覆盖你刚刚的修改。")
        return
      }
      if (after === before) {
        phase = idle()
        paintButton()
        Toast.Info("草稿保持不变", "模型认为当前表达已经清晰，没有给出改动。")
        return
      }

      phase = applying(result.json.action, attempt, before, after)
      phaseAt = Date.now()
      paintButton()
      try {
        Composer.SetText(after)
      } catch (error) {
        if (phase.kind === "applying" && phase.attempt === attempt) {
          phase = idle()
          paintButton()
        }
        throw error
      }
      // The host-scheduled watcher observes acknowledgement, drives the fade and expires the
      // window from wall-clock time even when the window is otherwise idle.
    } catch (error) {
      if (phase.kind !== "requesting" || phase.attempt !== attempt) return
      phase = idle()
      paintButton()
      Toast.Error(`${actionLabel(action)}失败`, errorText(error))
    }
  }

  function renderButton(view: View, props: SlotScopeProps): UiNode | null | undefined {
    const now = Date.now()
    const scope = scopeFrom(props)
    const active = scopeIsActive(scope)
    const route = App.Route()
    const live = Server.IsLive()
    const text = active ? Composer.Text() : ""
    const model = Composer.Model()
    const displayPhase = expireUndo(phase, now)
    const settingsState = settings
    const draftReady = settingsStatus === "ready" && settingsState !== null
    const pendingAction: Action =
      displayPhase.kind === "requesting" ||
      displayPhase.kind === "applying" ||
      displayPhase.kind === "undo" ||
      displayPhase.kind === "undoing"
        ? displayPhase.action
        : (settingsState?.action ?? "polish")

    const version = [
      buttonChanged.Version(),
      props.sessionId ?? "draft",
      props.directory ?? "",
      route.kind,
      route.sessionId ?? "",
      route.server ?? "",
      String(live),
      textStamp(text),
      model ? `${model.providerId}/${model.modelId}#${model.variant ?? ""}` : "no-model",
      settingsStatus,
      settingsState ? `${settingsState.action}/${settingsState.mode}/${settingsState.custom.url}` : "no-settings",
      displayPhase.kind,
      displayPhase.kind === "undo" ? String(remainingSeconds(displayPhase, now)) : "",
    ].join("|")

    return view.Memo("prompt-polish-button", version, () => {
      if (watchActive && phase.kind === "requesting" && displayPhase.kind === "requesting") markLoadingRendered()
      if (watchActive && phase.kind === "idle" && displayPhase.kind === "idle") idleRendered = true
      const undo = isUndo(displayPhase)
      const locked = isLocked(displayPhase)
      const modelMissing = settingsState?.mode === "current" && !model
      const customInvalid = settingsState?.mode === "custom" && !customReady(settingsState)
      const disabled =
        !undo && (locked || !active || !live || !draftReady || modelMissing || customInvalid)

      let help: string
      if (displayPhase.kind === "requesting" || displayPhase.kind === "applying") {
        help = `正在${actionLabel(displayPhase.action)}…`
      } else if (displayPhase.kind === "undoing") {
        help = "正在撤回…"
      } else if (displayPhase.kind === "undo") {
        help = `撤回${actionLabel(displayPhase.action)}（${remainingSeconds(displayPhase, now)}s）`
      } else if (!live) {
        help = "服务已离线"
      } else if (!draftReady) {
        help = settingsStatus === "error" ? "设置不可用" : "正在读取设置…"
      } else if (!active) {
        help = "当前没有输入框"
      } else if (modelMissing) {
        help = "当前模型不可用"
      } else if (customInvalid) {
        help = "请先完善自定义模型设置"
      } else {
        help = `点击${actionLabel(settingsState?.action ?? "polish")}草稿`
      }

      const icon = undo ? "prompt-undo" : iconFor(settingsState?.action ?? pendingAction)
      const opacity = undo ? undoOpacity(displayPhase, now) : 1
      const label = undo ? "撤回润色" : `${actionLabel(settingsState?.action ?? "polish")}草稿`
      const onPress = view.Handler(async () => {
        if (settleStaleUndo(Date.now())) paintButton()
        if (phase.kind === "undo") return undoClick()
        // Return the Promise to the host so async handler redraws (loading, errors) commit;
        // the observation/fade ticker itself uses host setTimeout timers.
        await runAction(props)
      })
      if (displayPhase.kind === "requesting") {
        return ui.button({
          key: "prompt-polish-button",
          icon,
          variant: "ghost",
          size: "small",
          w: 28,
          h: 28,
          label: help,
          loading: true,
          disabled,
          onPress,
        })
      }
      return ui.iconButton({
        key: "prompt-polish-button",
        icon,
        variant: "ghost",
        size: "small",
        w: 28,
        h: 28,
        label,
        help,
        helpSide: "top",
        opacity,
        disabled,
        onPress,
      })
    })
  }

  async function saveSettings(): Promise<void> {
    if (saving || resetting || !Server.IsLive()) return
    const next = formSettings()
    const invalid = validationError(next)
    if (invalid) {
      actionError = invalid
      changed.Fire()
      Toast.Error("无法保存", invalid)
      return
    }
    const typedKey = apiKeyEditor.Text().trim()
    if (typedKey) {
      if (!keychainAvailable) {
        actionError = `系统钥匙串不可用；请使用环境变量 ${API_KEY_ENV_NAME}。`
        Toast.Error("无法保存 API Key", actionError)
        changed.Fire()
        return
      }
      if (utf8ByteLength(typedKey) > API_KEY_MAX_LENGTH || /[\r\n\x00]/.test(typedKey)) {
        actionError = "API Key 格式无效。"
        Toast.Error("无法保存 API Key", actionError)
        changed.Fire()
        return
      }
    }
    saving = true
    actionError = ""
    changed.Fire()
    try {
      const res = await rpc<SettingsResponse>("updateSettings", { settings: next })
      if (!res.ok || !res.json) throw new Error(res.error ?? `RPC 请求失败（HTTP ${res.status}）`)
      if (!res.json.ok) throw new Error(res.json.error || "保存失败")
      applySettings(res.json.settings, true, res.json.apiKeySet === true)
      let savedKey = false
      if (typedKey) {
        try {
          const stored = await Secrets.SetAsync(API_KEY_SECRET, typedKey)
          if (!stored) throw new Error("无法写入系统钥匙串。")
          const keyRes = await rpc<ApiKeyResponse>("setApiKey", { apiKey: typedKey })
          if (!keyRes.ok || !keyRes.json) throw new Error(keyRes.error ?? "API Key 未能应用到服务端。")
          keychainKeySet = true
          cachedApiKey = typedKey
          apiKeyRevision += 1
          apiKeySet = keyRes.json.apiKeySet === true
          apiKeyEditor.SetText("")
          savedKey = true
        } catch (error) {
          actionError = `设置已保存，但 API Key 未保存：${errorText(error)}`
          Toast.Error("API Key 保存失败", actionError)
          return
        }
      }
      Toast.Success(
        "设置已保存",
        savedKey ? "API Key 已存入系统钥匙串。" : next.mode === "custom" ? "自定义模型模式已生效。" : "输入框当前模型模式已生效。",
      )
      void loadUsage(usageRange)
    } catch (error) {
      actionError = errorText(error)
      changed.Fire()
      Toast.Error("保存失败", actionError)
    } finally {
      saving = false
      changed.Fire()
    }
  }

  async function resetSettings(): Promise<void> {
    if (saving || resetting || !Server.IsLive()) return
    cachedApiKey = ""
    apiKeyRevision += 1
    resetting = true
    actionError = ""
    changed.Fire()
    try {
      const res = await rpc<SettingsResponse>("resetSettings", {})
      if (!res.ok || !res.json) throw new Error(res.error ?? `RPC 请求失败（HTTP ${res.status}）`)
      if (!res.json.ok) throw new Error(res.json.error || "恢复失败")
      applySettings(res.json.settings, false, res.json.apiKeySet === true)
      let cleanupError = ""
      try {
        const keyRes = await rpc<ApiKeyResponse>("setApiKey", { apiKey: "" })
        if (!keyRes.ok || !keyRes.json) cleanupError = keyRes.error ?? "无法清除服务端 API Key。"
        else apiKeySet = keyRes.json.apiKeySet === true
      } catch (error) {
        cleanupError = errorText(error)
      }
      const hadStoredKey = keychainKeySet
      try {
        if (keychainAvailable) {
          const deleted = await Secrets.DeleteAsync(API_KEY_SECRET)
          if (hadStoredKey && !deleted) cleanupError ||= "无法从系统钥匙串删除 API Key。"
        } else if (hadStoredKey) {
          cleanupError ||= "系统钥匙串不可用。"
        }
      } catch (error) {
        cleanupError ||= errorText(error)
      }
      keychainKeySet = false
      apiKeyEditor.SetText("")
      if (cleanupError) {
        actionError = `设置已恢复，但 API Key 清理失败：${cleanupError}`
        Toast.Error("API Key 清理失败", actionError)
      } else {
        Toast.Info("已恢复默认设置", "配置覆盖、服务端内存与系统钥匙串中的 API Key 已移除。")
      }
    } catch (error) {
      actionError = errorText(error)
      changed.Fire()
      Toast.Error("恢复失败", actionError)
    } finally {
      resetting = false
      changed.Fire()
    }
  }

  const inlineSelect = (
    view: View,
    options: { key: string; label: string; value: string; disabled: boolean; onPress: () => void | Promise<void> },
  ): UiNode =>
    ui.row(
      {
        key: options.key,
        role: "button",
        label: `${options.label}：${options.value}`,
        h: 24,
        py: 4,
        pl: 8,
        pr: 4,
        gap: 4,
        radius: 4,
        align: "center",
        hover: "surface-hover",
        press: "surface-press",
        hoverTransition: "instant",
        shrink: true,
        minW: 0,
        menuTrigger: true,
        ...(options.disabled ? { opacity: 0.5 } : {}),
        onPress: view.Handler(() => {
          if (!options.disabled) return options.onPress()
        }),
      },
      [ui.text(options.value, TRIGGER_TEXT), ui.icon("select-chevron", { size: 16, color: "icon-weak" })],
    )

  async function openActionMenu(busy: boolean): Promise<void> {
    if (busy) return
    const picked = await Menu.OpenAsync({
      anchorKey: ACTION_TRIGGER_KEY,
      label: "点击动作",
      align: "end",
      minWidth: 128,
      items: [
        { id: "polish", title: "润色", checked: draft.action === "polish" },
        { id: "expand", title: "扩写", checked: draft.action === "expand" },
      ],
    })
    if ((picked === "polish" || picked === "expand") && picked !== draft.action) {
      draft.action = picked
      actionError = ""
      changed.Fire()
    }
  }

  async function openModeMenu(busy: boolean): Promise<void> {
    if (busy) return
    const picked = await Menu.OpenAsync({
      anchorKey: MODE_TRIGGER_KEY,
      label: "模型来源",
      align: "end",
      minWidth: 152,
      items: [
        { id: "current", title: "当前模型", checked: draft.mode === "current" },
        { id: "custom", title: "自定义", checked: draft.mode === "custom" },
      ],
    })
    if ((picked === "current" || picked === "custom") && picked !== draft.mode) {
      draft.mode = picked
      actionError = ""
      changed.Fire()
    }
  }

  async function openEffortMenu(busy: boolean): Promise<void> {
    if (busy) return
    const picked = await Menu.OpenAsync({
      anchorKey: EFFORT_TRIGGER_KEY,
      label: "推理强度",
      align: "end",
      minWidth: 128,
      items: EFFORT_OPTIONS.map((option) => ({
        id: option.value,
        title: option.label,
        checked: draft.custom.reasoningEffort === option.value,
      })),
    })
    const effort = EFFORT_OPTIONS.find((option) => option.value === picked)?.value
    if (effort && effort !== draft.custom.reasoningEffort) {
      draft.custom.reasoningEffort = effort
      actionError = ""
      changed.Fire()
    }
  }

  async function openUsageRangeMenu(busy: boolean): Promise<void> {
    if (busy) return
    const picked = await Menu.OpenAsync({
      anchorKey: USAGE_RANGE_KEY,
      label: "统计区间",
      align: "end",
      minWidth: 152,
      items: USAGE_RANGES.map((range) => ({ id: range, title: USAGE_LABELS[range], checked: usageRange === range })),
    })
    const next = USAGE_RANGES.find((range) => range === picked)
    if (next) await loadUsage(next)
  }

  function renderSettings(view: View): UiNode {
    if (settingsStatus === "loading") {
      return ui.col({ w: "full", gap: 16 }, [
        ui.row({ gap: 8, align: "center" }, [
          ui.loader({ size: 16 }),
          ui.text("正在读取设置…", { size: 13, weight: "regular", lineHeight: 20, color: "text-muted" }),
        ]),
      ])
    }
    if (settingsStatus === "error") {
      return ui.col({ w: "full", gap: 16 }, [
        ui.col({ w: "full", gap: 8 }, [
          ui.text(settingsError || "无法读取设置。", {
            size: 13,
            weight: "regular",
            lineHeight: 20,
            color: "status-danger",
            role: "alert",
            wrap: true,
          }),
          ui.text("请确认插件已启用并允许 server-rpc。", NOTE_STYLE),
        ]),
        ui.row({ gap: 8 }, [
          ui.button({
            text: "重试",
            variant: "neutral",
            size: "small",
            disabled: !Server.IsLive(),
            onPress: view.Handler(() => loadSettings()),
          }),
        ]),
      ])
    }

    const live = Server.IsLive()
    const busy = !live || saving || resetting
    const usage = usageSummary
    const keychainText = keychainAvailable
      ? "可选；存入系统钥匙串，不写入插件存储或日志。"
      : `可选；系统钥匙串不可用，请用环境变量 ${API_KEY_ENV_NAME}。`
    const keyPlaceholder = keychainKeySet
      ? "已存入钥匙串，留空保持不变"
      : apiKeySet
        ? "已配置，留空保持不变"
        : keychainAvailable
          ? "sk-…（保存后写入系统钥匙串）"
          : "请使用环境变量"
    const usageDescription = usageError
      ? `读取失败：${usageError}`
      : `输入 ${formatCount(usage.inputTokens)} · 输出 ${formatCount(usage.outputTokens)}${usage.estimated ? " · 含估算" : ""}`
    return ui.col({ w: "full", gap: 16 }, [
      !live
        ? ui.text("服务已离线，当前设置只读。", {
            ...NOTE_STYLE,
            color: "status-warning",
            role: "status",
          })
        : null,
      actionError
        ? ui.text(actionError, {
            size: 13,
            weight: "regular",
            lineHeight: 20,
            color: "status-danger",
            role: "alert",
            wrap: true,
          })
        : null,

      ui.settingsList({ title: "润色按钮" }, [
        ui.settingsRow(
          { id: "prompt-polish-action", title: "点击动作", description: "润色改写表达，扩写展开已有含义。" },
          inlineSelect(view, {
            key: ACTION_TRIGGER_KEY,
            label: "点击动作",
            value: draft.action === "expand" ? "扩写" : "润色",
            disabled: busy,
            onPress: () => openActionMenu(busy),
          }),
        ),
        ui.settingsRow(
          { id: "prompt-polish-mode", title: "模型来源", description: "跟随输入框当前模型，或使用自定义端点。" },
          inlineSelect(view, {
            key: MODE_TRIGGER_KEY,
            label: "模型来源",
            value: draft.mode === "custom" ? "自定义" : "当前模型",
            disabled: busy,
            onPress: () => openModeMenu(busy),
          }),
        ),
      ]),

      draft.mode === "custom"
        ? ui.settingsList({ title: "自定义模型" }, [
            ui.settingsRow(
              { id: "prompt-polish-url", title: "模型 URL", description: "OpenAI 兼容的 Base URL 或完整接口地址。" },
              ui.field({
                editor: urlEditor,
                label: "模型 URL",
                placeholder: "https://api.openai.com/v1",
                w: 320,
                disabled: busy,
                clearable: urlEditor.Text().length > 0,
              }),
            ),
            ui.settingsRow(
              { id: "prompt-polish-api-key", title: "API Key", description: keychainText },
              ui.field({
                editor: apiKeyEditor,
                label: "API Key",
                placeholder: keyPlaceholder,
                secure: true,
                w: 320,
                disabled: busy || !keychainAvailable,
                clearable: apiKeyEditor.Text().length > 0,
              }),
            ),
            ui.settingsRow(
              { id: "prompt-polish-model", title: "模型 ID", description: "该端点支持的模型标识。" },
              ui.field({
                editor: modelEditor,
                label: "模型 ID",
                placeholder: "gpt-5.4 / deepseek-chat / …",
                mono: true,
                w: 320,
                disabled: busy,
                clearable: modelEditor.Text().length > 0,
              }),
            ),
            ui.settingsRow(
              { id: "prompt-polish-effort", title: "推理强度", description: "作为 reasoning_effort 发送。" },
              inlineSelect(view, {
                key: EFFORT_TRIGGER_KEY,
                label: "推理强度",
                value: EFFORT_OPTIONS.find((option) => option.value === draft.custom.reasoningEffort)?.label ?? "关闭",
                disabled: busy,
                onPress: () => openEffortMenu(busy),
              }),
            ),
          ])
        : null,

      ui.settingsList({ title: "模型消耗" }, [
        ui.settingsRow(
          { id: "prompt-polish-usage-range", title: "统计区间", description: "按本机时间汇总，不保存草稿或密钥。" },
          inlineSelect(view, {
            key: USAGE_RANGE_KEY,
            label: "统计区间",
            value: USAGE_LABELS[usageRange],
            disabled: !live || usageLoading,
            onPress: () => openUsageRangeMenu(!live || usageLoading),
          }),
        ),
        ui.settingsRow(
          {
            id: "prompt-polish-usage-calls",
            title: "模型调用",
            description: `成功 ${formatCount(usage.successes)} 次 · 失败 ${formatCount(usage.failures)} 次`,
          },
          ui.text(`${formatCount(usage.requests)} 次`, { size: 13, weight: "medium", lineHeight: 20, color: "text-chrome" }),
        ),
        ui.settingsRow(
          { id: "prompt-polish-usage-tokens", title: "Token 消耗", description: usageDescription },
          ui.text(`${usage.estimated ? "≈ " : ""}${formatCount(usage.totalTokens)}`, {
            size: 13,
            weight: "medium",
            lineHeight: 20,
            color: "text-chrome",
          }),
        ),
      ]),

      ui.row({ w: "full", gap: 8, align: "center", justify: "end" }, [
        ui.button({
          text: "恢复默认",
          variant: "neutral",
          size: "normal",
          loading: resetting,
          disabled: busy || !saved,
          onPress: view.Handler(() => resetSettings()),
        }),
        ui.button({
          text: "保存",
          variant: "primary",
          size: "normal",
          loading: saving,
          disabled: busy,
          onPress: view.Handler(() => saveSettings()),
        }),
      ]),
    ])
  }

  ctx.AddSlot({
    id: "button",
    at: "composer.toolbar",
    order: 20,
    render: (view, props) => renderButton(view, props),
  })

  ctx.AddSettingsPage({
    id: SETTINGS_PAGE_ID,
    title: "提示词润色",
    description: "润色或扩写草稿，支持 5 秒撤回。",
    icon: "prompt-polish",
    render: (view) => {
      const live = Server.IsLive()
      // Editor versions are part of the memo key so typing into a custom field redraws it.
      const editorVersions = [
        urlEditor.Version(),
        modelEditor.Version(),
        apiKeyEditor.Version(),
      ].join(":")
      return view.Memo(
        "prompt-polish-settings",
        [
          changed.Version(),
          String(live),
          editorVersions,
          settingsStatus,
          String(saving),
          String(resetting),
          saved ? "saved" : "defaults",
          draft.action,
          draft.mode,
          draft.custom.reasoningEffort,
          actionError,
          settingsError,
          apiKeySet ? "key" : "no-key",
          keychainAvailable ? "keychain" : "no-keychain",
          keychainKeySet ? "stored" : "empty",
          usageRange,
          String(usageLoading),
          usageError,
          `${usageSummary.requests}:${usageSummary.successes}:${usageSummary.failures}:${usageSummary.inputTokens}:${usageSummary.outputTokens}:${usageSummary.totalTokens}:${usageSummary.estimated}`,
        ].join("|"),
        () => renderSettings(view),
      )
    },
  })

  ctx.AddCommand({
    id: "open-settings",
    title: "提示词润色：打开设置",
    description: "配置输入框按钮的动作、当前模型跟随或自定义 OpenAI 兼容端点",
    keywords: "prompt polish expand rewrite undo 提示词 润色 扩写 撤回 自定义模型",
    slash: { name: "prompt-polish" },
    run: () => Layout.OpenSettings(SETTINGS_PAGE_ID),
  })

  Composer.TextChanged.Connect((text) => {
    const next = onComposerText(phase, text, Date.now())
    if (next !== phase) {
      phase = next
      phaseAt = Date.now()
    }
  })
  Composer.Submitted.Connect(() => {
    if (phase.kind !== "idle") resetInteraction()
  })
  App.RouteChanged.Connect(() => resetInteraction())
  Server.Connected.Connect((online) => {
    if (!online) {
      resetInteraction()
      return
    }
    // Reconnect is the primary recovery trigger: restore the memory-only server key immediately.
    void resyncKey()
    task.spawn(() => loadSettings())
  })

  ctx.Disposing.Connect(() => {
    // Cancel the undo/loading observer so a disposed plugin can never call Composer.InsertText("").
    stopWatch()
  })

  task.spawn(async () => {
    await loadSettings()
  })
})
