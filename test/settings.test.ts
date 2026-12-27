import assert from "node:assert/strict"
import test from "node:test"
import {
  API_KEY_ENV_NAME,
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  apiKeyAllowedForUrl,
  customReady,
  normalizeSettings,
  validateApiKey,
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

function memoryKeyStore() {
  let value = ""
  return { get: () => value, set: (next: string) => void (value = next) }
}

const custom = {
  url: " https://gateway.example/v1 ",
  model: " deepseek-chat ",
  reasoningEffort: " high ",
  apiKeyEnv: "LEGACY_ENV_NAME",
}

test("normalizes valid options, drops legacy key fields, and falls back from invalid fields", () => {
  assert.deepEqual(normalizeSettings({ action: "expand", mode: "custom", custom }), {
    action: "expand",
    mode: "custom",
    custom: {
      url: "https://gateway.example/v1",
      model: "deepseek-chat",
      reasoningEffort: "high",
    },
  })
  assert.deepEqual(normalizeSettings({ action: "other", mode: 1, custom: "no" }), DEFAULT_SETTINGS)
  assert.equal(normalizeSettings({ custom: { ...custom, reasoningEffort: " HIGH " } }).custom.reasoningEffort, "high")
  assert.equal(normalizeSettings({ custom: { ...custom, reasoningEffort: "minimal" } }).custom.reasoningEffort, "off")
  assert.equal(normalizeSettings({ custom: { ...custom, reasoningEffort: "default" } }).custom.reasoningEffort, "off")
  assert.deepEqual(normalizeSettings(null), DEFAULT_SETTINGS)
})

test("custom validation catches missing fields, bad schemes and credentials embedded in URL", () => {
  assert.match(validateCustomSettings({ ...DEFAULT_SETTINGS.custom }), /模型 URL/)
  assert.match(validateCustomSettings({ ...DEFAULT_SETTINGS.custom, url: "ftp://example.com", model: "m" }), /http/)
  assert.match(validateCustomSettings({ ...DEFAULT_SETTINGS.custom, url: "not a url", model: "m" }), /URL 格式/)
  assert.match(
    validateCustomSettings({ ...DEFAULT_SETTINGS.custom, url: "https://u:p@example.com/v1", model: "m" }),
    /不要包含用户名或密码/,
  )
  assert.match(validateCustomSettings({ ...DEFAULT_SETTINGS.custom, url: "https://example.com/v1" }), /模型 ID/)
  assert.equal(
    validateCustomSettings({
      url: "http://127.0.0.1:8080/v1",
      model: "local-model",
      reasoningEffort: "off",
    }),
    "",
  )
  assert.equal(customReady({ action: "polish", mode: "current", custom: { ...DEFAULT_SETTINGS.custom } }), true)
  assert.equal(customReady({ action: "polish", mode: "custom", custom: { ...DEFAULT_SETTINGS.custom } }), false)
})

test("API key policy allows HTTPS or loopback HTTP only and rejects control characters", () => {
  assert.equal(apiKeyAllowedForUrl("https://models.example/v1"), true)
  assert.equal(apiKeyAllowedForUrl("http://127.0.0.1:11434/v1"), true)
  assert.equal(apiKeyAllowedForUrl("http://localhost:8080/v1"), true)
  assert.equal(apiKeyAllowedForUrl("http://[::1]:8080/v1"), true)
  assert.equal(apiKeyAllowedForUrl("http://models.example/v1"), false)
  assert.equal(apiKeyAllowedForUrl("file:///tmp/model"), false)
  assert.equal(apiKeyAllowedForUrl("not a url"), false)
  assert.match(validateApiKey("secret\nkey"), /换行或空字节/)
  assert.match(validateApiKey("secret\0key"), /换行或空字节/)
})

test("loopback HTTP requires a strict 127.0.0.0/8 dotted quad, never a 127. prefix hostname", () => {
  // Prefix lookalikes resolve to public/misconfigured hosts and must never receive a Bearer key.
  assert.equal(apiKeyAllowedForUrl("http://127.evil.com/v1"), false)
  assert.equal(apiKeyAllowedForUrl("http://127.0.0.1.nip.io/v1"), false)
  assert.equal(apiKeyAllowedForUrl("http://127.999.0.1/v1"), false)
  assert.equal(apiKeyAllowedForUrl("http://127.0.0.256/v1"), false)
  assert.equal(apiKeyAllowedForUrl("http://127.0.0.1.evil.example/v1"), false)
  // Genuine loopback, private-name loopback and HTTPS remain available.
  assert.equal(apiKeyAllowedForUrl("http://127.0.0.1:8080/v1"), true)
  assert.equal(apiKeyAllowedForUrl("http://127.0.1.1/v1"), true)
  assert.equal(apiKeyAllowedForUrl("http://127.255.255.254/v1"), true)
  assert.equal(apiKeyAllowedForUrl("http://[::1]:8080/v1"), true)
  assert.equal(apiKeyAllowedForUrl("http://sub.localhost/v1"), true)
  assert.equal(apiKeyAllowedForUrl("http://localhost:11434/v1"), true)
  assert.equal(apiKeyAllowedForUrl("https://api.example.com/v1"), true)
})

test("API key limit counts UTF-8 bytes, not UTF-16 code units", () => {
  // ASCII one-byte boundary.
  assert.equal(validateApiKey("a".repeat(2560)), "")
  assert.match(validateApiKey("a".repeat(2561)), /2560.*UTF-8 字节/)
  // Three-byte BMP character: 853 * 3 = 2559 bytes fits; 854 * 3 = 2562 bytes overflows despite .length < 2560.
  assert.equal("密".repeat(853).length, 853)
  assert.equal(validateApiKey("密".repeat(853)), "")
  assert.match(validateApiKey("密".repeat(854)), /UTF-8 字节/)
  // Four-byte emoji surrogate pair: 640 * 4 = 2560 bytes fits; 641 * 4 = 2564 overflows though .length is only 1282.
  assert.equal("😀".repeat(640).length, 1280)
  assert.equal(validateApiKey("😀".repeat(640)), "")
  assert.match(validateApiKey("😀".repeat(641)), /UTF-8 字节/)
  // Mixed-width boundary: 2559 ASCII bytes + one two-byte character overflows by one byte.
  assert.match(validateApiKey("a".repeat(2559) + "é"), /UTF-8 字节/)
})

test("settings default to config options, save overrides without keys, and reset cleanly", async () => {
  const storage = memoryStorage()
  const configured = normalizeSettings({ action: "expand", mode: "custom", custom })
  const backend = new PromptPolishBackend({ options: configured, storage })

  const initial = await backend.getSettings()
  assert.equal(initial.ok, true)
  assert.equal(initial.saved, false)
  assert.equal(initial.apiKeySet, false)
  assert.deepEqual(initial.settings, configured)

  const next = {
    action: "polish" as const,
    mode: "custom" as const,
    custom: {
      url: "https://gateway.example/v1/chat/completions",
      model: "writer-model",
      reasoningEffort: "medium",
    },
  }
  const updated = await backend.updateSettings(next)
  assert.deepEqual(updated, { ok: true, settings: next, saved: true, apiKeySet: false, error: "" })
  assert.deepEqual(storage.data.get(SETTINGS_STORAGE_KEY), next)
  assert.equal(JSON.stringify(storage.data).includes("secret"), false)

  const otherProcess = new PromptPolishBackend({ options: configured, storage })
  assert.deepEqual((await otherProcess.getSettings()).settings, next)

  const reset = await otherProcess.resetSettings()
  assert.equal(reset.ok, true)
  assert.equal(reset.saved, false)
  assert.deepEqual(reset.settings, configured)
  assert.equal(storage.data.has(SETTINGS_STORAGE_KEY), false)
})

test("runtime API keys stay in memory, are never returned by settings RPC and survive stored settings", async () => {
  const storage = memoryStorage()
  const backend = new PromptPolishBackend(
    { options: {}, storage },
    { runtimeKeyStore: memoryKeyStore() },
  )
  assert.deepEqual(backend.setApiKey("  runtime-secret  "), { apiKeySet: true })
  assert.equal(JSON.stringify(storage.data).includes("runtime-secret"), false)
  const settings = await backend.getSettings()
  assert.equal(settings.apiKeySet, true)
  assert.equal(JSON.stringify(settings).includes("runtime-secret"), false)
  const updated = await backend.updateSettings(DEFAULT_SETTINGS)
  assert.equal(updated.apiKeySet, true)
  assert.equal(JSON.stringify(updated).includes("runtime-secret"), false)
  assert.deepEqual(backend.setApiKey(""), { apiKeySet: false })
  assert.throws(() => backend.setApiKey("bad\nkey"), /换行或空字节/)
  // Runtime RPC validation uses the same 2560 UTF-8 byte ceiling.
  assert.throws(() => backend.setApiKey("密".repeat(854)), /UTF-8 字节/)
  assert.deepEqual(backend.setApiKey("😀".repeat(640)), { apiKeySet: true })
})

test("environment fallback uses the unified variable name without echoing its value", async () => {
  const backend = new PromptPolishBackend(
    { options: {}, storage: memoryStorage() },
    { env: { [API_KEY_ENV_NAME]: "env-secret" } },
  )
  const settings = await backend.getSettings()
  assert.equal(settings.apiKeySet, true)
  assert.equal(JSON.stringify(settings).includes("env-secret"), false)
  assert.deepEqual(backend.setApiKey(""), { apiKeySet: true })
  const runtimeWins = new PromptPolishBackend({ options: {}, storage: memoryStorage() }, { env: { [API_KEY_ENV_NAME]: "env" } })
  runtimeWins.setApiKey("")
  assert.equal(runtimeWins.hasApiKey(), true)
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
      reasoningEffort: "off",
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
