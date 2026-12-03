import { z } from "zod";
import {
  writeFileSync,
  mkdirSync,
  unlinkSync,
  openSync,
  closeSync,
} from "node:fs";
import { resolve } from "node:path";
import {
  idSchema,
  originSchema,
  taskSchema,
  pairSchema,
  emptyContext,
  emptyRequirement,
  type Task,
} from "@promptwerk/domain";
import {
  makePair,
  objectHash,
  sha256,
  estimate,
  canonical,
  renderStructured,
  inventory,
} from "@promptwerk/prompt-core";
import { Store, root, uid } from "@promptwerk/storage";
import {
  MockAdapter,
  TransportError,
  extract,
  type ModelAdapter,
  type GenerateRequest,
} from "@promptwerk/model-adapter";
import {
  ProviderError,
  type ProviderResult,
} from "@promptwerk/model-adapter/openai";
import { tariffSchema } from "@promptwerk/domain/product";
import { calculateCost } from "@promptwerk/product";
import { scientificReadiness } from "./gates";

export const configSchema = z
  .object({
    origin: originSchema,
    provider: z.enum(["mock", "openai"]),
    model: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/),
    parameters: z.record(z.string(), z.unknown()),
    repetitions: z.number().int().min(1).max(3),
    seed: z.number().int().min(1).max(4294967295),
    timeoutMs: z.number().int().min(100).max(120000),
    maxAttempts: z.number().int().positive().max(10000),
    maxCost: z.number().nonnegative(),
    reservePerAttempt: z.number().nonnegative(),
    tariff: z.union([
      tariffSchema,
      z
        .object({
          source: z.literal("synthetic mock, no billing"),
          currency: z.literal("EUR"),
          inputPerMillion: z.literal(0),
          outputPerMillion: z.literal(0),
        })
        .strict(),
    ]),
    minIntervalMs: z.number().int().min(0).max(60000).optional(),
    retryPolicy: z.literal("no-automatic-retries"),
    analysis: z.literal("descriptive-task-paired-v1"),
    approvals: z
      .object({
        tasks: z.literal(false),
        pairs: z.literal(false),
        pilot: z.literal(false),
        modelBudget: z.literal(false),
        freeze: z.literal(false),
        mainRun: z.literal(false),
      })
      .strict(),
  })
  .strict()
  .superRefine((c, ctx) => {
    if (c.provider === "mock") {
      if (
        c.model !== "mock-deterministic-v1" ||
        Object.keys(c.parameters).length ||
        c.tariff.inputPerMillion !== 0 ||
        c.tariff.outputPerMillion !== 0
      )
        ctx.addIssue({
          code: "custom",
          message: "Mock configuration must remain synthetic and unbilled",
        });
    } else {
      if (
        c.origin === "synthetic" ||
        !z
          .object({ max_output_tokens: z.number().int().min(16).max(32000) })
          .strict()
          .safeParse(c.parameters).success ||
        !("model" in c.tariff) ||
        c.tariff.model !== c.model ||
        (c.minIntervalMs ?? 0) < 1000
      )
        ctx.addIssue({
          code: "custom",
          message:
            "Exact OpenAI model, manual tariff, output limit and request spacing are required",
        });
    }
  });
export const planSchema = z
  .object({
    id: idSchema,
    createdAt: z.iso.datetime(),
    config: configSchema,
    algorithm: z.literal("xorshift32-fisher-yates-v1"),
    tasks: z.array(taskSchema).min(1),
    pairs: z.array(
      z
        .object({
          taskId: idSchema,
          pair: pairSchema,
          taskHash: z.string(),
          pairHash: z.string(),
        })
        .strict(),
    ),
    runs: z.array(
      z
        .object({
          id: idSchema,
          taskId: idSchema,
          condition: z.enum(["A", "B"]),
          repetition: z.number().int().positive(),
          promptHash: z.string(),
        })
        .strict(),
    ),
    environment: z
      .object({
        node: z.string(),
        platform: z.string(),
        commit: z.string(),
        lockfileHash: z.string(),
        sourceHash: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
      })
      .strict(),
    enrichment: z.literal(false),
    protocol: z.literal("controlled-ab-v1").optional(),
    revisionOf: idSchema.optional(),
    deviationReason: z.string().trim().min(5).max(2000).optional(),
  })
  .strict();
