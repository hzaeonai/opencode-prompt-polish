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

const RPC_ID = "opencode-prompt-polish"
const SETTINGS_PAGE_ID = "prompt-polish"
const DRAFT_LIMIT = 12000
const ACK_TIMEOUT_MS = 1500
const MIN_LOADING_MS = 600
const WATCH_STEP_SECONDS = 0.05
const REQUEST_RPC_TIMEOUT_SECONDS = 95

type Mode = "current" | "custom"

interface CustomSettings {
  url: string
  model: string
  reasoningEffort: string
  apiKeyEnv: string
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
  error: string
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
  custom: { url: "", model: "", reasoningEffort: "", apiKeyEnv: "" },
}

function cloneSettings(value: Settings): Settings {
  return {
    action: value.action,
    mode: value.mode,
    custom: {
      url: value.custom.url,
      model: value.custom.model,
      reasoningEffort: value.custom.reasoningEffort,
      apiKeyEnv: value.custom.apiKeyEnv,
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
      reasoningEffort: text(customRaw.reasoningEffort),
      apiKeyEnv: text(customRaw.apiKeyEnv),
    },
  }
}

function validationError(settings: Settings): string {
  if (settings.action !== "polish" && settings.action !== "expand") return "按钮动作无效。"
  if (settings.mode !== "current" && settings.mode !== "custom") return "模型来源无效。"
  if (settings.custom.apiKeyEnv && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(settings.custom.apiKeyEnv)) {
    return "API Key 环境变量名只能包含英文字母、数字和下划线，且不能以数字开头。"
  }
  if (settings.mode !== "custom") return ""
  if (!settings.custom.url) return "自定义模式需要填写模型 URL。"
  if (!settings.custom.model) return "自定义模式需要填写模型 ID。"
  if (!/^https?:\/\/[^\s/]+/i.test(settings.custom.url)) {
    return "模型 URL 只支持 http:// 或 https://，并需要填写主机地址。"
  }
  if (/^https?:\/\/[^/@\s]+@/.test(settings.custom.url)) {
    return "模型 URL 不要包含用户名或密码，请改用 API Key 环境变量。"
  }
  if (/\s/.test(settings.custom.model)) return "模型 ID 不能包含空白字符。"
  return ""
}

