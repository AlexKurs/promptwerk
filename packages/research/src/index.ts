import { ResearchError } from "./errors";
import { z } from "zod";
import { Store } from "@promptwerk/storage";
import {
  createPlan,
  defaultConfig,
  validatePlan,
  savePlan,
  loadPlan,
  deriveRuns,
  conservativeReserve,
  readiness,
  type Plan,
} from "@promptwerk/experiment";
import { type Task, idSchema } from "@promptwerk/domain";
import { type ProductSettings } from "@promptwerk/domain/product";
import { objectHash, sha256, lineDiff } from "@promptwerk/prompt-core";
import { analyze } from "@promptwerk/analysis";

export const planInputSchema = z
  .object({
    origin: z.enum(["synthetic", "pilot", "main"]),
    seed: z.number().int().min(1).max(4294967295),
    maxCost: z.number().finite().nonnegative().max(10000),
    maxAttempts: z.number().int().min(1).max(1000),
    minIntervalMs: z.number().int().min(1000).max(60000),
    system: z.string().max(12000),
    revisionOf: idSchema.optional(),
    deviationReason: z.string().trim().min(5).max(2000).optional(),
    pairOverrides: z
      .array(
        z
          .object({ taskId: idSchema, a: z.string().trim().min(1).max(100000) })
          .strict(),
      )
      .max(100)
      .optional(),
  })
  .strict();
export function createResearchPlan(
  store: Store,
  input: unknown,
  settings: ProductSettings,
  tasks: Task[],
  environment: Plan["environment"],
) {
  const data = planInputSchema.parse(input);
  if (
    data.origin !== "synthetic" &&
    (settings.provider !== "openai" ||
      !settings.tariff ||
      settings.tariff.model !== settings.model ||
      settings.tariff.currency !== settings.currency)
  )
    throw new ResearchError(
      "Für reale Pläne zuerst OpenAI, exakte Modell-ID und passenden Tarif in Einstellungen speichern.",
    );
  let previous: Plan | undefined;
  if (data.revisionOf) {
    previous = loadPlan(store, data.revisionOf);
    if (previous.config.origin !== data.origin || !data.deviationReason)
      throw new ResearchError(
        "Neue Version benötigt denselben Ursprung und einen Abweichungsgrund.",
      );
    tasks = previous.tasks;
  } else if (data.deviationReason)
    throw new ResearchError("Abweichungsgrund benötigt einen Vorgängerplan.");
  const config = defaultConfig(data.origin);
  Object.assign(config, {
    seed: data.seed,
    maxAttempts: data.maxAttempts,
    maxCost: data.origin === "synthetic" ? 0 : data.maxCost,
  });
  if (data.origin !== "synthetic")
    Object.assign(config, {
      provider: "openai",
      model: settings.model,
      parameters: { max_output_tokens: settings.maxOutputTokens },
      timeoutMs: settings.timeoutMs,
      tariff: settings.tariff,
      minIntervalMs: data.minIntervalMs,
    });
  const plan = createPlan(tasks, config, environment);
  plan.protocol = "controlled-ab-v1";
  if (previous) {
    plan.revisionOf = previous.id;
    plan.deviationReason = data.deviationReason;
  }
  for (const item of plan.pairs) {
    const old = previous?.pairs.find((p) => p.taskId === item.taskId);
    const override = data.pairOverrides?.find((p) => p.taskId === item.taskId);
    item.pair.a = override?.a ?? old?.pair.a ?? item.pair.a;
    item.pair.system = data.system;
    item.pair.aHash = sha256(item.pair.a);
    item.pairHash = objectHash(item.pair);
  }
  if (
    data.pairOverrides?.some(
      (x) => !plan.pairs.some((p) => p.taskId === x.taskId),
    )
  )
    throw new ResearchError("Unbekannte Aufgabe in A-Überarbeitung.");
  plan.config.reservePerAttempt = conservativeReserve(plan);
  plan.runs = deriveRuns(plan);
  validatePlan(plan);
  store.transaction(() => {
    savePlan(store, plan);
    if (previous) {
      store.event(previous.id, "deviation", {
        reason: data.deviationReason,
        newPlanId: plan.id,
        newPlanHash: objectHash(plan),
      });
      store.event(plan.id, "deviation", {
        reason: data.deviationReason,
        previousPlanId: previous.id,
        previousPlanHash: objectHash(previous),
      });
    }
  });
  return plan;
}

