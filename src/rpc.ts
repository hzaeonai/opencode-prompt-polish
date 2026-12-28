/** Typed, validated RPC contract shared by the server half and desktop client. */

import * as RpcModule from "@opencode/plugin/rpc"
import { defineRpcCompat } from "./compat.ts"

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
    reasoningEffort: { type: "string", enum: ["off", "low", "medium", "high"] },
  },
  required: ["url", "model", "reasoningEffort"],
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
    apiKeySet: { type: "boolean" },
    error: { type: "string" },
  },
  required: ["ok", "settings", "saved", "apiKeySet", "error"],
  additionalProperties: false,
} as const

const apiKeyStateSchema = {
  type: "object",
  properties: { apiKeySet: { type: "boolean" } },
  required: ["apiKeySet"],
  additionalProperties: false,
} as const

const usageRangeSchema = {
  type: "string",
  enum: ["today", "last7", "last30", "all"],
} as const

const usageOutputSchema = {
  type: "object",
  properties: {
    range: usageRangeSchema,
    requests: { type: "integer", minimum: 0 },
    successes: { type: "integer", minimum: 0 },
    failures: { type: "integer", minimum: 0 },
    inputTokens: { type: "integer", minimum: 0 },
    outputTokens: { type: "integer", minimum: 0 },
    totalTokens: { type: "integer", minimum: 0 },
    estimatedRequests: { type: "integer", minimum: 0 },
    estimated: { type: "boolean" },
  },
  required: [
    "range",
    "requests",
    "successes",
    "failures",
    "inputTokens",
    "outputTokens",
    "totalTokens",
    "estimatedRequests",
    "estimated",
  ],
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

export const PromptPolishRpc = defineRpcCompat(RpcModule, {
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
    setApiKey: {
      input: {
        type: "object",
        properties: { apiKey: { type: "string", maxLength: 2560 } },
        required: ["apiKey"],
        additionalProperties: false,
      },
      output: apiKeyStateSchema,
    },
    getUsage: {
      input: {
        type: "object",
        properties: { range: usageRangeSchema },
        required: ["range"],
        additionalProperties: false,
      },
      output: usageOutputSchema,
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
