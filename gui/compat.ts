/**
 * Runtime contract probe for the experimental Desktop GUI host.
 *
 * The manifest pins the contract this build targets; this probe additionally
 * verifies that every service and method the window code touches actually
 * exists. A host that renamed or removed one of them disables this plugin's
 * desktop surface instead of throwing during window setup.
 */

export interface WindowContractSpec {
  /** Dot paths on the window context that must be functions (for example "Disposing.Connect"). */
  primitives: string[]
  /** Services requested through ctx.GetService(name) and the dot paths that must be functions. */
  services: Record<string, string[]>
}

export type WindowContractResult =
  | { ok: true; services: Record<string, any> }
  | { ok: false; missing: string[] }

// Host services may be callable proxies (typeof "function") with methods on them.
const isRecord = (value: unknown): value is Record<string, any> =>
  (typeof value === "object" || typeof value === "function") && value !== null

function getPath(root: unknown, path: string): unknown {
  let current: any = root
  for (const part of path.split(".")) {
    if (current === null || current === undefined) return undefined
    current = current[part]
  }
  return current
}

function hasFunctionPath(root: unknown, path: string): boolean {
  return typeof getPath(root, path) === "function"
}

export function resolveWindowContract(ctx: unknown, spec: WindowContractSpec): WindowContractResult {
  if (!isRecord(ctx)) return { ok: false, missing: ["window context"] }
  const missing: string[] = []
  for (const path of spec.primitives) {
    if (!hasFunctionPath(ctx, path)) missing.push(path)
  }

  const services: Record<string, any> = {}
  if (typeof ctx.GetService === "function") {
    for (const [name, methods] of Object.entries(spec.services)) {
      let service: unknown
      try {
        service = ctx.GetService(name)
      } catch {
        service = undefined
      }
      services[name] = service
      if (!service) {
        missing.push(`GetService(${name})`)
        continue
      }
      for (const method of methods) {
        if (!hasFunctionPath(service, method)) missing.push(`${name}.${method}`)
      }
    }
  }
  return missing.length > 0 ? { ok: false, missing } : { ok: true, services }
}
