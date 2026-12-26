/** OpenCode server half. Owns settings and all model traffic; the desktop half only renders and edits. */

import { Plugin } from "@opencode/plugin"
import { PromptPolishRpc } from "./rpc.ts"
import { PromptPolishBackend } from "./service.ts"
import type { BackendContext, RefineInput } from "./service.ts"

export default Plugin.define({
  id: "opencode-prompt-polish",
  async setup(ctx) {
    const backend = new PromptPolishBackend(ctx as unknown as BackendContext)
    const registration = await ctx.rpc.register(PromptPolishRpc, {
      getSettings: async () => backend.getSettings(),
      updateSettings: async (input) => backend.updateSettings((input as { settings: unknown }).settings),
      resetSettings: async () => backend.resetSettings(),
      setApiKey: async (input) => backend.setApiKey((input as { apiKey: unknown }).apiKey),
      getUsage: async (input) => backend.getUsage((input as { range: unknown }).range),
      refine: async (input, context) => backend.refine(input as RefineInput, context.signal),
    })
    return () => registration.dispose()
  },
})
