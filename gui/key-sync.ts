/**
 * Pure hot-reload credential sync policy for the Desktop GUI.
 * No host APIs here: reconnect/on-demand triggers and their guards are unit-testable.
 */
export type RefineMode = "current" | "custom"

/** A GUI cached secret may only be replayed while the key still comes from the system keychain. */
export function canResyncKey(keychainKeySet: boolean, cachedApiKey: string, live: boolean): boolean {
  return keychainKeySet && cachedApiKey.length > 0 && live
}

/** After getSettings/getConfig reports no server key, restore it once from the GUI's keychain cache. */
export function shouldSyncAfterRead(serverApiKeySet: boolean, keychainKeySet: boolean, cachedApiKey: string): boolean {
  return serverApiKeySet === false && keychainKeySet && cachedApiKey.length > 0
}

/** Custom-mode refine gets one on-demand sync before the RPC when the server still lacks the cached key. */
export function shouldSyncBeforeCustomRefine(mode: RefineMode, apiKeySet: boolean, cachedApiKey: string): boolean {
  return mode === "custom" && !apiKeySet && cachedApiKey.length > 0
}

/** Re-reading the same keychain value in one live GUI lifetime must not blind-resend it to the server. */
export function shouldUploadKeychainSecret(keychainKeySet: boolean, cachedApiKey: string, key: string): boolean {
  return !(keychainKeySet && key.length > 0 && key === cachedApiKey)
}
