import assert from "node:assert/strict"
import test from "node:test"
import {
  FADE_MIN_OPACITY,
  UNDO_WINDOW_MS,
  applying,
  expireUndo,
  idle,
  isLocked,
  onComposerText,
  remainingSeconds,
  requesting,
  undoOpacity,
  undoing,
} from "../gui/state.ts"

test("the five-second undo window starts only when the rewritten text lands", () => {
  const requested = requesting("polish", 7)
  assert.equal(isLocked(requested), true)
  const pending = applying("polish", 7, "rough draft", "Clear draft")
  assert.equal(onComposerText(pending, "stale", 1000), pending)

  const undo = onComposerText(pending, "Clear draft", 2000)
  assert.equal(undo.kind, "undo")
  if (undo.kind !== "undo") return
  assert.equal(undo.before, "rough draft")
  assert.equal(undo.after, "Clear draft")
  assert.equal(undo.startedAt, 2000)
  assert.equal(undo.deadline, 2000 + UNDO_WINDOW_MS)
  assert.equal(undo.attempt, 7)
  assert.equal(isLocked(undo), false)
})

test("the undo icon fades linearly and expires on wall-clock time, not tick count", () => {
  const undo = onComposerText(applying("expand", 1, "old", "new"), "new", 1000)
  assert.equal(undo.kind, "undo")
  if (undo.kind !== "undo") return
  assert.equal(undoOpacity(undo, 1000), 1)
  assert.equal(undoOpacity(undo, 3500), 0.7)
  assert.ok(Math.abs(undoOpacity(undo, 6000) - FADE_MIN_OPACITY) < 1e-9)
  assert.equal(remainingSeconds(undo, 1000), 5)
  assert.equal(remainingSeconds(undo, 1001), 5)
  assert.equal(remainingSeconds(undo, 2000), 4)
  assert.equal(remainingSeconds(undo, 5999), 1)
  assert.equal(expireUndo(undo, 5999), undo)
  assert.deepEqual(expireUndo(undo, 6000), idle())
})

test("editing during the window keeps undo available and pressing it restores the pre-polish snapshot", () => {
  const undo = onComposerText(applying("polish", 1, "old", "new"), "new", 1000)
  assert.equal(undo.kind, "undo")
  if (undo.kind !== "undo") return
  // Manual edits during the five seconds do not steal the undo button from the user.
  assert.equal(onComposerText(undo, "new, edited by hand", 1500), undo)
  // Clicking undo restores the snapshot captured before polish, including discarding those edits.
  const pendingUndo = undoing(undo)
  assert.equal(pendingUndo?.kind, "undoing")
  if (!pendingUndo) return
  assert.deepEqual(onComposerText(pendingUndo, "old", 1600), idle())
})

test("clicking undo acknowledges only the original text and then returns to idle", () => {
  const undo = onComposerText(applying("polish", 3, "before", "after"), "after", 1000)
  const pendingUndo = undoing(undo)
  assert.equal(pendingUndo?.kind, "undoing")
  if (!pendingUndo) return
  assert.equal(isLocked(pendingUndo), true)
  assert.equal(onComposerText(pendingUndo, "something else", 1100), pendingUndo)
  assert.deepEqual(onComposerText(pendingUndo, "before", 1200), idle())
  assert.equal(undoing(idle()), undefined)
})

test("requesting is locked and a new undo window resets rather than inherits an earlier one", () => {
  const pending = requesting("polish", 1)
  assert.equal(onComposerText(pending, "anything", 100), pending)
  const first = onComposerText(applying("polish", 2, "a", "b"), "b", 1000)
  assert.equal(first.kind, "undo")
  const second = onComposerText(applying("polish", 3, "b", "c"), "c", 8000)
  assert.equal(second.kind, "undo")
  if (second.kind !== "undo") return
  assert.equal(second.deadline, 13000)
  assert.equal(undoOpacity(second, 8000), 1)
})
