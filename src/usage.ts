/** Local daily aggregates of model usage for the settings page; never stores drafts or keys. */

export const USAGE_STORAGE_KEY = "usage:v1"
export const USAGE_RANGES = ["today", "last7", "last30", "all"] as const
export type UsageRange = (typeof USAGE_RANGES)[number]

export const USAGE_RANGE_LABELS: Record<UsageRange, string> = {
  today: "今日",
  last7: "近 7 天",
  last30: "近 30 天",
  all: "全部",
}

export interface ModelUsage {
  inputTokens: number
  outputTokens: number
  /** True when token counts are a local character-based estimate instead of provider usage. */
  estimated: boolean
}

export interface UsageBucket {
  requests: number
  successes: number
  failures: number
  inputTokens: number
  outputTokens: number
  estimatedRequests: number
}

export interface UsageStore {
  version: 1
  totals: UsageBucket
  days: Record<string, UsageBucket>
}

export interface UsageSummary extends UsageBucket {
  range: UsageRange
  totalTokens: number
  estimated: boolean
}

export interface UsageCall {
  at: number
  ok: boolean
  usage?: ModelUsage
}

const MAX_COUNT = Number.MAX_SAFE_INTEGER
const MAX_DAYS = 400

export function isUsageRange(value: unknown): value is UsageRange {
  return value === "today" || value === "last7" || value === "last30" || value === "all"
}

export function emptyUsageBucket(): UsageBucket {
  return { requests: 0, successes: 0, failures: 0, inputTokens: 0, outputTokens: 0, estimatedRequests: 0 }
}

export function emptyUsageStore(): UsageStore {
  return { version: 1, totals: emptyUsageBucket(), days: {} }
}

function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0
  return Math.min(MAX_COUNT, Math.floor(value))
}

function normalizeBucket(value: unknown): UsageBucket {
  const raw = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  return {
    requests: count(raw.requests),
    successes: count(raw.successes),
    failures: count(raw.failures),
    inputTokens: count(raw.inputTokens),
    outputTokens: count(raw.outputTokens),
    estimatedRequests: count(raw.estimatedRequests),
  }
}

export function normalizeUsageStore(value: unknown): UsageStore {
  if (!value || typeof value !== "object" || Array.isArray(value)) return emptyUsageStore()
  const raw = value as Record<string, unknown>
  const days: Record<string, UsageBucket> = {}
  if (raw.days && typeof raw.days === "object" && !Array.isArray(raw.days)) {
    for (const [key, bucket] of Object.entries(raw.days as Record<string, unknown>)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(key)) days[key] = normalizeBucket(bucket)
    }
  }
  return { version: 1, totals: normalizeBucket(raw.totals), days }
}

export function localDateKey(timestamp: number): string {
  const date = new Date(timestamp)
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

function addCount(a: number, b: number): number {
  return Math.min(MAX_COUNT, a + b)
}

function addToBucket(bucket: UsageBucket, call: UsageCall): UsageBucket {
  return {
    requests: addCount(bucket.requests, 1),
    successes: addCount(bucket.successes, call.ok ? 1 : 0),
    failures: addCount(bucket.failures, call.ok ? 0 : 1),
    inputTokens: addCount(bucket.inputTokens, call.usage ? count(call.usage.inputTokens) : 0),
    outputTokens: addCount(bucket.outputTokens, call.usage ? count(call.usage.outputTokens) : 0),
    estimatedRequests: addCount(bucket.estimatedRequests, call.usage?.estimated ? 1 : 0),
  }
}

/** Pure aggregate update: one call increments lifetime totals and the local-day bucket. */
export function recordUsage(store: UsageStore, call: UsageCall): UsageStore {
  const at = Number.isFinite(call.at) ? call.at : Date.now()
  const key = localDateKey(at)
  const days = { ...store.days, [key]: addToBucket(store.days[key] ?? emptyUsageBucket(), call) }
  const keys = Object.keys(days).sort()
  for (let index = 0; index < keys.length - MAX_DAYS; index += 1) delete days[keys[index]!]
  return { version: 1, totals: addToBucket(store.totals, call), days }
}

function rangeCutoffKey(range: Exclude<UsageRange, "all">, now: number): string {
  const today = new Date(now)
  const start = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() - (range === "today" ? 0 : range === "last7" ? 6 : 29),
  )
  return localDateKey(start.getTime())
}

export function summarizeUsage(store: UsageStore, range: UsageRange, now: number = Date.now()): UsageSummary {
  let bucket: UsageBucket
  if (range === "all") {
    bucket = store.totals
  } else {
    const cutoff = rangeCutoffKey(range, now)
    const todayKey = localDateKey(now)
    bucket = emptyUsageBucket()
    for (const [key, day] of Object.entries(store.days)) {
      // Clock rollback can leave future-dated buckets behind; bounded ranges end at today.
      if (key < cutoff || key > todayKey) continue
      bucket = {
        requests: addCount(bucket.requests, day.requests),
        successes: addCount(bucket.successes, day.successes),
        failures: addCount(bucket.failures, day.failures),
        inputTokens: addCount(bucket.inputTokens, day.inputTokens),
        outputTokens: addCount(bucket.outputTokens, day.outputTokens),
        estimatedRequests: addCount(bucket.estimatedRequests, day.estimatedRequests),
      }
    }
  }
  return {
    range,
    ...bucket,
    totalTokens: addCount(bucket.inputTokens, bucket.outputTokens),
    estimated: bucket.estimatedRequests > 0,
  }
}

/** Conservative local estimate when the provider does not return usage (CJK ~1 token, other ~4 chars). */
export function estimateTokens(text: string): number {
  if (!text) return 0
  let cjk = 0
  let other = 0
  for (const char of text) {
    const cp = char.codePointAt(0) ?? 0
    const wide =
      (cp >= 0x2e80 && cp <= 0x9fff) ||
      (cp >= 0xac00 && cp <= 0xd7af) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xff00 && cp <= 0xffef) ||
      (cp >= 0x20000 && cp <= 0x2fa1f)
    if (wide) cjk += 1
    else other += 1
  }
  return cjk + Math.ceil(other / 4)
}

export function estimateModelUsage(input: string, output: string): ModelUsage {
  return { inputTokens: estimateTokens(input), outputTokens: estimateTokens(output), estimated: true }
}

export function formatUsageCount(value: number): string {
  return Math.max(0, Math.floor(value)).toLocaleString("en-US")
}
