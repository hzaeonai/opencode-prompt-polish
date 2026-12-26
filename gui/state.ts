/** Pure composer-button state transitions; no host APIs, so the timing rules are testable. */

export type Action = "polish" | "expand"

export const UNDO_WINDOW_MS = 5000
export const FADE_MIN_OPACITY = 0.4

export type Phase =
  | { kind: "idle" }
  | { kind: "requesting"; action: Action; attempt: number }
  | { kind: "applying"; action: Action; attempt: number; before: string; after: string }
  | {
      kind: "undo"
      action: Action
      attempt: number
      before: string
      after: string
      startedAt: number
      deadline: number
    }
  | { kind: "undoing"; action: Action; attempt: number; before: string; after: string }

export function idle(): Phase {
  return { kind: "idle" }
}

export function requesting(action: Action, attempt: number): Phase {
  return { kind: "requesting", action, attempt }
}

export function applying(
  action: Action,
  attempt: number,
  before: string,
  after: string,
): Phase {
  return { kind: "applying", action, attempt, before, after }
}

export function undoing(phase: Phase): Phase | undefined {
  if (phase.kind !== "undo" && phase.kind !== "applying") return undefined
  return {
    kind: "undoing",
    action: phase.action,
    attempt: phase.attempt,
    before: phase.before,
    after: phase.after,
  }
}

/**
 * Reconcile a composer text change with the current phase.
 * - Our own replacement acknowledges `applying` and starts the five-second window.
 * - Undo acknowledges when the original text lands.
 * - Manual edits during the undo window keep it alive; clicking undo restores the saved snapshot.
 */
export function onComposerText(phase: Phase, text: string, now: number): Phase {
  if (phase.kind === "applying") {
    if (text !== phase.after) return phase
    return {
      kind: "undo",
      action: phase.action,
      attempt: phase.attempt,
      before: phase.before,
      after: phase.after,
      startedAt: now,
      deadline: now + UNDO_WINDOW_MS,
    }
  }
  if (phase.kind === "undoing") {
    return text === phase.before ? idle() : phase
  }
  if (phase.kind === "undo") {
    // The undo button keeps its five-second window even while the user edits the result.
    // Clicking it restores the snapshot taken before this polish, matching the DSH plugin.
    return phase
  }
  return phase
}

/** The five-second window depends only on wall-clock time, never on focus or pointer events. */
export function expireUndo(phase: Phase, now: number): Phase {
  if (phase.kind === "undo" && now >= phase.deadline) return idle()
  return phase
}

/** Remaining undo milliseconds, clamped to the nine-to-five window. */
export function undoRemaining(phase: Phase, now: number): number {
  if (phase.kind !== "undo") return 0
  return Math.max(0, Math.min(UNDO_WINDOW_MS, phase.deadline - now))
}

/** Linear fade from 1 to FADE_MIN_OPACITY across the undo window. */
export function undoOpacity(phase: Phase, now: number): number {
  if (phase.kind !== "undo") return 1
  const ratio = undoRemaining(phase, now) / UNDO_WINDOW_MS
  return FADE_MIN_OPACITY + (1 - FADE_MIN_OPACITY) * ratio
}

export function remainingSeconds(phase: Phase, now: number): number {
  return Math.max(0, Math.ceil(undoRemaining(phase, now) / 1000))
}

export function isLocked(phase: Phase): boolean {
  return phase.kind === "requesting" || phase.kind === "applying" || phase.kind === "undoing"
}

export function isUndo(phase: Phase): boolean {
  return phase.kind === "undo"
}
