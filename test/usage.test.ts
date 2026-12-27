import assert from "node:assert/strict"
import test from "node:test"
import { buildNativePrompt } from "../src/prompt.ts"
import { PromptPolishBackend } from "../src/service.ts"
import type { StorageLike } from "../src/service.ts"
import { API_KEY_ENV_NAME } from "../src/settings.ts"
import {
  USAGE_STORAGE_KEY,
  emptyUsageStore,
  estimateModelUsage,
  estimateTokens,
  localDateKey,
  normalizeUsageStore,
  recordUsage,
  summarizeUsage,
} from "../src/usage.ts"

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

const day = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime()

test("usage ranges aggregate local calendar days and lifetime totals independently", () => {
  let store = emptyUsageStore()
  store = recordUsage(store, { at: day(2026, 11, 1), ok: true, usage: { inputTokens: 100, outputTokens: 20, estimated: false } })
  store = recordUsage(store, { at: day(2026, 11, 20), ok: true, usage: { inputTokens: 50, outputTokens: 10, estimated: true } })
  store = recordUsage(store, { at: day(2026, 11, 26, 1), ok: true, usage: { inputTokens: 10, outputTokens: 5, estimated: false } })
  store = recordUsage(store, { at: day(2026, 11, 26, 23), ok: false })

  const now = day(2026, 11, 26, 23, 30)
  assert.deepEqual(summarizeUsage(store, "today", now), {
    range: "today",
    requests: 2,
    successes: 1,
    failures: 1,
    inputTokens: 10,
    outputTokens: 5,
    estimatedRequests: 0,
    totalTokens: 15,
    estimated: false,
  })
  const week = summarizeUsage(store, "last7", now)
  assert.equal(week.requests, 3)
  assert.equal(week.totalTokens, 75)
  assert.equal(week.estimated, true)
  const month = summarizeUsage(store, "last30", now)
  assert.equal(month.requests, 4)
  assert.equal(month.totalTokens, 195)
  const all = summarizeUsage(store, "all", now)
  assert.equal(all.requests, 4)
  assert.equal(all.successes, 3)
  assert.equal(all.failures, 1)
  assert.equal(all.totalTokens, 195)
  assert.equal(all.inputTokens, 160)
  assert.equal(all.outputTokens, 35)
  assert.equal(summarizeUsage(store, "today", day(2026, 11, 27)).requests, 0)
})

test("clock rollback future-dated buckets are excluded from today, last7 and last30", () => {
  let store = emptyUsageStore()
  // Yesterday (included in last7/last30), today, tomorrow and a far-future bucket from a clock rollback.
  store = recordUsage(store, { at: day(2026, 11, 25), ok: true, usage: { inputTokens: 10, outputTokens: 5, estimated: false } })
  store = recordUsage(store, { at: day(2026, 11, 26, 12), ok: true, usage: { inputTokens: 20, outputTokens: 4, estimated: false } })
  store = recordUsage(store, { at: day(2026, 11, 27), ok: true, usage: { inputTokens: 100, outputTokens: 50, estimated: false } })
  store = recordUsage(store, { at: day(2026, 12, 20), ok: true, usage: { inputTokens: 200, outputTokens: 100, estimated: false } })
  const now = day(2026, 11, 26, 23)

  const today = summarizeUsage(store, "today", now)
  assert.equal(today.requests, 1)
  assert.equal(today.totalTokens, 24)
  const week = summarizeUsage(store, "last7", now)
  assert.equal(week.requests, 2)
  assert.equal(week.totalTokens, 39)
  const month = summarizeUsage(store, "last30", now)
  assert.equal(month.requests, 2)
  assert.equal(month.totalTokens, 39)
  // Lifetime totals remain the explicit all-time view.
  const all = summarizeUsage(store, "all", now)
  assert.equal(all.requests, 4)
  assert.equal(all.totalTokens, 489)
})

test("usage normalization is lenient and counts stay bounded to safe integers", () => {
  assert.deepEqual(normalizeUsageStore({ version: 99, totals: { requests: 2.9, failures: -4 }, days: { bad: {}, "2026-11-26": { successes: 3 } } }).totals.requests, 2)
  assert.equal(normalizeUsageStore({ days: { "2026-11-26": { successes: 3 } } }).days["2026-11-26"]?.successes, 3)
  assert.equal(Object.hasOwn(normalizeUsageStore({ days: { bad: {} } }).days, "bad"), false)
  assert.equal(localDateKey(day(2026, 1, 2)), "2026-01-02")
})

