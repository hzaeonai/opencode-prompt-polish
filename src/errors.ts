/** Error types and display-safe message helpers shared by the plugin. */

export class PromptPolishError extends Error {
  readonly code: string
  /** Upstream HTTP status when the failure came from a non-2xx custom-model response. */
  readonly status?: number

  constructor(message: string, code = "FAILED", status?: number) {
    super(message)
    this.name = "PromptPolishError"
    this.code = code
    if (status !== undefined) this.status = status
  }
}

/** Collapse text to one short line for toasts and tooltips. */
export function clipLine(value: string, max = 300): string {
  const line = value.replace(/\s+/g, " ").trim()
  if (line.length <= max) return line
  return `${line.slice(0, Math.max(0, max - 1))}…`
}

function nestedMessage(value: unknown, depth: number): string {
  if (depth > 3 || value == null) return ""
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (!trimmed) return ""
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return nestedMessage(JSON.parse(trimmed), depth + 1)
      } catch {
        // Not JSON: use the string itself.
      }
    }
    return trimmed
  }
  if (value instanceof Error) return value.message
  if (typeof value !== "object") return ""
  const raw = value as Record<string, unknown>
  for (const key of ["message", "error", "detail", "reason"]) {
    const nested = nestedMessage(raw[key], depth + 1)
    if (nested) return nested
  }
  return ""
}

/** Turn an exception into one user-facing line without stacks, headers, or large payloads. */
export function describeError(error: unknown): string {
  if (error instanceof PromptPolishError) return clipLine(error.message)
  const message = nestedMessage(error, 0)
  return message ? clipLine(message) : "操作失败，请稍后重试。"
}

/** Remove configured credentials and common auth echoes before an error is shown or logged. */
export function redactSensitiveText(value: string, secrets: readonly string[] = []): string {
  let text = value
  for (const secret of secrets) {
    const key = secret.trim()
    if (key) text = text.split(key).join("[REDACTED]")
  }
  return text
    .replace(/(Bearer\s+)[^\s"',;]+/gi, "$1[REDACTED]")
    .replace(
      /("?(?:api[_-]?key|authorization|access[_-]?token|refresh[_-]?token|secret|password)"?\s*[:=]\s*"?)[^\s"',;}]+/gi,
      "$1[REDACTED]",
    )
    .replace(/\b(?:sk|rk|pk)-[A-Za-z0-9._-]{8,}\b/g, "[REDACTED]")
}