function customReady(settings: Settings): boolean {
  return validationError(settings) === ""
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

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Composer = ctx.GetService("Composer")
  const App = ctx.GetService("App")
  const Tabs = ctx.GetService("Tabs")
  const Layout = ctx.GetService("Layout")
  const Toast = ctx.GetService("Toast")
  const Menu = ctx.GetService("Menu")

  const changed = ctx.CreateSignal()
  const buttonChanged = ctx.CreateSignal()

  let settings: Settings | null = null
  let draft: Settings = normalizeSettings(cloneSettings(DEFAULT_SETTINGS))
  let saved = false
  let settingsStatus: "loading" | "ready" | "error" = "loading"
  let settingsError = ""
  let saving = false
  let resetting = false
  let actionError = ""
  let loadSequence = 0

  const urlEditor = ctx.CreateEditor("")
  const modelEditor = ctx.CreateEditor("")
  const effortEditor = ctx.CreateEditor("")
  const apiKeyEnvEditor = ctx.CreateEditor("")

  let phase: Phase = idle()
  let attemptSequence = 0
  let watchToken = 0
  let watchTimer: number | null = null
  let watchActive = false
  let loadingRendered = false
  let loadingShownAt = 0
  let loadingWaiters: Array<() => void> = []
  let idleRendered = false
  let phaseAt = 0

  function setEditor(editor: Editor, value: string): void {
    if (editor.Text() !== value) editor.SetText(value)
  }

  function applySettings(value: Settings, savedFlag?: boolean): void {
    const next = normalizeSettings(value)
    settings = cloneSettings(next)
    draft = normalizeSettings(next)
    if (savedFlag !== undefined) saved = savedFlag
    settingsStatus = "ready"
    settingsError = ""
    setEditor(urlEditor, next.custom.url)
    setEditor(modelEditor, next.custom.model)
    setEditor(effortEditor, next.custom.reasoningEffort)
    setEditor(apiKeyEnvEditor, next.custom.apiKeyEnv)
    changed.Fire()
    buttonChanged.Fire()
  }

  function formSettings(): Settings {
    return normalizeSettings({
      action: draft.action,
      mode: draft.mode,
      custom: {
        url: urlEditor.Text(),
        model: modelEditor.Text(),
        reasoningEffort: effortEditor.Text(),
        apiKeyEnv: apiKeyEnvEditor.Text(),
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

  async function loadSettings(): Promise<void> {
    const sequence = ++loadSequence
    settingsStatus = "loading"
    settingsError = ""
    actionError = ""
    changed.Fire()
    buttonChanged.Fire()
    if (!Server.IsLive()) {
      settingsStatus = "error"
      settingsError = "OpenCode 服务未连接，无法读取提示词润色设置。"
      changed.Fire()
      buttonChanged.Fire()
      return
    }
    try {
      const res = await rpc<SettingsResponse>("getSettings", {})
      if (sequence !== loadSequence) return
      if (!res.ok || !res.json) throw new Error(res.error ?? `RPC 请求失败（HTTP ${res.status}）`)
      if (!res.json.ok) throw new Error(res.json.error || "读取设置失败")
      applySettings(res.json.settings, res.json.saved)
    } catch (error) {
      if (sequence !== loadSequence) return
      settingsStatus = "error"
      settingsError = errorText(error)
      changed.Fire()
      buttonChanged.Fire()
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
    loadingShownAt = 0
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
    loadingShownAt = Date.now()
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
      if (!loadingRendered) buttonChanged.Fire()
      return
    }
    if (phase.kind === "applying") {
      const next = onComposerText(phase, Composer.Text(), now)
      if (next !== phase) {
        phase = next
        phaseAt = now
        armWatch(token)
        buttonChanged.Fire()
      } else if (now - phaseAt >= ACK_TIMEOUT_MS) {
        phase = idle()
        idleRendered = false
        armWatch(token)
        buttonChanged.Fire()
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
        buttonChanged.Fire()
      } else if (now - phaseAt >= ACK_TIMEOUT_MS) {
        phase = idle()
        idleRendered = false
        armWatch(token)
        buttonChanged.Fire()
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
        buttonChanged.Fire()
        return
      }
      armWatch(token)
      buttonChanged.Fire()
      return
    }
    // Idle after expiry/reset: confirm the idle button actually rendered before retiring the timer.
    if (idleRendered) {
      stopWatch()
      return
    }
    armWatch(token)
    buttonChanged.Fire()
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
    buttonChanged.Fire()
    try {
      Composer.SetText(next.before)
    } catch (error) {
      if (phase === next) {
        phase = previous
        buttonChanged.Fire()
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
    const startedAt = Date.now()
    const initialAction = settings?.action ?? "polish"
    const current = phase
    if (current.kind !== "idle") return
    phase = requesting(initialAction, attempt)
    beginWatch()
    buttonChanged.Fire()

    let action: Action = initialAction
    try {
      // Do not start any RPC until the host has actually built the loading spinner for this click.
      // Waiting on the render confirmation (not only a clock tick) prevents a fast reply from
      // replacing the idle icon straight with undo before a spinner frame ever existed.
      await waitForLoadingRendered()
      if (!isRequesting(attempt)) return
      const settingsResponse = await rpc<SettingsResponse>("getSettings", {})
      if (phase.kind !== "requesting" || phase.attempt !== attempt) {
        if (phase.kind === "idle") buttonChanged.Fire()
        return
      }
      if (!settingsResponse.ok || !settingsResponse.json) {
        throw new Error(settingsResponse.error ?? `RPC 请求失败（HTTP ${settingsResponse.status}）`)
      }
      if (!settingsResponse.json.ok) throw new Error(settingsResponse.json.error || "读取设置失败")
      applySettings(settingsResponse.json.settings, settingsResponse.json.saved)
      if (phase.kind !== "requesting" || phase.attempt !== attempt) {
        if ((phase as Phase).kind === "idle") buttonChanged.Fire()
        return
      }
      if (!scopeIsActive(scope)) {
        resetInteraction()
        return
      }

      const latest = settings
      if (!latest) throw new Error("设置尚未就绪。")
      const invalid = validationError(latest)
      if (invalid) throw new Error(invalid)
      action = latest.action
      if (phase.action !== action) {
        phase = requesting(action, attempt)
        buttonChanged.Fire()
      }

      const refreshedText = Composer.Text()
      if (refreshedText !== before) {
        before = refreshedText
        if (!before.trim()) {
          phase = idle()
          buttonChanged.Fire()
          return
        }
        if (codePointLength(before) > DRAFT_LIMIT) {
          phase = idle()
          buttonChanged.Fire()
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
        if (phase.kind === "idle") buttonChanged.Fire()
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

      // Keep the icon-only spinner on screen briefly even when the model answers almost instantly.
      const shownAt = loadingShownAt || startedAt
      const remainingLoading = MIN_LOADING_MS - (Date.now() - shownAt)
      if (remainingLoading > 0) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, remainingLoading)
        })
      }
      if (phase.kind !== "requesting" || phase.attempt !== attempt) return
      if (!scopeIsActive(scope)) {
        resetInteraction()
        return
      }

      if (Composer.Text() !== before) {
        phase = idle()
        buttonChanged.Fire()
        Toast.Info("草稿已变化", "结果没有写回，避免覆盖你刚刚的修改。")
        return
      }
      if (after === before) {
        phase = idle()
        buttonChanged.Fire()
        Toast.Info("草稿保持不变", "模型认为当前表达已经清晰，没有给出改动。")
        return
      }

      phase = applying(result.json.action, attempt, before, after)
      phaseAt = Date.now()
      buttonChanged.Fire()
      try {
        Composer.SetText(after)
      } catch (error) {
        if (phase.kind === "applying" && phase.attempt === attempt) {
          phase = idle()
          buttonChanged.Fire()
        }
        throw error
      }
      // The host-scheduled watcher observes acknowledgement, drives the fade and expires the
      // window from wall-clock time even when the window is otherwise idle.
    } catch (error) {
      if (phase.kind !== "requesting" || phase.attempt !== attempt) return
      phase = idle()
      buttonChanged.Fire()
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
        if (settleStaleUndo(Date.now())) buttonChanged.Fire()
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
    saving = true
    actionError = ""
    changed.Fire()
    try {
      const res = await rpc<SettingsResponse>("updateSettings", { settings: next })
      if (!res.ok || !res.json) throw new Error(res.error ?? `RPC 请求失败（HTTP ${res.status}）`)
      if (!res.json.ok) throw new Error(res.json.error || "保存失败")
      applySettings(res.json.settings, true)
      Toast.Success(
        "设置已保存",
        res.json.settings.mode === "custom" ? "按钮将使用自定义模型。" : "按钮将跟随输入框的当前模型与推理强度。",
      )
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
    resetting = true
    actionError = ""
    changed.Fire()
    try {
      const res = await rpc<SettingsResponse>("resetSettings", {})
      if (!res.ok || !res.json) throw new Error(res.error ?? `RPC 请求失败（HTTP ${res.status}）`)
      if (!res.json.ok) throw new Error(res.json.error || "恢复失败")
      applySettings(res.json.settings, false)
      Toast.Info("已恢复配置默认值", "界面保存的设置覆盖已移除。")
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
              { id: "prompt-polish-effort", title: "推理强度", description: "作为 reasoning_effort 发送，留空使用服务默认值。" },
              ui.field({
                editor: effortEditor,
                label: "推理强度",
                placeholder: "low / medium / high / …",
                mono: true,
                w: 320,
                disabled: busy,
                clearable: effortEditor.Text().length > 0,
              }),
            ),
            ui.settingsRow(
              { id: "prompt-polish-key-env", title: "API Key 环境变量", description: "保存密钥的环境变量名，留空不发送鉴权。" },
              ui.field({
                editor: apiKeyEnvEditor,
                label: "API Key 环境变量名",
                placeholder: "例如 OPENAI_API_KEY",
                mono: true,
                w: 320,
                disabled: busy,
                clearable: apiKeyEnvEditor.Text().length > 0,
              }),
            ),
          ])
        : null,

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
        effortEditor.Version(),
        apiKeyEnvEditor.Version(),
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
          actionError,
          settingsError,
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
    task.spawn(() => loadSettings())
  })

  task.spawn(async () => {
    await loadSettings()
  })
})