export type Plan = z.infer<typeof planSchema>;
export function deriveRuns(
  plan: Pick<Plan, "tasks" | "pairs" | "config" | "environment">,
): Plan["runs"] {
  const rng = random(plan.config.seed),
    basis = objectHash({
      config: plan.config,
      pairs: plan.pairs,
      environment: plan.environment,
    });
  const runs: Plan["runs"] = [];
  for (const task of shuffle(plan.tasks, rng))
    for (
      let repetition = 1;
      repetition <= plan.config.repetitions;
      repetition++
    )
      for (const condition of shuffle(["A", "B"] as const, rng)) {
        const pair = plan.pairs.find((p) => p.taskId === task.id)!.pair;
        runs.push({
          id: sha256(`${basis}:${task.id}:${repetition}:${condition}`).slice(
            0,
            32,
          ),
          taskId: task.id,
          condition,
          repetition,
          promptHash: condition === "A" ? pair.aHash : pair.bHash,
        });
      }
  return runs;
}
export function conservativeReserve(plan: Plan) {
  if (plan.config.provider === "mock") return 0;
  const tariff = plan.config.tariff;
  return Math.max(
    ...plan.pairs.flatMap(({ pair }) =>
      [pair.a, pair.b].map(
        (text) =>
          ((Buffer.byteLength(pair.system + "\n" + text, "utf8") + 256) *
            tariff.inputPerMillion +
            Number(plan.config.parameters.max_output_tokens) *
              tariff.outputPerMillion) /
          1e6,
      ),
    ),
  );
}
export const defaultConfig = (
  origin: "synthetic" | "pilot" | "main" = "synthetic",
) =>
  configSchema.parse({
    origin,
    provider: "mock",
    model: "mock-deterministic-v1",
    parameters: {},
    repetitions: 3,
    seed: 20261026,
    timeoutMs: 10000,
    maxAttempts: 200,
    maxCost: 0,
    reservePerAttempt: 0,
    tariff: {
      source: "synthetic mock, no billing",
      currency: "EUR",
      inputPerMillion: 0,
      outputPerMillion: 0,
    },
    retryPolicy: "no-automatic-retries",
    analysis: "descriptive-task-paired-v1",
    approvals: {
      tasks: false,
      pairs: false,
      pilot: false,
      modelBudget: false,
      freeze: false,
      mainRun: false,
    },
  });
