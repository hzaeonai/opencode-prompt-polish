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

function memoryKeyStore() {
  let value = ""
  return { get: () => value, set: (next: string) => void (value = next) }
}

const customBase = {
  action: "polish" as const,
  mode: "custom" as const,
  custom: {
    url: "https://gateway.example/v1",
    model: "writer-model",
    reasoningEffort: "medium",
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

test("a lightly rewritten expand response is reported as insufficient instead of silent success", async () => {
  const backend = new PromptPolishBackend({
    storage: memoryStorage(),
    experimental: {
      generate: {
        async text() {
          return { text: "请帮我看看登录的问题。" }
        },
      },
    },
  })
  const result = await backend.refine({
    text: "登录坏了，帮我看看",
    action: "expand",
    selection: { providerID: "openai", modelID: "gpt-x" },
  })
  assert.equal(result.ok, false)
  assert.equal(result.text, "")
  assert.equal(result.action, "expand")
  assert.match(result.error, /没有形成明显扩写/)
  const usage = await backend.getUsage("all")
  assert.equal(usage.requests, 1)
  assert.equal(usage.successes, 0)
  assert.equal(usage.failures, 1)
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
      options: { action: "polish", mode: "custom", custom: { url: "https://gateway.example/v1", model: "", reasoningEffort: "" } },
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

const customSuccess = (content = "请修复登录问题。", usage: Record<string, number> = { prompt_tokens: 321, completion_tokens: 45 }) =>
  new Response(
    JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }], usage }),
    { status: 200, headers: { "content-type": "application/json" } },
  )

test("keyless custom 401 waits for hot-reload key recovery, retries once and records exactly one success", async () => {
  const seenAuth: Array<string | undefined> = []
  let backend: PromptPolishBackend
  const fakeFetch = (async (_url: any, init: any) => {
    seenAuth.push(init.headers.authorization)
    if (seenAuth.length === 1) {
      setTimeout(() => backend.setApiKey("recovered-secret"), 5)
      return new Response(JSON.stringify({ error: { message: "missing api key after reload" } }), {
        status: 401,
        headers: { "content-type": "application/json" },
      })
    }
    return customSuccess()
  }) as typeof fetch
  backend = new PromptPolishBackend(
    { options: customBase, storage: memoryStorage() },
    { fetch: fakeFetch, env: {}, now: () => 1_800_000_000_000, keyRecoveryTimeoutMs: 500, runtimeKeyStore: memoryKeyStore() },
  )
  const result = await backend.refine({
    text: "修一下登录",
    action: "polish",
    selection: { providerID: "p", modelID: "m" },
  })
  assert.equal(result.ok, true)
  assert.equal(result.mode, "custom")
  assert.equal(result.text, "请修复登录问题。")
  assert.deepEqual(seenAuth, [undefined, "Bearer recovered-secret"])
  // One logical call: the internal 401 retry is neither a second request statistic nor a failure.
  const usage = await backend.getUsage("all")
  assert.equal(usage.requests, 1)
  assert.equal(usage.successes, 1)
  assert.equal(usage.failures, 0)
  assert.equal(usage.totalTokens, 366)
  assert.equal(usage.estimated, false)
})

test("keyless custom 401 without recovery waits briefly once, fails once and never loops", async () => {
  const seenAuth: Array<string | undefined> = []
  const fakeFetch = (async (_url: any, init: any) => {
    seenAuth.push(init.headers.authorization)
    return new Response(JSON.stringify({ error: { message: "still missing key" } }), {
      status: 401,
      headers: { "content-type": "application/json" },
    })
  }) as typeof fetch
  const backend = new PromptPolishBackend(
    { options: customBase, storage: memoryStorage() },
    { fetch: fakeFetch, env: {}, now: () => 1_800_000_000_000, keyRecoveryTimeoutMs: 35, runtimeKeyStore: memoryKeyStore() },
  )
  const started = Date.now()
  const result = await backend.refine({
    text: "修一下登录",
    action: "polish",
    selection: { providerID: "p", modelID: "m" },
  })
  const elapsed = Date.now() - started
  assert.equal(result.ok, false)
  assert.equal(result.text, "")
  assert.match(result.error, /HTTP 401/)
  assert.deepEqual(seenAuth, [undefined])
  assert.ok(elapsed >= 25, `expected a short recovery wait, got ${elapsed}ms`)
  assert.ok(elapsed < 1000, `must not hang when key never recovers, got ${elapsed}ms`)
  const usage = await backend.getUsage("all")
  assert.equal(usage.requests, 1)
  assert.equal(usage.successes, 0)
  assert.equal(usage.failures, 1)
})