test("token estimation is deterministic and provider usage is never invented", () => {
  assert.equal(estimateTokens(""), 0)
  assert.equal(estimateTokens("abcd"), 1)
  assert.equal(estimateTokens("登录失败"), 4)
  assert.deepEqual(estimateModelUsage("abcd", "登录失败"), { inputTokens: 1, outputTokens: 4, estimated: true })
})

test("backend records native success, failure and provider usage; stats persist without drafts or keys", async () => {
  let now = day(2026, 11, 26, 10)
  let fail = false
  const input = "修一下登录，保留 2 个用例"
  const output = "请修复登录问题，保留 2 个用例。"
  const storage = memoryStorage()
  const backend = new PromptPolishBackend(
    {
      storage,
      experimental: {
        generate: {
          async text() {
            if (fail) throw new Error("upstream down")
            return { text: output }
          },
        },
      },
    },
    { now: () => now },
  )
  assert.equal((await backend.refine({ text: input, action: "polish", selection: { providerID: "p", modelID: "m" } })).ok, true)
  const expectedInput = estimateTokens(buildNativePrompt("polish", input))
  const expectedOutput = estimateTokens(output)
  const first = await backend.getUsage("today")
  assert.equal(first.requests, 1)
  assert.equal(first.successes, 1)
  assert.equal(first.failures, 0)
  assert.equal(first.inputTokens, expectedInput)
  assert.equal(first.outputTokens, expectedOutput)
  assert.equal(first.totalTokens, expectedInput + expectedOutput)
  assert.equal(first.estimated, true)
  assert.equal(first.range, "today")

  fail = true
  assert.equal((await backend.refine({ text: input, action: "polish", selection: { providerID: "p", modelID: "m" } })).ok, false)
  const failed = await backend.getUsage("all")
  assert.equal(failed.requests, 2)
  assert.equal(failed.successes, 1)
  assert.equal(failed.failures, 1)
  assert.equal(failed.totalTokens, first.totalTokens)
  const stored = JSON.stringify(storage)
  assert.equal(stored.includes("修一下登录"), false)
  assert.equal(stored.includes("登录问题"), false)

  // A fresh backend reads the persisted daily aggregates; a later day keeps history but not "today".
  const reread = new PromptPolishBackend({ storage }, { now: () => day(2026, 11, 27) })
  assert.equal((await reread.getUsage("today")).requests, 0)
  assert.equal((await reread.getUsage("last7")).requests, 2)
  assert.equal((await reread.getUsage("all")).requests, 2)
})

test("custom provider usage is recorded as actual and runtime/env API keys are sent as bearer auth", async () => {
  const now = day(2026, 11, 26, 12)
  const storage = memoryStorage()
  const seen: string[] = []
  const fakeFetch = (async (_url: any, init: any) => {
    seen.push(init.headers.authorization)
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: "请修复登录问题。" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 321, completion_tokens: 45 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    )
  }) as typeof fetch
  const options = {
    action: "polish",
    mode: "custom",
    custom: { url: "https://gateway.example/v1", model: "writer", reasoningEffort: "" },
  }
  let backend = new PromptPolishBackend(
    { options, storage },
    { fetch: fakeFetch, env: {}, now: () => now, runtimeKeyStore: memoryKeyStore() },
  )
  backend.setApiKey("runtime-secret")
  assert.equal((await backend.refine({ text: "修一下登录", action: "polish", selection: { providerID: "p", modelID: "m" } })).ok, true)
  assert.deepEqual(seen, ["Bearer runtime-secret"])
  const actual = await backend.getUsage("today")
  assert.equal(actual.inputTokens, 321)
  assert.equal(actual.outputTokens, 45)
  assert.equal(actual.totalTokens, 366)
  assert.equal(actual.estimated, false)
  assert.equal(JSON.stringify(await backend.getSettings()).includes("runtime-secret"), false)

  backend = new PromptPolishBackend(
    { options, storage },
    { fetch: fakeFetch, env: { [API_KEY_ENV_NAME]: "env-secret" }, now: () => now },
  )
  assert.equal((await backend.getUsage("all")).requests, 1)
  assert.equal((await backend.refine({ text: "修一下登录", action: "polish", selection: { providerID: "p", modelID: "m" } })).ok, true)
  assert.equal(seen[1], "Bearer env-secret")
  assert.equal((await backend.getUsage("all")).requests, 2)
  assert.equal(JSON.stringify(await storage.get(USAGE_STORAGE_KEY)).includes("secret"), false)
})
