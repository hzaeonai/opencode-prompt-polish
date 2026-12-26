import assert from "node:assert/strict"
import http from "node:http"
import test from "node:test"
import { customEndpointCandidates, extractChatCompletion, requestCustomText } from "../src/custom.ts"
import type { CustomSettings } from "../src/settings.ts"

async function server(
  handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const instance = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on("data", (chunk: Buffer) => chunks.push(chunk))
    req.on("end", () => handler(req, Buffer.concat(chunks).toString("utf8"), res))
  })
  await new Promise<void>((resolve) => instance.listen(0, "127.0.0.1", resolve))
  const address = instance.address()
  if (!address || typeof address === "string") throw new Error("server did not bind")
  return {
    url: `http://127.0.0.1:${address.port}`,
    async close() {
      instance.closeAllConnections()
      await new Promise<void>((resolve, reject) => instance.close((error) => (error ? reject(error) : resolve())))
    },
  }
}

const baseCustom = (url: string, overrides: Partial<CustomSettings> = {}): CustomSettings => ({
  url,
  model: "writer-model",
  reasoningEffort: "high",
  ...overrides,
})

test("endpoint candidates preserve explicit endpoints and only try conventional paths otherwise", () => {
  assert.deepEqual(customEndpointCandidates("https://example.com/v1"), ["https://example.com/v1/chat/completions"])
  assert.deepEqual(customEndpointCandidates("https://example.com/v1/chat/completions/"), [
    "https://example.com/v1/chat/completions/",
  ])
  assert.deepEqual(customEndpointCandidates("https://example.com"), [
    "https://example.com/v1/chat/completions",
    "https://example.com/chat/completions",
  ])
  assert.deepEqual(customEndpointCandidates("https://example.com/gateway/v1?tenant=a"), [
    "https://example.com/gateway/v1/chat/completions?tenant=a",
  ])
  assert.throws(() => customEndpointCandidates("file:///tmp/model"), /http/)
})

test("sends one chat completion with separate system/user roles, optional effort, explicit bearer auth and provider usage", async () => {
  const seen: Array<{ path: string; auth?: string; body: any }> = []
  const mock = await server((req, raw, res) => {
    const body = JSON.parse(raw)
    seen.push({ path: req.url ?? "", auth: req.headers.authorization, body })
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "请修复登录问题。" }, finish_reason: "stop" }], usage: { prompt_tokens: 21, completion_tokens: 6 } }))
  })
  try {
    const result = await requestCustomText(baseCustom(`${mock.url}/v1`), "polish", "修一下登录", {
      apiKey: "secret-token",
      timeoutMs: 2000,
    })
    assert.equal(result.text, "请修复登录问题。")
    assert.deepEqual(result.usage, { inputTokens: 21, outputTokens: 6, estimated: false })
    assert.equal(seen.length, 1)
    assert.equal(seen[0].path, "/v1/chat/completions")
    assert.equal(seen[0].auth, "Bearer secret-token")
    assert.equal(seen[0].body.model, "writer-model")
    assert.equal(seen[0].body.stream, false)
    assert.equal(seen[0].body.reasoning_effort, "high")
    assert.equal("max_tokens" in seen[0].body, false)
    assert.equal(seen[0].body.messages.length, 2)
    assert.equal(seen[0].body.messages[0].role, "system")
    assert.equal(seen[0].body.messages[1].role, "user")
    assert.match(seen[0].body.messages[1].content, /修一下登录/)
  } finally {
    await mock.close()
  }
})

test("omits empty/default effort and falls back from 404 to the conventional versioned path", async () => {
  const paths: string[] = []
  const mock = await server((req, raw, res) => {
    paths.push(req.url ?? "")
    if (req.url === "/v1/chat/completions") {
      res.writeHead(404, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: { message: "not here" } }))
      return
    }
    const body = JSON.parse(raw)
    assert.equal("reasoning_effort" in body, false)
    assert.equal("authorization" in req.headers, false)
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ choices: [{ message: { content: [{ type: "text", text: "请" }, { type: "text", text: "修复登录问题。" }] }, finish_reason: "stop" }] }))
  })
  try {
    const result = await requestCustomText(baseCustom(mock.url, { reasoningEffort: "off" }), "expand", "修复登录", {
      timeoutMs: 2000,
    })
    assert.equal(result.text, "请修复登录问题。")
    assert.equal(result.usage.estimated, true)
    assert.deepEqual(paths, ["/v1/chat/completions", "/chat/completions"])
  } finally {
    await mock.close()
  }
})