test("keyed custom 401 is not retried or delayed, and a failed recovered retry still counts only once", async () => {
  const keyedAuth: Array<string | undefined> = []
  const keyedFetch = (async (_url: any, init: any) => {
    keyedAuth.push(init.headers.authorization)
    return new Response(JSON.stringify({ error: { message: "invalid key" } }), {
      status: 401,
      headers: { "content-type": "application/json" },
    })
  }) as typeof fetch
  const keyed = new PromptPolishBackend(
    { options: customBase, storage: memoryStorage() },
    { fetch: keyedFetch, env: {}, now: () => 1_800_000_000_000, keyRecoveryTimeoutMs: 5000, runtimeKeyStore: memoryKeyStore() },
  )
  keyed.setApiKey("already-sent-secret")
  const keyedStarted = Date.now()
  const keyedResult = await keyed.refine({
    text: "修一下登录",
    action: "polish",
    selection: { providerID: "p", modelID: "m" },
  })
  assert.equal(keyedResult.ok, false)
  assert.match(keyedResult.error, /HTTP 401/)
  assert.deepEqual(keyedAuth, ["Bearer already-sent-secret"])
  assert.ok(Date.now() - keyedStarted < 1000, "a keyed 401 must not wait for key recovery")
  const keyedUsage = await keyed.getUsage("all")
  assert.equal(keyedUsage.requests, 1)
  assert.equal(keyedUsage.failures, 1)

  const retryAuth: Array<string | undefined> = []
  let retried: PromptPolishBackend
  const retryFetch = (async (_url: any, init: any) => {
    retryAuth.push(init.headers.authorization)
    if (retryAuth.length === 1) {
      setTimeout(() => retried.setApiKey("recovered-secret"), 5)
      return new Response(JSON.stringify({ error: { message: "missing key" } }), {
        status: 401,
        headers: { "content-type": "application/json" },
      })
    }
    return new Response(JSON.stringify({ error: { message: "upstream exploded" } }), {
      status: 500,
      headers: { "content-type": "application/json" },
    })
  }) as typeof fetch
  retried = new PromptPolishBackend(
    { options: customBase, storage: memoryStorage() },
    { fetch: retryFetch, env: {}, now: () => 1_800_000_000_000, keyRecoveryTimeoutMs: 500, runtimeKeyStore: memoryKeyStore() },
  )
  const retryResult = await retried.refine({
    text: "修一下登录",
    action: "polish",
    selection: { providerID: "p", modelID: "m" },
  })
  assert.equal(retryResult.ok, false)
  assert.match(retryResult.error, /HTTP 500/)
  assert.deepEqual(retryAuth, [undefined, "Bearer recovered-secret"])
  const retryUsage = await retried.getUsage("all")
  assert.equal(retryUsage.requests, 1)
  assert.equal(retryUsage.successes, 0)
  assert.equal(retryUsage.failures, 1)
})

