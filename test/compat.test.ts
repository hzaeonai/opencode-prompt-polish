import assert from "node:assert/strict"
import test from "node:test"

import plugin from "../src/index.ts"
import {
  createSafeStorage,
  defineRpcCompat,
  detectServerCapabilities,
  registerHostRpc,
} from "../src/compat.ts"
import { PromptPolishRpc } from "../src/rpc.ts"
import { DEFAULT_SETTINGS } from "../src/settings.ts"
import { resolveWindowContract } from "../gui/compat.ts"

function memoryStorage() {
  const data = new Map<string, unknown>()
  return {
    data,
    async get(key: string) {
      return data.get(key)
    },
    async set(key: string, value: unknown) {
      data.set(key, value)
    },
    async remove(key: string) {
      data.delete(key)
    },
  }
}

test("RPC definition resolves through the current namespace export and degrades without one", () => {
  assert.equal(PromptPolishRpc?.id, "opencode-prompt-polish")
  assert.equal(typeof PromptPolishRpc?.methods.refine, "object")
  const definition = { id: "x", methods: {}, events: {} }
  assert.equal(defineRpcCompat(undefined, definition), undefined)
  assert.equal(defineRpcCompat({ Rpc: {} }, definition), undefined)
  assert.equal(defineRpcCompat({ Rpc: { define: 1 } }, definition), undefined)
  assert.equal(
    defineRpcCompat(
      {
        Rpc: {
          define() {
            throw new Error("rejected")
          },
        },
      },
      definition,
    ),
    undefined,
  )
})

test("server capability probe reads both generation aliases and storage completeness", () => {
  const storage = { get: async () => undefined, set: async () => undefined, remove: async () => undefined }
  assert.deepEqual(
    detectServerCapabilities({
      storage,
      rpc: { register() {} },
      experimental: { generate: { text() {} } },
    }),
    { storage: true, rpcRegister: true, experimentalGenerate: true, legacyGenerate: false },
  )
  assert.deepEqual(
    detectServerCapabilities({ generate: { text() {} } }),
    { storage: false, rpcRegister: false, experimentalGenerate: false, legacyGenerate: true },
  )
  assert.deepEqual(detectServerCapabilities(undefined), {
    storage: false,
    rpcRegister: false,
    experimentalGenerate: false,
    legacyGenerate: false,
  })

  // OpenCode domains can be callable proxies with methods attached to the function object.
  const proxyHost = Object.assign(() => undefined, {
    storage: Object.assign(() => undefined, storage),
    rpc: Object.assign(() => undefined, { register() {} }),
    experimental: Object.assign(() => undefined, { generate: { text() {} } }),
  })
  assert.deepEqual(detectServerCapabilities(proxyHost), {
    storage: true,
    rpcRegister: true,
    experimentalGenerate: true,
    legacyGenerate: false,
  })
})

test("safe storage preserves complete host errors and otherwise stays process-local", async () => {
  const broken = {
    async get() {
      throw new Error("disk offline")
    },
    async set() {
      throw new Error("read only")
    },
    async remove() {
      throw new Error("read only")
    },
  }
  const preserved = createSafeStorage(broken)
  await assert.rejects(() => preserved.get("settings:v1"), /disk offline/)
  await assert.rejects(() => preserved.set("settings:v1", {}), /read only/)
  await assert.rejects(() => preserved.remove("settings:v1"), /read only/)

  for (const raw of [undefined, {}, { get: async () => 1 }]) {
    const fallback = createSafeStorage(raw)
    assert.equal(await fallback.get("settings:v1"), undefined)
    await fallback.set("settings:v1", { action: "expand" })
    assert.deepEqual(await fallback.get("settings:v1"), { action: "expand" })
    await fallback.remove("settings:v1")
    assert.equal(await fallback.get("settings:v1"), undefined)
  }
})

test("RPC helper reports missing surfaces and normalizes function or object disposables", async () => {
  const errors: unknown[] = []
  const handlers = { getSettings: () => undefined }
  const onError = (error: unknown) => errors.push(error)
  assert.equal(await registerHostRpc({}, undefined, handlers, onError), undefined)
  assert.equal(await registerHostRpc({}, { id: "x" }, handlers, onError), undefined)
  assert.equal(
    await registerHostRpc({ register: async () => Promise.reject(new Error("rpc removed")) }, { id: "x" }, handlers, onError),
    undefined,
  )
  assert.match(String(errors[0]), /RPC contract is unavailable/)
  assert.match(String(errors[1]), /rpc\.register is unavailable/)
  assert.match(String(errors[2]), /rpc removed/)

  let disposed = 0
  const fnRegistration = await registerHostRpc({ register: async () => () => void (disposed += 1) }, { id: "x" }, handlers)
  await fnRegistration?.dispose()
  const objectRegistration = await registerHostRpc(
    { register: async () => ({ dispose: async () => void (disposed += 1) }) },
    { id: "x" },
    handlers,
  )
  await objectRegistration?.dispose()
  const oddRegistration = await registerHostRpc({ register: async () => undefined }, { id: "x" }, handlers)
  await oddRegistration?.dispose()
  assert.equal(disposed, 2)
})