export const reviewInputSchema = z
  .object({
    kind: z.enum(["task", "pair"]),
    taskId: idSchema,
    expectedPlanHash: z.string().regex(/^[a-f0-9]{64}$/),
    reviewerAlias: z.string().trim().min(2).max(80),
    note: z.string().trim().min(5).max(2000),
    explicitHumanReview: z.literal(true),
    approved: z.literal(true),
    checks: z
      .object({
        content: z.literal(true),
        equivalenceOrCorrectness: z.literal(true),
        licenseOrSharedInstructions: z.literal(true),
        hiddenMaterial: z.literal(true),
      })
      .strict(),
  })
  .strict();
export function recordReview(store: Store, id: string, input: unknown) {
  const data = reviewInputSchema.parse(input),
    plan = loadPlan(store, id),
    events = store.events(id);
  if (data.expectedPlanHash !== objectHash(plan))
    throw new ResearchError("Plan wurde geändert. Prüfung neu laden.");
  if (
    events.some(
      (e) => e.type === "research-freeze" || e.type === "attempt-start",
    )
  )
    throw new ResearchError(
      "Freigegebene/gestartete Pläne bleiben unverändert. Neue Version mit Abweichung erstellen.",
    );
  const item = plan.pairs.find((p) => p.taskId === data.taskId);
  if (!item) throw new ResearchError("Aufgabe fehlt.");
  return store.event(id, "research-review", {
    ...data,
    planHash: objectHash(plan),
    taskHash: item.taskHash,
    pairHash: item.pairHash,
    automaticValidationIsNotHumanApproval: true,
  });
}
export const freezeInputSchema = z
  .object({
    expectedPlanHash: z.string().regex(/^[a-f0-9]{64}$/),
    reviewerAlias: z.string().trim().min(2).max(80),
    attestations: z
      .object({
        modelBudget: z.literal(true),
        analysis: z.literal(true),
        evaluation: z.literal(true),
        freeze: z.literal(true),
        pilot: z.boolean(),
      })
      .strict(),
    pilotPlanId: idSchema.optional(),
  })
  .strict();
