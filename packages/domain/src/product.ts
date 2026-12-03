import { z } from "zod";
import { idSchema, sourceSchema, textSchema, taskTypeSchema } from "./index";
export { taskTypeSchema, taskTypeLabels, studioMetadataSchema } from "./index";
export const studioInputSchema = z
  .object({
    projectId: idSchema.optional(),
    projectName: z.string().trim().min(1).max(160).optional(),
    source: sourceSchema,
    instructionIds: z.array(idSchema).max(50),
    customInstructions: z
      .array(
        z
          .object({
            name: z.string().min(1).max(200),
            category: z.enum(["role", "format", "constraint", "quality"]),
            text: textSchema.min(1),
          })
          .strict(),
      )
      .max(10),
    contextId: idSchema.optional(),
    requirementId: idSchema.optional(),
    entityId: idSchema.optional(),
    taskType: taskTypeSchema,
    outputFormat: z.string().max(5000),
    tags: z.array(z.string().max(80)).max(20),
    finalText: textSchema
      .min(1)
      .refine((v) => v.trim().length > 0, "Prompt darf nicht leer sein.")
      .optional(),
  })
  .strict();
export const tariffSchema = z
  .object({
    model: z.string().min(1).max(200),
    currency: z.enum(["USD", "EUR"]),
    inputPerMillion: z.number().min(0).max(1000000),
    outputPerMillion: z.number().min(0).max(1000000),
    cachedInputPerMillion: z.number().min(0).max(1000000).nullable(),
    source: z.string().trim().min(1).max(500),
    recordedAt: z.iso.datetime(),
    kind: z.literal("manual"),
  })
  .strict();
export const productSettingsSchema = z
  .object({
    provider: z.enum(["mock", "openai"]),
    model: z.string().trim().min(1).max(200),
    maxOutputTokens: z.number().int().min(16).max(32000),
    timeoutMs: z.number().int().min(1000).max(120000),
    perRunLimit: z.number().positive().max(10000),
    dailyWarning: z.number().positive().max(100000),
    currency: z.enum(["USD", "EUR"]),
    allowUnknownPrice: z.boolean(),
    tariff: tariffSchema.nullable(),
  })
  .strict();
export type ProductSettings = z.infer<typeof productSettingsSchema>;
export const defaultProductSettings: ProductSettings = {
  provider: "mock",
  model: "mock-deterministic-v1",
  maxOutputTokens: 1024,
  timeoutMs: 60000,
  perRunLimit: 1,
  dailyWarning: 5,
  currency: "USD",
  allowUnknownPrice: false,
  tariff: null,
};
export const productUsageSchema = z
  .object({
    input: z.number().int().nonnegative(),
    output: z.number().int().nonnegative(),
    cachedInput: z.number().int().nonnegative().nullable(),
    reasoningOutput: z.number().int().nonnegative().nullable(),
    cacheWriteInput: z.number().int().nonnegative().nullable(),
    source: z.literal("provider"),
  })
  .strict();
export const executionIntentSchema = z
  .object({
    id: idSchema,
    origin: z.literal("product"),
    runtimeId: idSchema,
    projectId: idSchema,
    promptVersionId: idSchema,
    provider: z.enum(["mock", "openai"]),
    requestedModel: z.string(),
    prompt: textSchema.min(1),
    promptHash: z.string().length(64),
    draftHash: z.string().length(64),
    manuallyEdited: z.boolean(),
    settings: productSettingsSchema,
    estimatedInputTokens: z.number().int().nonnegative(),
    reservedCost: z.number().nonnegative().nullable(),
    createdAt: z.iso.datetime(),
    paidApproved: z.boolean(),
    unknownPriceApproved: z.boolean(),
  })
  .strict();
export const executionOutcomeSchema = z
  .object({
    executionId: idSchema,
    status: z.enum([
      "success",
      "incomplete",
      "refused",
      "failed",
      "uncertain",
      "cancelled_uncertain",
    ]),
    completedAt: z.iso.datetime(),
    latencyMs: z.number().nonnegative().nullable(),
    reportedModel: z.string().nullable(),
    providerRequestId: z.string().max(300).nullable(),
    response: textSchema,
    responseHash: z.string().length(64),
    usage: productUsageSchema.nullable(),
    estimatedCost: z.number().nonnegative().nullable(),
    providerBilledCost: z.null(),
    error: z
      .object({ code: z.string(), message: z.string() })
      .strict()
      .nullable(),
    finishReason: z.string().nullable(),
    sensitiveContentRedacted: z.boolean(),
    costNote: z.string().nullable(),
  })
  .strict();
export type ExecutionIntent = z.infer<typeof executionIntentSchema>;
export type ExecutionOutcome = z.infer<typeof executionOutcomeSchema>;
export type ProductExecution = {
  intent: ExecutionIntent;
  outcome: ExecutionOutcome | null;
};