test("server setup without storage or RPC still resolves, logs degradation, and never throws", async () => {
  const logged: string[] = []
  const originalError = console.error
  console.error = (...parts: unknown[]) => {
    logged.push(parts.map(String).join(" "))
  }
  let dispose: (() => void | Promise<void>) | undefined
  try {
    dispose = (await plugin.setup({ options: {} } as any)) as (() => void | Promise<void>) | undefined
  } finally {
    console.error = originalError
  }
  assert.equal(typeof dispose, "function")
  assert.ok(logged.some((line) => line.includes("in-memory settings")))
  assert.ok(logged.some((line) => line.includes("rpc registration failed")))
  assert.ok(logged.some((line) => line.includes("rpc.register is unavailable")))
  await dispose?.()
})

test("server setup without host storage serves in-memory settings through RPC", async () => {
  const handlers: Record<string, (input: any, context?: any) => unknown> = {}
  let disposed = false
  const ctx = {
    options: {},
    rpc: {
      register: async (definition: unknown, registered: Record<string, (input: any, context?: any) => unknown>) => {
        assert.equal(definition, PromptPolishRpc)
        Object.assign(handlers, registered)
        return {
          dispose: async () => {
            disposed = true
          },
        }
      },
    },
  }
  const logged: string[] = []
  const originalError = console.error
  console.error = (...parts: unknown[]) => {
    logged.push(parts.map(String).join(" "))
  }
  let dispose: (() => void | Promise<void>) | undefined
  try {
    dispose = (await plugin.setup(ctx as any)) as (() => void | Promise<void>) | undefined
  } finally {
    console.error = originalError
  }
  try {
    assert.ok(logged.some((line) => line.includes("in-memory settings")))
    const initial = (await handlers.getSettings({})) as { ok: boolean; saved: boolean; settings: { action: string } }
    assert.equal(initial.ok, true)
    assert.equal(initial.saved, false)
    assert.equal(initial.settings.action, DEFAULT_SETTINGS.action)
    const next = { ...DEFAULT_SETTINGS, action: "expand" as const }
    const updated = (await handlers.updateSettings({ settings: next })) as { ok: boolean; saved: boolean }
    assert.equal(updated.ok, true)
    assert.equal(updated.saved, true)
    const reread = (await handlers.getSettings({})) as { saved: boolean; settings: { action: string } }
    assert.equal(reread.saved, true)
    assert.equal(reread.settings.action, "expand")
    assert.equal(typeof handlers.refine, "function")
  } finally {
    await dispose?.()
  }
  assert.equal(disposed, true)
})

test("server setup keeps storage error semantics and accepts function-shaped RPC disposals", async () => {
  const broken = {
    async get() {
      throw new Error("disk offline")
    },
    async set() {
      throw new Error("read only")
    },
    async remove() {
      throw new Error("read only")
    },
  }
  let disposed = false
  const handlers: Record<string, (input: any, context?: any) => unknown> = {}
  const cleanup = await plugin.setup({
    options: {},
    storage: broken,
    rpc: {
      register: async (_definition: unknown, registered: Record<string, (input: any, context?: any) => unknown>) => {
        Object.assign(handlers, registered)
        return () => {
          disposed = true
        }
      },
    },
  } as any)
  const result = (await handlers.getSettings({})) as { ok: boolean; error: string }
  assert.equal(result.ok, false)
  assert.match(result.error, /读取设置失败：disk offline/)
  const saved = (await handlers.setApiKey({ apiKey: "" })) as { apiKeySet: boolean }
  assert.deepEqual(saved, { apiKeySet: false })
  await cleanup?.()
  assert.equal(disposed, true)
})

test("GUI window contract guard disables UI on changed services instead of throwing", () => {
  const spec = {
    primitives: ["GetService", "AddSlot", "Disposing.Connect"],
    services: { Composer: ["Text", "TextChanged.Connect"], Toast: ["Info"] },
  }
  const services: Record<string, any> = {
    Composer: { Text: () => "", TextChanged: { Connect: () => () => {} } },
    Toast: { Info: () => {} },
  }
  const ok = resolveWindowContract(
    {
      GetService: (name: string) => services[name],
      AddSlot() {},
      Disposing: { Connect() {} },
    },
    spec,
  )
  assert.equal(ok.ok, true)
  const denied = resolveWindowContract(
    {
      GetService: (name: string) => {
        if (name === "Composer") throw new Error("no capability")
        return services[name]
      },
      AddSlot() {},
    },
    spec,
  )
  assert.equal(denied.ok, false)
  if (!denied.ok) {
    assert.ok(denied.missing.includes("Disposing.Connect"))
    assert.ok(denied.missing.includes("GetService(Composer)"))
    assert.ok(!denied.missing.includes("Toast.Info"))
  }
})
