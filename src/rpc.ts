/** Typed, validated RPC contract shared by the server half and desktop client. */

import { Rpc } from "@opencode/plugin/rpc"

export const PROMPT_POLISH_RPC_ID = "opencode-prompt-polish"

const emptyInput = {
  type: "object",
  properties: {},
  additionalProperties: false,
} as const

const actionSchema = {
  type: "string",
  enum: ["polish", "expand"],
} as const

const modeSchema = {
  type: "string",
  enum: ["current", "custom"],
} as const

const customSchema = {
  type: "object",
  properties: {
    url: { type: "string" },
    model: { type: "string" },
    reasoningEffort: { type: "string" },
    apiKeyEnv: { type: "string" },
  },
  required: ["url", "model", "reasoningEffort", "apiKeyEnv"],
  additionalProperties: false,
} as const

const settingsSchema = {
  type: "object",
  properties: {
    action: actionSchema,
    mode: modeSchema,
    custom: customSchema,
  },
  required: ["action", "mode", "custom"],
  additionalProperties: false,
} as const

const settingsOutputSchema = {
  type: "object",
  properties: {
    ok: { type: "boolean" },
    settings: settingsSchema,
    saved: { type: "boolean" },
    error: { type: "string" },
  },
  required: ["ok", "settings", "saved", "error"],
  additionalProperties: false,
} as const

const selectionSchema = {
  type: "object",
  properties: {
    providerID: { type: "string" },
    modelID: { type: "string" },
    variant: { type: "string" },
  },
  required: ["providerID", "modelID"],
  additionalProperties: false,
} as const

export const PromptPolishRpc = Rpc.define({
  id: PROMPT_POLISH_RPC_ID,
  methods: {
    getSettings: {
      input: emptyInput,
      output: settingsOutputSchema,
    },
    updateSettings: {
      input: {
        type: "object",
        properties: { settings: settingsSchema },
        required: ["settings"],
        additionalProperties: false,
      },
      output: settingsOutputSchema,
    },
    resetSettings: {
      input: emptyInput,
      output: settingsOutputSchema,
    },
    refine: {
      input: {
        type: "object",
        properties: {
          text: { type: "string" },
          action: actionSchema,
          selection: selectionSchema,
        },
        required: ["text", "action", "selection"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          text: { type: "string" },
          action: actionSchema,
          mode: modeSchema,
          providerID: { type: "string" },
          modelID: { type: "string" },
          variant: { type: "string" },
          error: { type: "string" },
        },
        required: ["ok", "text", "action", "mode", "providerID", "modelID", "variant", "error"],
        additionalProperties: false,
      },
    },
  },
  events: {},
})
