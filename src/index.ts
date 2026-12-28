/** OpenCode server half. Owns settings and all model traffic; the desktop half only renders and edits. */

import { Plugin } from "@opencode/plugin"
import { createSafeStorage, detectServerCapabilities, registerHostRpc } from "./compat.ts"
import { describeError } from "./errors.ts"
import { PromptPolishRpc } from "./rpc.ts"
import { PromptPolishBackend } from "./service.ts"
import type { RefineInput } from "./service.ts"

export default Plugin.define({
  id: "opencode-prompt-polish",
  async setup(ctx) {
    // Probe host surfaces once during setup. Missing optional API never rejects setup:
    // storage falls back to process memory and absent RPC only disables the desktop controls.
    const capabilities = detectServerCapabilities(ctx)
    const host = ctx as unknown as Record<string, any>
    const storage = createSafeStorage(host.storage)
    if (!capabilities.storage) {
      console.error("[opencode-prompt-polish] host storage is unavailable or incomplete; using in-memory settings for this process")
    }

    const backend = new PromptPolishBackend({
      options: host.options,
      experimental: host.experimental,
      // Kept for hosts that only expose the deprecated 2.x generate alias.
      generate: host.generate,
      storage,
    })
    // Model routing inside the backend prefers experimental.generate.text and falls back
    // to the legacy generate.text alias; custom mode does not depend on either.
    const registration = await registerHostRpc(
      host.rpc,
      PromptPolishRpc,
      {
        getSettings: async () => backend.getSettings(),
        updateSettings: async (input) => backend.updateSettings((input as { settings: unknown }).settings),
        resetSettings: async () => backend.resetSettings(),
        setApiKey: async (input) => backend.setApiKey((input as { apiKey: unknown }).apiKey),
        getUsage: async (input) => backend.getUsage((input as { range: unknown }).range),
        refine: async (input, context) => backend.refine(input as RefineInput, context?.signal),
      },
      (error) =>
        console.error("[opencode-prompt-polish] rpc registration failed; desktop controls disabled:", describeError(error)),
    )
    if (!registration) return () => undefined

    return async () => {
      try {
        await registration.dispose()
      } catch (error) {
        console.error("[opencode-prompt-polish] rpc dispose failed:", describeError(error))
      }
    }
  },
})