test("rejects a length-truncated answer and does not fall back after a model already answered", async () => {
  const mock = await server((_req, _raw, res) => {
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ choices: [{ message: { content: "半截结果" }, finish_reason: "length" }] }))
  })
  try {
    await assert.rejects(
      requestCustomText(baseCustom(mock.url, { reasoningEffort: "off" }), "polish", "草稿", { timeoutMs: 2000 }),
      (error: unknown) => error instanceof Error && (error as Error & { code?: string }).code === "TRUNCATED",
    )
  } finally {
    await mock.close()
  }
})

test("surfaces sanitized HTTP failures and timeouts", async () => {
  const mock = await server((req, _raw, res) => {
    if (req.url?.includes("/slow/")) return
    res.writeHead(429, { "content-type": "application/json" })
    res.end(JSON.stringify({ error: { message: `rate limited\n${"x".repeat(600)}` } }))
  })
  try {
    await assert.rejects(
      requestCustomText(baseCustom(`${mock.url}/gateway/v1`, { reasoningEffort: "off" }), "polish", "草稿", {
        timeoutMs: 1000,
      }),
      (error: unknown) =>
        error instanceof Error && /HTTP 429/.test(error.message) && !error.message.includes("\n") && error.message.length < 320,
    )
    await assert.rejects(
      requestCustomText(baseCustom(`${mock.url}/slow/v1`, { reasoningEffort: "off" }), "polish", "草稿", {
        timeoutMs: 60,
      }),
      (error: unknown) => error instanceof Error && (error as Error & { code?: string }).code === "TIMEOUT",
    )
  } finally {
    await mock.close()
  }
})

test("redacts configured keys and common auth echoes from upstream errors", async () => {
  const apiKey = "fake-provider-key-123"
  const mock = await server((_req, _raw, res) => {
    res.writeHead(401, { "content-type": "application/json" })
    res.end(
      JSON.stringify({
        error: { message: `rejected ${apiKey}; Authorization: Bearer ${apiKey}; api_key=echoed-secret` },
      }),
    )
  })
  try {
    await assert.rejects(
      requestCustomText(baseCustom(`${mock.url}/gateway/v1`, { reasoningEffort: "off" }), "polish", "草稿", {
        apiKey,
      }),
      (error: unknown) => {
        if (!(error instanceof Error)) return false
        assert.match(error.message, /HTTP 401/)
        assert.match(error.message, /\[REDACTED\]/)
        assert.ok(!error.message.includes(apiKey))
        assert.ok(!error.message.includes("echoed-secret"))
        return true
      },
    )
  } finally {
    await mock.close()
  }
})

test("keys are forbidden over non-loopback HTTP and redirects are not followed", async () => {
  let requests = 0
  const mock = await server((_req, _raw, res) => {
    requests += 1
    res.writeHead(302, { location: "https://elsewhere.example/v1/chat/completions" })
    res.end()
  })
  try {
    const insecure = baseCustom("http://models.example/v1")
    await assert.rejects(
      requestCustomText(insecure, "polish", "草稿", { apiKey: "secret", timeoutMs: 1000 }),
      (error: unknown) => error instanceof Error && (error as Error & { code?: string }).code === "INSECURE_ENDPOINT",
    )
    assert.equal(requests, 0)
    // Loopback HTTP is allowed, but a redirect carrying Bearer credentials must fail instead of following.
    await assert.rejects(
      requestCustomText(baseCustom(`${mock.url}/v1`), "polish", "草稿", { apiKey: "secret", timeoutMs: 1000 }),
      /无法连接自定义模型/,
    )
    assert.equal(requests, 1)
    await assert.rejects(
      requestCustomText(baseCustom("https://models.example/v1"), "polish", "草稿", { apiKey: "bad\nkey", timeoutMs: 1000 }),
      /换行或空字节/,
    )
  } finally {
    await mock.close()
  }
})

test("extracts only final assistant content, never reasoning fields", () => {
  assert.equal(
    extractChatCompletion({ choices: [{ message: { content: "答案", reasoning_content: "内部推理" }, finish_reason: "stop" }] }),
    "答案",
  )
  assert.throws(() => extractChatCompletion({ choices: [{ message: { content: "   " }, finish_reason: "stop" }] }), /空内容/)
  assert.throws(
    () => extractChatCompletion({ choices: [{ message: { content: "x" }, finish_reason: "content_filter" }] }),
    /内容策略/,
  )
  assert.throws(() => extractChatCompletion(null), /合法 JSON/)
})
