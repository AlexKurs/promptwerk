import { z } from "zod";

export const idSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
export const textSchema = z.string().max(50000);
export const originSchema = z.enum(["synthetic", "pilot", "main"]);
export const contextSchema = z
  .object({
    goals: textSchema,
    stack: textSchema,
    interfaces: textSchema,
    quality: textSchema,
    constraints: textSchema,
  })
  .strict();
export const requirementSchema = z
  .object({
    type: z.enum(["requirement", "story"]),
    original: textSchema
      .min(1)
      .refine(
        (v) => v.trim().length > 0,
        "Originalanforderung darf nicht leer sein.",
      ),
    actor: textSchema,
    action: textSchema,
    benefit: textSchema,
    inputs: textSchema,
    outputs: textSchema,
    constraints: textSchema,
    acceptance: textSchema,
    questions: textSchema,
    examples: textSchema,
    visibleCode: textSchema,
    contextVersionId: idSchema.optional(),
  })
  .strict();
export const instructionSchema = z
  .object({
    name: z.string().min(1).max(200),
    category: z.enum(["role", "format", "constraint", "quality"]),
    text: textSchema.min(1),
  })
  .strict();
export const sourceSchema = z
  .object({
    context: contextSchema,
    requirement: requirementSchema,
    instructions: z.array(instructionSchema).max(50),
  })
  .strict();
export const refsSchema = z
  .object({
    context: idSchema,
    requirement: idSchema,
    instructions: z.array(idSchema).max(50),
  })
  .strict();
export const inventoryItemSchema = z
  .object({ key: z.string(), label: z.string(), text: textSchema })
  .strict();
export const pairSchema = z
  .object({
    source: sourceSchema,
    refs: refsSchema,
    system: textSchema,
    a: textSchema,
    b: textSchema,
    inventory: z.array(inventoryItemSchema),
    aHash: z.string().length(64),
    bHash: z.string().length(64),
    renderer: z.literal("sections-v1"),
    humanReview: z.literal("pending"),
  })
  .strict();
export const taskTypeSchema = z.enum([
  "code",
  "tests",
  "explain",
  "refactor",
  "documentation",
  "general",
]);
export const taskTypeLabels: Record<z.infer<typeof taskTypeSchema>, string> = {
  code: "Code generieren",
  tests: "Unit-Tests erstellen",
  explain: "Code erklären",
  refactor: "Refactoring",
  documentation: "Dokumentation",
  general: "Allgemeine Entwicklungsaufgabe",
};
export const studioMetadataSchema = z
  .object({
    taskType: taskTypeSchema,
    outputFormat: z.string().max(5000),
    draft: textSchema,
    manuallyEdited: z.boolean(),
  })
  .strict();
export const promptSchema = z
  .object({
    source: sourceSchema,
    refs: refsSchema,
    resolved: textSchema,
    textHash: z.string().length(64),
    renderer: z.enum(["sections-v1", "studio-v1"]),
    tags: z.array(z.string().max(80)).max(20),
    studio: studioMetadataSchema.optional(),
  })
  .strict();
export const payloadSchemas = {
  project: z
    .object({
      name: z.string().trim().min(1).max(160),
      description: textSchema,
    })
    .strict(),
  context: contextSchema,
  requirement: requirementSchema,
  instruction: instructionSchema,
  prompt: promptSchema,
  pair: pairSchema,
};
export const kindSchema = z.enum([
  "project",
  "context",
  "requirement",
  "instruction",
  "prompt",
  "pair",
]);
export type Kind = z.infer<typeof kindSchema>;
export const versionSchema = z
  .object({
    id: idSchema,
    kind: kindSchema,
    entityId: idSchema,
    projectId: idSchema,
    version: z.number().int().positive(),
    createdAt: z.iso.datetime(),
    payload: z.unknown(),
    hash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict()
  .superRefine((record, ctx) => {
    const result = payloadSchemas[record.kind].safeParse(record.payload);
    if (!result.success)
      ctx.addIssue({
        code: "custom",
        message: `Invalid ${record.kind} payload`,
      });
  });
export type Version = z.infer<typeof versionSchema>;
export type Source = z.infer<typeof sourceSchema>;
export type Pair = z.infer<typeof pairSchema>;
export const backupSchema = z
  .object({
    schemaVersion: z.literal(1),
    versions: z.array(versionSchema).max(20000),
  })
  .strict();
export const emptyContext = {
  goals: "",
  stack: "",
  interfaces: "",
  quality: "",
  constraints: "",
};
export const emptyRequirement = {
  type: "requirement" as const,
  original: "",
  actor: "",
  action: "",
  benefit: "",
  inputs: "",
  outputs: "",
  constraints: "",
  acceptance: "",
  questions: "",
  examples: "",
  visibleCode: "",
};

export const taskSchema = z
  .object({
    id: idSchema,
    version: z.number().int().positive(),
    group: z.enum(["code", "test"]),
    origin: originSchema,
    status: z.literal("candidate"),
    title: z.string(),
    provenance: z.literal("self-developed"),
    license: z.enum(["unreleased-owner-review-required", "MIT"]),
    selectionReason: z.string(),
    difficulty: z.string(),
    specification: z.string(),
    signature: z.string(),
    allowedImports: z.array(z.string()),
    reference: z.string(),
    referenceTests: z.string(),
    mutants: z.array(
      z
        .object({
          id: idSchema,
          code: z.string(),
          witness: z.string(),
          reason: z.string(),
        })
        .strict(),
    ),
    humanApproval: z.literal("pending"),
  })
  .strict();
export type Task = z.infer<typeof taskSchema>;
export const usageSchema = z
  .object({
    input: z.number().int().nonnegative(),
    output: z.number().int().nonnegative(),
    source: z.literal("provider"),
  })
  .strict();
export const evaluationSchema = z
  .object({
    taskId: idSchema,
    group: z.enum(["code", "test"]),
    status: z.enum(["ok", "failure", "infrastructure_failure", "blocked"]),
    codeSuccess: z.boolean().nullable(),
    suiteValid: z.boolean().nullable(),
    passed: z.number().int().nonnegative().nullable(),
    total: z.number().int().nonnegative().nullable(),
    lineCoverage: z.number().min(0).max(1).nullable(),
    branchCoverage: z.number().min(0).max(1).nullable(),
    killed: z.number().int().nonnegative().nullable(),
    mutants: z.number().int().nonnegative().nullable(),
    mutationScore: z.number().min(0).max(1).nullable(),
    missingReason: z.string().nullable(),
    details: z.array(z.object({ id: z.string(), status: z.string() }).strict()),
    inputHash: z.string(),
    image: z.string(),
    createdAt: z.iso.datetime(),
  })
  .strict()
  .superRefine((e, c) => {
    if (e.passed !== null && e.total !== null && e.passed > e.total)
      c.addIssue({ code: "custom", message: "passed > total" });
    if (e.killed !== null && e.mutants !== null && e.killed > e.mutants)
      c.addIssue({ code: "custom", message: "killed > mutants" });
    if (
      e.suiteValid !== true &&
      (e.mutationScore !== null || e.lineCoverage !== null)
    )
      c.addIssue({
        code: "custom",
        message: "Invalid suite must have NA metrics",
      });
    if (
      e.mutationScore !== null &&
      (e.mutants === null ||
        e.mutants === 0 ||
        e.killed === null ||
        Math.abs(e.mutationScore - e.killed / e.mutants) > 1e-10)
    )
      c.addIssue({ code: "custom", message: "Invalid mutation denominator" });
  });
export type Evaluation = z.infer<typeof evaluationSchema>;
