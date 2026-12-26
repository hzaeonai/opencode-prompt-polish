import assert from "node:assert/strict"
import test from "node:test"
import { DRAFT_LIMIT, buildNativePrompt } from "../src/prompt.ts"
import { PromptPolishBackend } from "../src/service.ts"
import type { BackendContext, StorageLike } from "../src/service.ts"
import { normalizeSettings } from "../src/settings.ts"

function memoryStorage(initial?: Record<string, unknown>): StorageLike {
  const data = new Map<string, unknown>(Object.entries(initial ?? {}))
  return {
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

const customBase = {
  action: "polish" as const,
  mode: "custom" as const,
  custom: {
    url: "https://gateway.example/v1",
    model: "writer-model",
    reasoningEffort: "medium",
    apiKeyEnv: "",
  },
}

test("default mode calls the native stateless text endpoint with the composer's model and variant", async () => {
  const calls: any[] = []
  const generate = {
    async text(this: unknown, input: any) {
      calls.push({ receiver: this, input })
      return { text: "请修复登录问题。" }
    },
  }
  const backend = new PromptPolishBackend({ storage: memoryStorage(), experimental: { generate } })
  const result = await backend.refine({
    text: "修一下登录",
    action: "polish",
    selection: { providerID: "anthropic", modelID: "claude-sonnet", variant: "high" },
  })
  assert.deepEqual(result, {
    ok: true,
    text: "请修复登录问题。",
    action: "polish",
    mode: "current",
    providerID: "anthropic",
    modelID: "claude-sonnet",
    variant: "high",
    error: "",
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].receiver, generate)
  assert.deepEqual(calls[0].input.model, { providerID: "anthropic", id: "claude-sonnet", variant: "high" })
  assert.equal(calls[0].input.prompt, buildNativePrompt("polish", "修一下登录"))
})

test("default variant is omitted rather than guessed, and expand uses its own prompt", async () => {
  let received: any
  const backend = new PromptPolishBackend({
    storage: memoryStorage(),
    experimental: {
      generate: {
        async text(input: any) {
          received = input
          return { text: "请说明登录失败的复现步骤、预期结果与实际结果，并附上相关日志。" }
        },
      },
    },
  })
  const result = await backend.refine({
    text: "登录坏了，帮我看看",
    action: "expand",
    selection: { providerID: "openai", modelID: "gpt-x" },
  })
  assert.equal(result.ok, true)
  assert.equal(result.action, "expand")
  assert.equal(result.variant, "")
  assert.deepEqual(received.model, { providerID: "openai", id: "gpt-x" })
  assert.match(received.prompt, /Task: expand the draft/)
  assert.equal("variant" in received.model, false)
})

test("progressively missing model or unavailable native API leaves the draft untouched with a clear error", async () => {
  let called = false
  const unavailable = new PromptPolishBackend({ storage: memoryStorage() })
  const noSelection = new PromptPolishBackend({
    storage: memoryStorage(),
    experimental: {
      generate: {
        async text() {
          called = true
          return { text: "never" }
        },
      },
    },
  })
  const first = await unavailable.refine({ text: "草稿", action: "polish", selection: { providerID: "p", modelID: "m" } })
  assert.equal(first.ok, false)
  assert.equal(first.text, "")
  assert.match(first.error, /不支持/)
  const second = await noSelection.refine({ text: "草稿", action: "polish", selection: { providerID: " ", modelID: "m" } })
  assert.equal(second.ok, false)
  assert.match(second.error, /没有可用的模型选择/)
  assert.equal(called, false)
})

test("native failures are clipped to one short line and timeouts return the original draft unchanged", async () => {
  const failing = new PromptPolishBackend(
    {
      storage: memoryStorage(),
      experimental: {
        generate: {
          async text() {
            throw new Error(`401 unauthorized\n${"details ".repeat(200)}`)
          },
        },
      },
    },
    { timeoutMs: 1000 },
  )
  const failed = await failing.refine({ text: "草稿", action: "polish", selection: { providerID: "p", modelID: "m" } })
  assert.equal(failed.ok, false)
  assert.equal(failed.text, "")
  assert.ok(!failed.error.includes("\n"))
  assert.ok(failed.error.length <= 300)

  const hanging = new PromptPolishBackend(
    {
      storage: memoryStorage(),
      experimental: {
        generate: {
          text: () => new Promise(() => {}),
        },
      },
    },
    { timeoutMs: 30 },
  )
  const timeout = await hanging.refine({ text: "草稿", action: "polish", selection: { providerID: "p", modelID: "m" } })
  assert.equal(timeout.ok, false)
  assert.match(timeout.error, /超时/)
})

test("custom mode uses the saved endpoint/model/effort and never calls the native generator", async () => {
  let nativeCalled = false
  let request: { url: string; init: any; body: any } | undefined
  const fakeFetch = (async (url: any, init: any) => {
    request = { url: String(url), init, body: JSON.parse(String(init.body)) }
    return new Response(
      JSON.stringify({ choices: [{ message: { content: "请修复登录问题。" }, finish_reason: "stop" }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    )
  }) as typeof fetch
  const backend = new PromptPolishBackend(
    {
      options: customBase,
      storage: memoryStorage(),
      experimental: {
        generate: {
          async text() {
            nativeCalled = true
            return { text: "wrong route" }
          },
        },
      },
    },
    { fetch: fakeFetch, env: {}, timeoutMs: 1000 },
  )
  const result = await backend.refine({
    text: "修一下登录",
    action: "polish",
    selection: { providerID: "p", modelID: "m" },
  })
  assert.equal(result.ok, true)
  assert.equal(result.mode, "custom")
  assert.equal(result.providerID, "custom")
  assert.equal(result.modelID, "writer-model")
  assert.equal(result.variant, "medium")
  assert.equal(nativeCalled, false)
  assert.equal(request?.url, "https://gateway.example/v1/chat/completions")
  assert.equal(request?.body.model, "writer-model")
  assert.equal(request?.body.reasoning_effort, "medium")
  assert.equal(request?.body.messages[0].role, "system")
  assert.equal(request?.init.headers.authorization, undefined)
})

test("custom mode rejects incomplete settings before making any request", async () => {
  let fetched = false
  const backend = new PromptPolishBackend(
    {
      options: { action: "polish", mode: "custom", custom: { url: "https://gateway.example/v1", model: "", reasoningEffort: "", apiKeyEnv: "" } },
      storage: memoryStorage(),
    },
    {
      fetch: (async () => {
        fetched = true
        return new Response("{}")
      }) as typeof fetch,
      env: {},
    },
  )
  const result = await backend.refine({
    text: "修一下登录",
    action: "polish",
    selection: { providerID: "p", modelID: "m" },
  })
  assert.equal(result.ok, false)
  assert.match(result.error, /模型 ID/)
  assert.equal(fetched, false)
})

test("deterministic guards reject changed protected content from any route", async () => {
  const backend = new PromptPolishBackend({
    storage: memoryStorage(),
    experimental: {
      generate: {
        async text() {
          return { text: "请修复登录问题，保留 3 个用例并重试。" }
        },
      },
    },
  })
  const result = await backend.refine({
    text: "修复登录问题，保留 2 个用例",
    action: "polish",
    selection: { providerID: "p", modelID: "m" },
  })
  assert.equal(result.ok, false)
  assert.equal(result.text, "")
  assert.match(result.error, /受保护的数字/)
})

test("empty, oversized, and invalid-action requests never reach the model", async () => {
  let calls = 0
  const backend = new PromptPolishBackend({
    storage: memoryStorage(),
    experimental: {
      generate: {
        async text() {
          calls += 1
          return { text: "不应被调用" }
        },
      },
    },
  })
  const empty = await backend.refine({ text: "  \n", action: "polish", selection: { providerID: "p", modelID: "m" } })
  assert.equal(empty.ok, false)
  assert.match(empty.error, /为空/)
  const long = await backend.refine({ text: "字".repeat(DRAFT_LIMIT + 1), action: "polish", selection: { providerID: "p", modelID: "m" } })
  assert.equal(long.ok, false)
  assert.match(long.error, /12000/)
  const invalid = await backend.refine({ text: "草稿", action: "rewrite" as any, selection: { providerID: "p", modelID: "m" } })
  assert.equal(invalid.ok, false)
  assert.match(invalid.error, /按钮动作无效/)
  assert.equal(calls, 0)
})

test("saved storage overrides option defaults and corrupt values fall back safely", async () => {
  const storage = memoryStorage({ "settings:v1": { action: "expand", mode: "future-mode", custom: { url: 12 } } })
  const backend = new PromptPolishBackend({ options: normalizeSettings(customBase), storage })
  const got = await backend.getSettings()
  assert.equal(got.ok, true)
  assert.equal(got.saved, true)
  assert.equal(got.settings.action, "expand")
  assert.equal(got.settings.mode, "current")
  assert.equal(got.settings.custom.url, "")
})
