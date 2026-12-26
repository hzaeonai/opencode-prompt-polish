/** Plugin settings: normalization, validation, and RPC-safe snapshots. */

export const ACTIONS = ["polish", "expand"] as const
export type Action = (typeof ACTIONS)[number]

export const MODES = ["current", "custom"] as const
export type Mode = (typeof MODES)[number]

export interface CustomSettings {
  /** OpenAI-compatible endpoint or base URL. */
  url: string
  /** Model ID sent in the request body. */
  model: string
  /** Optional provider-specific reasoning_effort; empty follows the endpoint default. */
  reasoningEffort: string
  /** Optional environment variable name holding a bearer token; never the token itself. */
  apiKeyEnv: string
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
  error: string
}

export const SETTINGS_STORAGE_KEY = "settings:v1"

export const DEFAULT_SETTINGS: PluginSettings = Object.freeze({
  action: "polish",
  mode: "current",
  custom: Object.freeze({
    url: "",
    model: "",
    reasoningEffort: "",
    apiKeyEnv: "",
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

/** Lenient normalization for config-file defaults and persisted records. */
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
      reasoningEffort: clean(custom.reasoningEffort, 64),
      apiKeyEnv: clean(custom.apiKeyEnv, 128),
    },
  }
}

function hasControlCharacter(value: string): boolean {
  return /[\u0000-\u001f\u007f]/.test(value)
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
    return "模型 URL 不要包含用户名或密码，请改用 API Key 环境变量。"
  }
  if (hasControlCharacter(custom.model)) return "模型 ID 不能包含控制字符。"
  if (hasControlCharacter(custom.reasoningEffort)) return "推理强度不能包含换行或控制字符。"
  if (custom.apiKeyEnv && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(custom.apiKeyEnv)) {
    return "API Key 环境变量名只能包含英文字母、数字和下划线，且不能以数字开头。"
  }
  return ""
}

/** Validate a complete settings update before saving. */
export function validateSettings(settings: PluginSettings): string {
  if (!isAction(settings.action)) return "按钮动作无效。"
  if (!isMode(settings.mode)) return "模型来源无效。"
  if (settings.mode === "custom") return validateCustomSettings(settings.custom)
  if (settings.custom.apiKeyEnv && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(settings.custom.apiKeyEnv)) {
    return "API Key 环境变量名只能包含英文字母、数字和下划线，且不能以数字开头。"
  }
  return ""
}

/** Custom mode is usable only when all required fields are valid. */
export function customReady(settings: PluginSettings): boolean {
  if (settings.mode !== "custom") return true
  return validateCustomSettings(settings.custom) === ""
}