export function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}
function shuffle<T>(list: T[], rng: () => number) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
export function taskSource(task: Task) {
  return {
    context: {
      ...emptyContext,
      stack: "TypeScript; Node.js 24; keine zusätzlichen Abhängigkeiten.",
    },
    requirement: {
      ...emptyRequirement,
      original: task.specification,
      outputs: task.signature,
      visibleCode: task.group === "test" ? task.reference : "",
    },
    instructions: [
      {
        name: "Ausgabe",
        category: "format" as const,
        text:
          task.group === "code"
            ? "Gib ausschließlich die TypeScript-Quelldatei mit exportierter Funktion solve zurück."
            : "Gib ausschließlich eine nichtleere TypeScript-Testsuite zurück. Verwende node:test, node:assert/strict und den Import { solve } aus ./target.ts.",
      },
    ],
  };
}
export function createPlan(
  tasks: Task[],
  configInput: unknown,
  environment: Plan["environment"],
): Plan {
  const config = configSchema.parse(configInput),
    rng = random(config.seed);
  tasks = tasks.map((t) => taskSchema.parse(t));
  if (
    new Set(tasks.map((t) => t.id)).size !== tasks.length ||
    tasks.some((t) => t.origin !== config.origin)
  )
    throw new Error("Duplicate task IDs or mixed data origins");
  if (
    config.origin === "main" &&
    (tasks.filter((t) => t.group === "code").length !== 10 ||
      tasks.filter((t) => t.group === "test").length !== 10 ||
      config.repetitions !== 3)
  )
    throw new Error(
      "Main design requires 10 code + 10 test tasks and three repetitions",
    );
  const pairs = tasks.map((task) => {
    const pair = makePair(
      taskSource(task),
      {
        context: `${task.id}-context`,
        requirement: `${task.id}-requirement`,
        instructions: [`${task.id}-format`],
      },
      "",
    );
    return {
      taskId: task.id,
      pair,
      taskHash: objectHash(task),
      pairHash: objectHash(pair),
    };
  });
  const basis = objectHash({ config, pairs, environment });
  const runs: Plan["runs"] = [];
  for (const task of shuffle(tasks, rng))
    for (let rep = 1; rep <= config.repetitions; rep++)
      for (const condition of shuffle(["A", "B"] as const, rng)) {
        const pair = pairs.find((p) => p.taskId === task.id)!.pair;
        runs.push({
          id: sha256(`${basis}:${task.id}:${rep}:${condition}`).slice(0, 32),
          taskId: task.id,
          condition,
          repetition: rep,
          promptHash: condition === "A" ? pair.aHash : pair.bHash,
        });
      }
  return planSchema.parse({
    id: uid(),
    createdAt: new Date().toISOString(),
    config,
    algorithm: "xorshift32-fisher-yates-v1",
    tasks,
    pairs,
    runs,
    environment,
    enrichment: false,
  });
}
export function validatePlan(input: unknown): Plan {
  const p = planSchema.parse(input);
  if (
    p.config.origin === "main" &&
    (p.tasks.filter((t) => t.group === "code").length !== 10 ||
      p.tasks.filter((t) => t.group === "test").length !== 10 ||
      p.config.repetitions !== 3)
  )
    throw new Error(
      "Main design requires 10 code + 10 test tasks and three repetitions",
    );
  if (p.protocol) {
    if (canonical(deriveRuns(p)) !== canonical(p.runs))
      throw new Error(
        "Randomization order does not match frozen seed/configuration",
      );
    for (const { taskId, pair } of p.pairs) {
      const task = p.tasks.find((t) => t.id === taskId)!;
      if (canonical(pair.source) !== canonical(taskSource(task)))
        throw new Error("Controlled visible source changed");
      const hidden = [
        task.referenceTests,
        ...task.mutants.flatMap((m) => [m.code, m.witness]),
        ...(task.group === "code" ? [task.reference] : []),
      ];
      if (
        hidden.some(
          (s) =>
            s.length > 20 &&
            (pair.a.includes(s) ||
              pair.b.includes(s) ||
              pair.system.includes(s)),
        )
      )
        throw new Error("Hidden evaluation content in model messages");
    }
    if (
      p.config.provider === "openai" &&
      p.config.reservePerAttempt + 1e-12 < conservativeReserve(p)
    )
      throw new Error("Budget reservation below conservative request estimate");
  }
  if (
    p.runs.length !== p.tasks.length * 2 * p.config.repetitions ||
    new Set(p.runs.map((r) => r.id)).size !== p.runs.length
  )
    throw new Error("Invalid plan cardinality");
  if (
    new Set(p.tasks.map((t) => t.id)).size !== p.tasks.length ||
    p.pairs.length !== p.tasks.length ||
    new Set(p.pairs.map((x) => x.taskId)).size !== p.tasks.length
  )
    throw new Error("Duplicate tasks or pairs");
  for (const t of p.tasks) {
    const pair = p.pairs.find((x) => x.taskId === t.id);
    if (
      !pair ||
      pair.taskHash !== objectHash(t) ||
      pair.pairHash !== objectHash(pair.pair) ||
      t.origin !== p.config.origin
    )
      throw new Error("Plan hash or origin mismatch");
  }
  for (const { pair } of p.pairs)
    if (
      pair.aHash !== sha256(pair.a) ||
      pair.bHash !== sha256(pair.b) ||
      pair.b !== renderStructured(pair.source) ||
      canonical(pair.inventory) !== canonical(inventory(pair.source))
    )
      throw new Error("Invalid pair snapshot");
  for (const t of p.tasks)
    for (let rep = 1; rep <= p.config.repetitions; rep++)
      for (const condition of ["A", "B"])
        if (
          p.runs.filter(
            (r) =>
              r.taskId === t.id &&
              r.repetition === rep &&
              r.condition === condition,
          ).length !== 1
        )
          throw new Error("Incomplete paired repetition block");
  for (const r of p.runs) {
    const pair = p.pairs.find((x) => x.taskId === r.taskId);
    if (
      !pair ||
      r.repetition > p.config.repetitions ||
      r.promptHash !== (r.condition === "A" ? pair.pair.aHash : pair.pair.bHash)
    )
      throw new Error("Prompt hash mismatch");
  }
  return p;
}
export function savePlan(store: Store, plan: Plan) {
  validatePlan(plan);
  if (store.events(plan.id).length) throw new Error("Plan already exists");
  store.event(plan.id, "plan", { plan, hash: objectHash(plan) });
}
export function loadPlan(store: Store, id: string): Plan {
  const event = store.events(id).find((e) => e.type === "plan");
  if (!event || event.payload.hash !== objectHash(event.payload.plan))
    throw new Error("Plan fehlt oder Prüfsumme ungültig.");
  return validatePlan(event.payload.plan);
}
export function readiness(
  p: Plan,
  events: import("@promptwerk/storage").Event[] = [],
) {
  if (p.protocol || p.config.provider === "openai")
    return scientificReadiness(p, events);
  return {
    origin: p.config.origin,
    planned: p.runs.length,
    ready: p.config.origin === "synthetic",
    blockers:
      p.config.origin === "synthetic"
        ? []
        : [
            "Real provider/model is not enabled",
            "Independent task/license/witness review pending",
            "Manual A/B equivalence review pending",
            "Pilot, budget, extraction/analysis freeze and explicit main approval pending",
          ],
  };
}
export function requestFor(
  plan: Plan,
  run: Plan["runs"][number],
  requestId: string,
): GenerateRequest {
  const pair = plan.pairs.find((p) => p.taskId === run.taskId)!.pair;
  // Explicit projection: hidden referenceTests, mutants and witnesses never enter messages.
  return {
    requestId,
    taskId: run.taskId,
    model: plan.config.model,
    parameters: plan.config.parameters,
    timeoutMs: plan.config.timeoutMs,
    messages: [
      { role: "system", content: pair.system },
      { role: "user", content: run.condition === "A" ? pair.a : pair.b },
    ],
  };
}
export function acquireExperimentLock(id: string) {
  const dir = resolve(root, "artifacts/locks");
  mkdirSync(dir, { recursive: true });
  const path = resolve(dir, `${idSchema.parse(id)}.lock`);
  let fd: number;
  try {
    fd = openSync(path, "wx");
    writeFileSync(
      fd,
      canonical({ pid: process.pid, createdAt: new Date().toISOString() }),
    );
  } catch {
    throw new Error(
      "Runner locked. Inspect process before explicit unlock; never remove a live runner lock.",
    );
  }
  return () => {
    closeSync(fd);
    unlinkSync(path);
  };
}
export async function runPlan(
  store: Store,
  id: string,
  options: {
    limit?: number;
    adapter?: ModelAdapter;
    retryDefiniteFailures?: boolean;
    dispatchApprovalId?: string;
    shouldPause?: () => boolean;
    signal?: AbortSignal;
    beforeDispatch?: () => void;
  } = {},
) {
  const plan = loadPlan(store, id);
  if (!readiness(plan, store.events(id)).ready)
    throw new Error(
      "Run blocked: only synthetic mock runs are enabled. No real request sent.",
    );
  if (plan.config.provider === "openai") {
    const approval = store
      .events(id)
      .find(
        (e) =>
          e.id === options.dispatchApprovalId &&
          e.type === "dispatch-approval" &&
          e.payload.planHash === objectHash(plan) &&
          e.payload.approveCosts === true &&
          e.payload.approveRun === true,
      );
    if (
      !approval ||
      store
        .events(id)
        .some(
          (e) =>
            e.type === "dispatch-started" &&
            e.payload.approvalId === approval.id,
        )
    )
      throw new Error(
        "Explicit fresh paid experiment dispatch approval required",
      );
  }
  const release = acquireExperimentLock(id);
  try {
    if (plan.config.provider === "openai")
      store.event(id, "dispatch-started", {
        approvalId: options.dispatchApprovalId,
      });
    const adapter =
      options.adapter ??
      new MockAdapter(
        Object.fromEntries(
          plan.tasks.map((t) => [
            t.id,
            t.group === "code" ? t.reference : t.referenceTests,
          ]),
        ),
      );
    if (adapter.provider !== plan.config.provider)
      throw new Error("Adapter mismatch");
    let sent = 0;
    let lastDispatch =
      Date.parse(
        store
          .events(id)
          .filter((e) => e.type === "attempt-start")
          .at(-1)?.createdAt ?? "",
      ) || 0;
    for (const run of plan.runs) {
      if (options.shouldPause?.() || options.signal?.aborted) break;
      const cooldown = Math.max(
        0,
        ...store
          .events(id)
          .filter(
            (e) =>
              ["attempt-error", "attempt-uncertain"].includes(e.type) &&
              e.payload.retryNotBefore,
          )
          .map((e) => Date.parse(e.payload.retryNotBefore) || 0),
      );
      if (plan.config.provider === "openai" && cooldown > Date.now()) break;
      const events = store.events(id),
        starts = events.filter(
          (e) => e.type === "attempt-start" && e.payload.runId === run.id,
        ),
        terminals = events.filter(
          (e) =>
            ["attempt-end", "attempt-error", "attempt-uncertain"].includes(
              e.type,
            ) && e.payload.runId === run.id,
        );
      const unfinished = starts.filter(
        (s) =>
          !terminals.some((t) => t.payload.attemptId === s.payload.attemptId),
      );
      if (unfinished.length) {
        for (const s of unfinished)
          store.event(id, "attempt-uncertain", {
            runId: run.id,
            attemptId: s.payload.attemptId,
            reason:
              "Interrupted after persisted request intent; no automatic resend",
            possibleCost: plan.config.reservePerAttempt,
          });
        continue;
      }
      if (
        events.some(
          (e) => e.type === "attempt-end" && e.payload.runId === run.id,
        ) ||
        events.some(
          (e) => e.type === "attempt-uncertain" && e.payload.runId === run.id,
        )
      )
        continue;
      const errors = events.filter(
        (e) => e.type === "attempt-error" && e.payload.runId === run.id,
      );
      if (
        errors.length &&
        (!options.retryDefiniteFailures || errors.length >= 3)
      )
        continue;
      if (sent >= (options.limit ?? Infinity)) break;
      if (
        plan.protocol &&
        events.some(
          (e) =>
            e.type === "attempt-uncertain" &&
            !events.some(
              (r) =>
                r.type === "uncertain-resolution" &&
                r.payload.attemptId === e.payload.attemptId,
            ),
        )
      )
        break;
      const allStarts = events.filter((e) => e.type === "attempt-start");
      const reserved = allStarts.reduce((sum, s) => {
        const end = events.find(
          (e) =>
            e.type === "attempt-end" &&
            e.payload.attemptId === s.payload.attemptId,
        );
        return (
          sum + (end?.payload.result.cost ?? plan.config.reservePerAttempt)
        );
      }, 0);
      if (
        allStarts.length >= plan.config.maxAttempts ||
        reserved + plan.config.reservePerAttempt > plan.config.maxCost
      ) {
        store.event(id, "budget-stop", {
          attempts: allStarts.length,
          reserved,
          limit: plan.config.maxCost,
        });
        break;
      }
      const attemptId = uid(),
        request = requestFor(plan, run, attemptId),
        inputEstimate = estimate(
          request.messages.map((m) => m.content).join("\n"),
        );
      if (plan.config.minIntervalMs) {
        let remaining = plan.config.minIntervalMs - (Date.now() - lastDispatch);
        while (
          remaining > 0 &&
          !options.shouldPause?.() &&
          !options.signal?.aborted
        ) {
          await new Promise((resolve) =>
            setTimeout(resolve, Math.min(remaining, 200)),
          );
          remaining = plan.config.minIntervalMs - (Date.now() - lastDispatch);
        }
      }
      if (options.shouldPause?.() || options.signal?.aborted) break;
      options.beforeDispatch?.();
      store.event(id, "attempt-start", {
        runId: run.id,
        attemptId,
        request,
        requestHash: objectHash(request),
        inputEstimate,
        category: errors.length ? "retry" : "planned",
        possibleCost: plan.config.reservePerAttempt,
      });
      sent++;
      lastDispatch = Date.now();
      try {
        const result = (await adapter.generate(
          options.signal ? { ...request, signal: options.signal } : request,
        )) as ProviderResult;
        if (plan.config.provider === "openai") {
          const cost = calculateCost(
            result.detailedUsage ?? null,
            "model" in plan.config.tariff ? plan.config.tariff : null,
            plan.config.model,
          );
          result.cost = cost.value;
          Object.assign(result, {
            estimatedCost: cost.value,
            costNote: cost.note,
            providerBilledCost: null,
          });
        }
        let extracted: ReturnType<typeof extract> | null = null,
          extractionError: string | null = null;
        try {
          if (result.status && result.status !== "success")
            throw new Error(`provider_${result.status}`);
          extracted = extract(result.text);
        } catch (e) {
          extractionError = (e as Error).message;
        }
        store.event(id, "attempt-end", {
          runId: run.id,
          attemptId,
          result,
          rawHash: sha256(result.rawResponse),
          textHash: sha256(result.text),
          extracted,
          extractionError,
          outputEstimate: estimate(result.text),
        });
      } catch (e) {
        const definite =
          (e instanceof TransportError && e.outcome === "definite_failure") ||
          (e instanceof ProviderError && !e.uncertain);
        store.event(id, definite ? "attempt-error" : "attempt-uncertain", {
          runId: run.id,
          attemptId,
          errorClass: definite ? "transport-definite" : "uncertain",
          reason:
            "Adapter failed; exception details omitted to avoid secret leakage",
          possibleCost: plan.config.reservePerAttempt,
          ...(e instanceof ProviderError
            ? {
                code: e.code,
                providerRequestId: e.requestId,
                ...(e.retryAfterMs
                  ? {
                      retryNotBefore: new Date(
                        Date.now() + e.retryAfterMs,
                      ).toISOString(),
                    }
                  : {}),
              }
            : {}),
        });
        if (plan.config.provider === "openai") break;
      }
    }
    return {
      sent,
      completed: store.events(id).filter((e) => e.type === "attempt-end")
        .length,
      planned: plan.runs.length,
    };
  } finally {
    release();
  }
}
