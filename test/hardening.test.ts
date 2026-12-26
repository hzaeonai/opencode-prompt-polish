import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import {
  canResyncKey,
  shouldSyncAfterRead,
  shouldSyncBeforeCustomRefine,
  shouldUploadKeychainSecret,
} from "../gui/key-sync.ts"
import { utf8ByteLength } from "../gui/utf8.ts"

const guiSource = readFileSync(new URL("../gui/init.ts", import.meta.url), "utf8")
const utf8Source = readFileSync(new URL("../gui/utf8.ts", import.meta.url), "utf8")

test("GUI UTF-8 counter matches Buffer.byteLength across single/multi-byte and surrogate boundaries", () => {
  assert.equal(utf8ByteLength(""), 0)
  assert.equal(utf8ByteLength("abc"), 3)
  assert.equal(utf8ByteLength("é"), 2)
  assert.equal(utf8ByteLength("密"), 3)
  assert.equal(utf8ByteLength("😀"), 4)
  assert.equal(utf8ByteLength("aé密😀"), 10)
  for (const sample of ["", "a", "é", "密", "😀", "aé密😀", "\u0000\u007f\u0080\u07ff\u0800\uffff"]) {
    assert.equal(utf8ByteLength(sample), Buffer.byteLength(sample, "utf8"), JSON.stringify(sample))
  }
  // Unpaired surrogates are encoded as U+FFFD (3 bytes), matching Buffer/TextEncoder.
  for (const sample of ["\ud800", "\udc00", "a\ud800b", "\ud800\ud800", "\udc00\ud800"]) {
    assert.equal(utf8ByteLength(sample), Buffer.byteLength(sample, "utf8"), JSON.stringify(sample))
  }

  // Secret limit boundary: 2560 UTF-8 bytes, not UTF-16 code units.
  assert.equal(utf8ByteLength("a".repeat(2560)), 2560)
  assert.equal(utf8ByteLength("密".repeat(853)), 2559)
  assert.equal(utf8ByteLength("密".repeat(854)), 2562)
  assert.equal(utf8ByteLength("😀".repeat(640)), 2560)
  assert.equal(utf8ByteLength("😀".repeat(641)), 2564)
  assert.equal(utf8ByteLength("a".repeat(2559) + "é"), 2561)
  // The GUI sandbox has no Node Buffer: enforce the pure-JS implementation and its call site.
  assert.doesNotMatch(utf8Source, /\bBuffer\s*\./)
  assert.match(guiSource, /utf8ByteLength\(typedKey\)\s*>\s*API_KEY_MAX_LENGTH/)
  assert.doesNotMatch(guiSource, /typedKey\.length\s*>\s*API_KEY_MAX_LENGTH/)
})

test("custom-mode refine recovery policy is reconnect/on-demand only and guards cached credentials", () => {
  assert.equal(canResyncKey(true, "cached-secret", true), true)
  assert.equal(canResyncKey(false, "cached-secret", true), false)
  assert.equal(canResyncKey(true, "", true), false)
  assert.equal(canResyncKey(true, "cached-secret", false), false)

  // getSettings/getConfig returned apiKeySet === false while this GUI still has a keychain cache.
  assert.equal(shouldSyncAfterRead(false, true, "cached-secret"), true)
  assert.equal(shouldSyncAfterRead(true, true, "cached-secret"), false)
  assert.equal(shouldSyncAfterRead(false, false, "cached-secret"), false)
  assert.equal(shouldSyncAfterRead(false, true, ""), false)

  // Only custom mode, only when the server lacks a key, only when a cached secret exists.
  assert.equal(shouldSyncBeforeCustomRefine("custom", false, "cached-secret"), true)
  assert.equal(shouldSyncBeforeCustomRefine("custom", true, "cached-secret"), false)
  assert.equal(shouldSyncBeforeCustomRefine("custom", false, ""), false)
  assert.equal(shouldSyncBeforeCustomRefine("current", false, "cached-secret"), false)

  // Re-reading the same keychain value in one GUI lifetime must not blind-resend it.
  assert.equal(shouldUploadKeychainSecret(false, "", "first-secret"), true)
  assert.equal(shouldUploadKeychainSecret(true, "cached-secret", "cached-secret"), false)
  assert.equal(shouldUploadKeychainSecret(true, "cached-secret", "rotated-secret"), true)
  assert.equal(shouldUploadKeychainSecret(false, "cached-secret", "cached-secret"), true)
  assert.equal(shouldUploadKeychainSecret(true, "cached-secret", ""), true)
})

test("Desktop GUI has no key heartbeat timer and wires reconnect, on-demand sync and disposal cleanup", () => {
  // No every-second setInterval polling of the secret, and no heartbeat handle left behind.
  assert.doesNotMatch(guiSource, /\bsetInterval\s*\(/)
  assert.match(guiSource, /\bvoid resyncKey\(\)/)
  assert.match(guiSource, /\bconst resyncKey = \(\): Promise<void> =>/)
  assert.match(guiSource, /resyncInFlight/)
  // Both getSettings paths (loadSettings and runAction) trigger on-demand recovery.
  assert.ok((guiSource.match(/shouldSyncAfterRead\(/g) ?? []).length >= 2)
  assert.match(guiSource, /shouldSyncBeforeCustomRefine\(latest\.mode, apiKeySet, cachedApiKey\)/)
  assert.match(guiSource, /if \(!syncedForAction && shouldSyncBeforeCustomRefine/)
  assert.match(guiSource, /shouldUploadKeychainSecret\(keychainKeySet, cachedApiKey, key\)/)
  // The refine RPC is only sent after the optional on-demand sync awaits complete.
  const refineAt = guiSource.indexOf('rpc<RefineResponse>(')
  assert.ok(refineAt > 0)
  assert.ok(guiSource.lastIndexOf("await resyncKey()", refineAt) > guiSource.indexOf("async function runAction"))
  // Uninstall/reload cancels the observer chain that would otherwise keep calling Composer.InsertText("").
  assert.match(guiSource, /ctx\.Disposing\.Connect\(\(\)\s*=>\s*\{[\s\S]{0,400}?stopWatch\(\)/)
  assert.match(guiSource, /function stopWatch\(\): void \{[\s\S]{0,220}?clearTimeout\(watchTimer\)[\s\S]{0,220}?watchToken \+= 1/)
})
