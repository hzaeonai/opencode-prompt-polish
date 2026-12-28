/**
 * Host capability detection and degradation helpers for the prompt-polish
 * server half.
 *
 * The server plugin has three host touchpoints: storage, RPC registration, and
 * (for the default "follow the composer model" mode) stateless text generation.
 * Each is probed on the live context so one changed surface cannot abort setup
 * or break the other modes.
 */

export interface ServerHostCapabilities {
  storage: boolean
  rpcRegister: boolean
  /** Preferred host path: ctx.experimental.generate.text. */
  experimentalGenerate: boolean
  /** Deprecated 2.x alias ctx.generate.text, still provided by hosts that predate the move. */
  legacyGenerate: boolean
}

export interface Disposable {
  dispose: () => Promise<void> | void
}

export interface SafeStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  remove(key: string): Promise<void>
}

type AnyRecord = Record<string, any>

// Host services may be callable proxies (typeof "function") with methods on them,
// so "has properties" must include functions as well as plain objects.
const isRecord = (value: unknown): value is AnyRecord =>
  (typeof value === "object" || typeof value === "function") && value !== null

const hasTextGenerate = (owner: unknown): boolean =>
  isRecord(owner) && typeof owner.text === "function"

export function detectServerCapabilities(ctx: unknown): ServerHostCapabilities {
  const root = isRecord(ctx) ? ctx : {}
  const storage = isRecord(root.storage) ? root.storage : {}
  const rpc = isRecord(root.rpc) ? root.rpc : {}
  const experimental = isRecord(root.experimental) ? root.experimental : {}
  return {
    storage: ["get", "set", "remove"].every((name) => typeof storage[name] === "function"),
    rpcRegister: typeof rpc.register === "function",
    experimentalGenerate: hasTextGenerate(experimental.generate),
    legacyGenerate: hasTextGenerate(root.generate),
  }
}

/**
 * Keep the host storage verbatim when complete so read/write failures still
 * produce the existing readable UI errors. Only a missing or half-installed
 * storage API falls back to process-local memory (session-scoped settings).
 */
export function createSafeStorage(raw: unknown): SafeStorage {
  const source = isRecord(raw) ? raw : {}
  const complete =
    typeof source.get === "function" &&
    typeof source.set === "function" &&
    typeof source.remove === "function"
  if (complete) {
    return {
      get: (key) => source.get(key),
      set: (key, value) => source.set(key, value),
      remove: (key) => source.remove(key),
    }
  }
  const fallback = new Map<string, unknown>()
  return {
    async get(key) {
      return fallback.get(key)
    },
    async set(key, value) {
      fallback.set(key, value)
    },
    async remove(key) {
      fallback.delete(key)
    },
  }
}

function normalizeRegistration(raw: unknown): Disposable {
  if (typeof raw === "function") return { dispose: raw as Disposable["dispose"] }
  if (isRecord(raw) && typeof raw.dispose === "function") return raw as Disposable
  return { dispose: () => undefined }
}

/**
 * Register the RPC handlers when both the definition and host domain exist.
 * A removed or renamed RPC surface yields undefined so setup can finish and
 * the caller decides how to surface the degradation.
 */
export async function registerHostRpc(
  rpcApi: unknown,
  definition: unknown,
  handlers: Record<string, (input: any, context?: any) => unknown>,
  onError?: (error: unknown) => void,
): Promise<Disposable | undefined> {
  if (definition === undefined || definition === null) {
    onError?.(new Error("host RPC contract is unavailable; skipped RPC registration"))
    return undefined
  }
  if (!isRecord(rpcApi) || typeof rpcApi.register !== "function") {
    onError?.(new Error("host rpc.register is unavailable; skipped RPC registration"))
    return undefined
  }
  try {
    return normalizeRegistration(await rpcApi.register(definition, handlers))
  } catch (error) {
    onError?.(error)
    return undefined
  }
}

/**
 * Build the portable RPC definition without assuming the package keeps a named
 * `Rpc` export forever. Accepts a namespace, a default export, or direct define.
 */
export function defineRpcCompat<D>(rpcRuntime: unknown, definition: D): D | undefined {
  const root = isRecord(rpcRuntime) ? rpcRuntime : {}
  const candidate =
    (isRecord(root.Rpc) ? root.Rpc : undefined) ??
    (isRecord(root.default) ? root.default : undefined) ??
    (typeof root.define === "function" ? root : undefined)
  const define = candidate?.define
  if (typeof define !== "function") return undefined
  try {
    return define.call(candidate, definition) as D
  } catch {
    return undefined
  }
}