export type EvaluatorRecord = { image: string; harnessHash: string };
export function freezeResearchPlan(
  store: Store,
  id: string,
  input: unknown,
  evaluator: EvaluatorRecord,
) {
  const data = freezeInputSchema.parse(input),
    plan = loadPlan(store, id),
    events = store.events(id);
  if (data.expectedPlanHash !== objectHash(plan))
    throw new ResearchError("Plan-Prüfsumme stimmt nicht.");
  if (plan.protocol !== "controlled-ab-v1" || plan.config.provider !== "openai")
    throw new ResearchError(
      "Freigabe nur für kontrollierte reale Pläne; Demos brauchen keine wissenschaftliche Freigabe.",
    );
  if (
    events.some(
      (e) => e.type === "research-freeze" || e.type === "attempt-start",
    )
  )
    throw new ResearchError("Plan bereits freigegeben oder gestartet.");
  if (
    !/^sha256:[a-f0-9]{64}$/.test(evaluator.image) ||
    !/^[a-f0-9]{64}$/.test(evaluator.harnessHash)
  )
    throw new ResearchError("Evaluator-Nachweis fehlt.");
  const reviews = plan.pairs.map((item) => {
    const take = (kind: "task" | "pair") =>
      events
        .filter(
          (e) =>
            e.type === "research-review" &&
            e.payload.kind === kind &&
            e.payload.taskId === item.taskId &&
            e.payload.planHash === objectHash(plan),
        )
        .at(-1);
    const task = take("task"),
      pair = take("pair");
    if (!task || !pair)
      throw new ResearchError(
        `Menschliche Aufgaben- und A/B-Prüfung fehlt: ${item.taskId}`,
      );
    return {
      taskId: item.taskId,
      taskReviewId: task.id,
      pairReviewId: pair.id,
    };
  });
  let pilotEvidence: Record<string, unknown> | null = null;
  if (plan.config.origin === "main") {
    if (!data.attestations.pilot || !data.pilotPlanId)
      throw new ResearchError(
        "Pilotversuch und bewusste Pilotprüfung erforderlich.",
      );
    const pilot = loadPlan(store, data.pilotPlanId),
      pe = store.events(pilot.id);
    const pf = pe.find((e) => e.type === "research-freeze");
    if (
      pilot.config.origin !== "pilot" ||
      pilot.config.provider !== "openai" ||
      !readiness(pilot, pe).ready ||
      pilot.config.model !== plan.config.model ||
      objectHash(pilot.config.parameters) !==
        objectHash(plan.config.parameters) ||
      pilot.config.timeoutMs !== plan.config.timeoutMs ||
      pilot.environment.sourceHash !== plan.environment.sourceHash ||
      pilot.environment.node !== plan.environment.node ||
      pilot.environment.platform !== plan.environment.platform ||
      pilot.pairs.some((p) => p.pair.system !== plan.pairs[0].pair.system) ||
      pf?.payload.evaluator.image !== evaluator.image ||
      pf?.payload.evaluator.harnessHash !== evaluator.harnessHash ||
      pilot.tasks.some((t) => plan.tasks.some((m) => m.id === t.id))
    )
      throw new ResearchError(
        "Pilotversuch muss getrennt und mit kompatiblem Modell, Parametern, Systemtext und Evaluator abgeschlossen sein.",
      );
    if (
      !pilot.runs.every(
        (r) =>
          pe.some(
            (e) => e.type === "attempt-end" && e.payload.runId === r.id,
          ) &&
          ["ok", "failure"].includes(
            pe
              .filter(
                (e) => e.type === "evaluation" && e.payload.runId === r.id,
              )
              .at(-1)?.payload.evaluation.status,
          ),
      ) ||
      pe.some((e) => e.type === "attempt-uncertain")
    )
      throw new ResearchError(
        "Pilotversuch enthält fehlende Antworten, ungeklärte Ausgänge oder fehlende auswertbare Bewertungen.",
      );
    pilotEvidence = {
      id: pilot.id,
      planHash: objectHash(pilot),
      reportHash: objectHash(analyze(pilot, pe)),
    };
  }
  const payload = {
    ...data,
    planHash: objectHash(plan),
    reviews,
    evaluator,
    pilotEvidence,
  };
  const candidate = {
    id: "freeze-preview",
    stream: id,
    type: "research-freeze",
    createdAt: new Date().toISOString(),
    payload,
    hash: objectHash(payload),
  };
  if (!readiness(plan, [...events, candidate]).ready)
    throw new ResearchError("Freigabeprüfung fehlgeschlagen.");
  return store.event(id, "research-freeze", payload);
}
export function resolveUncertain(
  store: Store,
  id: string,
  attemptId: string,
  reason: string,
) {
  const note = z.string().trim().min(5).max(2000).parse(reason),
    events = store.events(id);
  if (
    !events.some(
      (e) =>
        e.type === "attempt-uncertain" && e.payload.attemptId === attemptId,
    )
  )
    throw new ResearchError("Ungeklärter Versuch fehlt.");
  if (
    events.some(
      (e) =>
        e.type === "uncertain-resolution" && e.payload.attemptId === attemptId,
    )
  )
    throw new ResearchError("Entscheidung bereits gespeichert.");
  return store.event(id, "uncertain-resolution", {
    attemptId,
    decision: "keep-missing-never-resend",
    reason: note,
    billingStillUnknown: true,
  });
}
export function researchSummary(store: Store, plan: Plan) {
  const events = store.events(plan.id),
    ends = events.filter((e) => e.type === "attempt-end"),
    starts = events.filter((e) => e.type === "attempt-start");
  const received = new Set(ends.map((e) => e.payload.runId)).size;
  const evaluations = plan.runs
    .map((r) =>
      events
        .filter((e) => e.type === "evaluation" && e.payload.runId === r.id)
        .at(-1),
    )
    .filter(Boolean);
  const uncertain = events.filter((e) => e.type === "attempt-uncertain");
  const pending = starts.filter(
    (s) =>
      !events.some(
        (e) =>
          ["attempt-end", "attempt-error", "attempt-uncertain"].includes(
            e.type,
          ) && e.payload.attemptId === s.payload.attemptId,
      ),
  );
  const reserved = starts.reduce(
    (sum, s) =>
      sum +
      (ends.find((e) => e.payload.attemptId === s.payload.attemptId)?.payload
        .result.cost ?? plan.config.reservePerAttempt),
    0,
  );
  return {
    id: plan.id,
    createdAt: plan.createdAt,
    origin: plan.config.origin,
    protocol: plan.protocol ?? "legacy-synthetic-v1",
    planHash: objectHash(plan),
    revisionOf: plan.revisionOf ?? null,
    tasks: plan.tasks.length,
    planned: plan.runs.length,
    completed: received,
    missing: plan.runs.length - received,
    provider: plan.config.provider,
    model: plan.config.model,
    budget: plan.config.maxCost,
    currency: plan.config.tariff.currency,
    reservedOrEstimated: reserved,
    estimatedExpenditure:
      ends.length && ends.every((e) => e.payload.result.cost !== null)
        ? ends.reduce((s, e) => s + e.payload.result.cost, 0)
        : null,
    usage: {
      input: ends.some((e) => e.payload.result.usage)
        ? ends.reduce((s, e) => s + (e.payload.result.usage?.input ?? 0), 0)
        : null,
      output: ends.some((e) => e.payload.result.usage)
        ? ends.reduce((s, e) => s + (e.payload.result.usage?.output ?? 0), 0)
        : null,
      available: ends.filter((e) => e.payload.result.usage).length,
      missing: ends.filter((e) => !e.payload.result.usage).length,
    },
    attempts: starts.length,
    pending: pending.length,
    errors: events.filter((e) => e.type === "attempt-error").length,
    uncertain: uncertain.length,
    unresolved: uncertain.filter(
      (u) =>
        !events.some(
          (e) =>
            e.type === "uncertain-resolution" &&
            e.payload.attemptId === u.payload.attemptId,
        ),
    ).length,
    evaluations: evaluations.length,
    evaluationBlocked: evaluations.filter(
      (e) => e!.payload.evaluation.status === "blocked",
    ).length,
    evaluationUsable: evaluations.filter((e) =>
      ["ok", "failure"].includes(e!.payload.evaluation.status),
    ).length,
    readiness: readiness(plan, events),
    frozen: events.some((e) => e.type === "research-freeze"),
  };
}
export function researchDetail(store: Store, id: string) {
  const plan = loadPlan(store, id),
    events = store.events(id);
  return {
    summary: researchSummary(store, plan),
    config: plan.config,
    environment: plan.environment,
    analysis: analyze(plan, events),
    tasks: plan.tasks.map((task) => {
      const item = plan.pairs.find((p) => p.taskId === task.id)!;
      return {
        id: task.id,
        title: task.title,
        group: task.group,
        specification: task.specification,
        signature: task.signature,
        visibleCode: task.group === "test" ? task.reference : "",
        provenance: task.provenance,
        license: task.license,
        selectionReason: task.selectionReason,
        difficulty: task.difficulty,
        taskHash: item.taskHash,
        pairHash: item.pairHash,
        pair: item.pair,
        diff: lineDiff(item.pair.a, item.pair.b),
        referenceMetadata: {
          testsHash: sha256(task.referenceTests),
          referenceHash: sha256(task.reference),
          mutants: task.mutants.map((m) => ({
            id: m.id,
            codeHash: sha256(m.code),
            witnessHash: sha256(m.witness),
          })),
        },
        reviews: events.filter(
          (e) => e.type === "research-review" && e.payload.taskId === task.id,
        ),
      };
    }),
    runs: plan.runs.map((run, order) => ({
      ...run,
      order: order + 1,
      events: events.filter((e) => e.payload.runId === run.id),
    })),
    history: events.filter(
      (e) => !["attempt-end", "attempt-start", "plan"].includes(e.type),
    ),
  };
}
