import assert from "node:assert/strict"
import test from "node:test"
import {
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  customReady,
  normalizeSettings,
  validateCustomSettings,
  validateSettings,
} from "../src/settings.ts"
import { PromptPolishBackend } from "../src/service.ts"
import type { StorageLike } from "../src/service.ts"

function memoryStorage(initial?: Record<string, unknown>): StorageLike & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>(Object.entries(initial ?? {}))
  return {
    data,
    async get(key) {
      return data.get(key)
    },
    async set(key, value) {
      data.set(key, structuredClone(value))
    },
    async remove(key) {
      data.delete(key)
    },
  }
}

const custom = {
  url: " https://gateway.example/v1 ",
  model: " deepseek-chat ",
  reasoningEffort: " high ",
  apiKeyEnv: " CUSTOM_MODEL_KEY ",
}

test("normalizes valid options and falls back from invalid fields", () => {
  assert.deepEqual(
    normalizeSettings({ action: "expand", mode: "custom", custom }),
    {
      action: "expand",
      mode: "custom",
      custom: {
        url: "https://gateway.example/v1",
        model: "deepseek-chat",
        reasoningEffort: "high",
        apiKeyEnv: "CUSTOM_MODEL_KEY",
      },
    },
  )
  assert.deepEqual(normalizeSettings({ action: "other", mode: 1, custom: "no" }), DEFAULT_SETTINGS)
  assert.deepEqual(normalizeSettings(null), DEFAULT_SETTINGS)
})

test("custom validation catches missing fields, bad schemes, credentials in URL, and bad env names", () => {
  assert.match(validateCustomSettings({ ...DEFAULT_SETTINGS.custom }), /模型 URL/)
  assert.match(validateCustomSettings({ ...DEFAULT_SETTINGS.custom, url: "ftp://example.com", model: "m" }), /http/)
  assert.match(validateCustomSettings({ ...DEFAULT_SETTINGS.custom, url: "not a url", model: "m" }), /URL 格式/)
  assert.match(validateCustomSettings({ ...DEFAULT_SETTINGS.custom, url: "https://u:p@example.com/v1", model: "m" }), /不要包含用户名或密码/)
  assert.match(validateCustomSettings({ ...DEFAULT_SETTINGS.custom, url: "https://example.com/v1" }), /模型 ID/)
  assert.match(
    validateCustomSettings({ ...DEFAULT_SETTINGS.custom, url: "https://example.com/v1", model: "m", reasoningEffort: "high\nx" }),
    /控制字符/,
  )
  assert.match(
    validateCustomSettings({ ...DEFAULT_SETTINGS.custom, url: "https://example.com/v1", model: "m", apiKeyEnv: "1BAD" }),
    /环境变量名/,
  )
  assert.equal(validateCustomSettings({
    url: "http://127.0.0.1:8080/v1",
    model: "local-model",
    reasoningEffort: "",
    apiKeyEnv: "",
  }), "")
  assert.equal(customReady({ action: "polish", mode: "current", custom: { ...DEFAULT_SETTINGS.custom } }), true)
  assert.equal(customReady({ action: "polish", mode: "custom", custom: { ...DEFAULT_SETTINGS.custom } }), false)
})

test("settings default to config options, save overrides to plugin storage, and reset cleanly", async () => {
  const storage = memoryStorage()
  const configured = normalizeSettings({ action: "expand", mode: "custom", custom: { ...custom, apiKeyEnv: "" } })
  const backend = new PromptPolishBackend({ options: configured, storage })

  const initial = await backend.getSettings()
  assert.equal(initial.ok, true)
  assert.equal(initial.saved, false)
  assert.deepEqual(initial.settings, configured)

  const next = {
    action: "polish" as const,
    mode: "custom" as const,
    custom: {
      url: "https://gateway.example/v1/chat/completions",
      model: "writer-model",
      reasoningEffort: "medium",
      apiKeyEnv: "WRITER_KEY",
    },
  }
  const updated = await backend.updateSettings(next)
  assert.deepEqual(updated, { ok: true, settings: next, saved: true, error: "" })
  assert.deepEqual(storage.data.get(SETTINGS_STORAGE_KEY), next)

  const otherProcess = new PromptPolishBackend({ options: configured, storage })
  assert.deepEqual((await otherProcess.getSettings()).settings, next)

  const reset = await otherProcess.resetSettings()
  assert.equal(reset.ok, true)
  assert.equal(reset.saved, false)
  assert.deepEqual(reset.settings, configured)
  assert.equal(storage.data.has(SETTINGS_STORAGE_KEY), false)
})

test("invalid custom updates are rejected without overwriting saved settings", async () => {
  const storage = memoryStorage()
  const backend = new PromptPolishBackend({ options: {}, storage })
  const valid = {
    action: "polish" as const,
    mode: "custom" as const,
    custom: {
      url: "https://gateway.example/v1",
      model: "m1",
      reasoningEffort: "",
      apiKeyEnv: "",
    },
  }
  assert.equal((await backend.updateSettings(valid)).ok, true)
  const invalid = { ...valid, custom: { ...valid.custom, url: "file:///tmp/model", model: "m2" } }
  const result = await backend.updateSettings(invalid)
  assert.equal(result.ok, false)
  assert.match(result.error, /http/)
  assert.deepEqual(result.settings, valid)
  assert.deepEqual(storage.data.get(SETTINGS_STORAGE_KEY), valid)
})

test("storage failures are returned as readable errors rather than thrown", async () => {
  const broken: StorageLike = {
    async get() {
      throw new Error("disk offline\nstack")
    },
    async set() {
      throw new Error("read only")
    },
    async remove() {
      throw new Error("read only")
    },
  }
  const backend = new PromptPolishBackend({ options: {}, storage: broken })
  const read = await backend.getSettings()
  assert.equal(read.ok, false)
  assert.equal(read.error, "读取设置失败：disk offline stack")
  const write = await backend.updateSettings({ ...DEFAULT_SETTINGS })
  assert.equal(write.ok, false)
  assert.match(write.error, /保存设置失败/)
  const reset = await backend.resetSettings()
  assert.equal(reset.ok, false)
  assert.match(reset.error, /恢复默认设置失败/)
  assert.equal(validateSettings(DEFAULT_SETTINGS), "")
})