test("keyless custom non-401 errors fail immediately without waiting or retrying", async () => {
  let calls = 0
  const fakeFetch = (async () => {
    calls += 1
    return new Response(JSON.stringify({ error: { message: "overloaded" } }), {
      status: 503,
      headers: { "content-type": "application/json" },
    })
  }) as typeof fetch
  const backend = new PromptPolishBackend(
    { options: customBase, storage: memoryStorage() },
    { fetch: fakeFetch, env: {}, now: () => 1_800_000_000_000, keyRecoveryTimeoutMs: 5000, runtimeKeyStore: memoryKeyStore() },
  )
  const started = Date.now()
  const result = await backend.refine({
    text: "修一下登录",
    action: "polish",
    selection: { providerID: "p", modelID: "m" },
  })
  assert.equal(result.ok, false)
  assert.match(result.error, /HTTP 503/)
  assert.equal(calls, 1)
  assert.ok(Date.now() - started < 1000)
  assert.equal((await backend.getUsage("all")).requests, 1)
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

test("runtime API key set in one workspace backend authenticates custom refinements in another", async () => {
  const seenAuth: Array<string | undefined> = []
  const fakeFetch = (async (_url: any, init: any) => {
    seenAuth.push(init.headers.authorization)
    return customSuccess("请帮我排查登录问题。")
  }) as typeof fetch
  const workspaceA = new PromptPolishBackend(
    { options: customBase, storage: memoryStorage() },
    { fetch: fakeFetch, env: {} },
  )
  const workspaceB = new PromptPolishBackend(
    { options: customBase, storage: memoryStorage() },
    { fetch: fakeFetch, env: {} },
  )
  try {
    workspaceA.setApiKey("")
    assert.deepEqual(workspaceA.setApiKey("shared-workspace-secret"), { apiKeySet: true })
    assert.equal(workspaceB.hasApiKey(), true)
    assert.equal((await workspaceB.getSettings()).apiKeySet, true)
    const result = await workspaceB.refine({
      text: "修一下登录",
      action: "polish",
      selection: { providerID: "p", modelID: "m" },
    })
    assert.equal(result.ok, true)
    assert.deepEqual(seenAuth, ["Bearer shared-workspace-secret"])
    assert.deepEqual(workspaceA.setApiKey(""), { apiKeySet: false })
    assert.equal(workspaceB.hasApiKey(), false)
  } finally {
    workspaceA.setApiKey("")
  }
})

test("deprecated host generate.text alias still serves default mode when experimental.generate is absent", async () => {
  const calls: any[] = []
  const legacy = {
    async text(this: unknown, input: any) {
      calls.push({ receiver: this, input })
      return { text: "请详细说明登录流程的每一步：用户输入凭据、服务端校验身份、颁发会话令牌，并说明失败时的提示与重试方式。" }
    },
  }
  const backend = new PromptPolishBackend({ storage: memoryStorage(), generate: legacy })
  const result = await backend.refine({
    text: "登录流程",
    action: "expand",
    selection: { providerID: "anthropic", modelID: "claude-sonnet", variant: "high" },
  })
  assert.equal(result.ok, true)
  assert.equal(result.text, "请详细说明登录流程的每一步：用户输入凭据、服务端校验身份、颁发会话令牌，并说明失败时的提示与重试方式。")
  assert.equal(result.mode, "current")
  assert.equal(calls.length, 1)
  assert.equal(calls[0].receiver, legacy)
  assert.equal(calls[0].input.prompt, buildNativePrompt("expand", "登录流程"))
})

test("experimental.generate stays preferred over the legacy alias and malformed newer owners fall through", async () => {
  const invoked: string[] = []
  const current = {
    async text() {
      invoked.push("current")
      return { text: "新路径结果" }
    },
  }
  const legacy = {
    async text() {
      invoked.push("legacy")
      return { text: "旧路径结果" }
    },
  }
  const both = new PromptPolishBackend({
    storage: memoryStorage(),
    experimental: { generate: current },
    generate: legacy,
  })
  const preferred = await both.refine({
    text: "草稿",
    action: "polish",
    selection: { providerID: "p", modelID: "m" },
  })
  assert.equal(preferred.ok, true)
  assert.equal(preferred.text, "新路径结果")
  assert.deepEqual(invoked, ["current"])

  const partial = new PromptPolishBackend({
    storage: memoryStorage(),
    experimental: { generate: {} },
    generate: legacy,
  })
  const fallback = await partial.refine({
    text: "草稿",
    action: "polish",
    selection: { providerID: "p", modelID: "m" },
  })
  assert.equal(fallback.ok, true)
  assert.equal(fallback.text, "旧路径结果")
  assert.deepEqual(invoked, ["current", "legacy"])
})
