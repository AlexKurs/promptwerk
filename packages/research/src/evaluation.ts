import { ResearchError } from "./errors";
import { Store } from "@promptwerk/storage";
import { loadPlan, acquireExperimentLock } from "@promptwerk/experiment";
import { evaluate, imageRecordPath } from "@promptwerk/evaluator";
import {
  evaluationSchema,
  type Evaluation,
  type Task,
} from "@promptwerk/domain";
import { objectHash, sha256 } from "@promptwerk/prompt-core";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { root } from "@promptwerk/storage";
import type { EvaluatorRecord } from "./index";
import type { Plan } from "@promptwerk/experiment";
import type { Event } from "@promptwerk/storage";
import { sourceFingerprint } from "./source";
export function assertEvaluationSnapshot(plan: Plan, events: Event[]) {
  const frozen = events.find((e) => e.type === "research-freeze");
  if (!frozen) return;
  if (plan.environment.sourceHash !== sourceFingerprint())
    throw new ResearchError(
      "Softwarestand weicht von der Freigabe ab. Neue Version/Abweichung erforderlich.",
    );
  if (objectHash(frozen.payload.evaluator) !== objectHash(evaluatorRecord()))
    throw new ResearchError(
      "Evaluator weicht von der Freigabe ab. Neue Version/Abweichung erforderlich.",
    );
}
export function evaluatorRecord(): EvaluatorRecord {
  const record = JSON.parse(readFileSync(imageRecordPath, "utf8"));
  const harnessHash = objectHash(
    ["Dockerfile", "reporter.mjs"].map((f) =>
      sha256(readFileSync(resolve(root, "packages/evaluator/container", f))),
    ),
  );
  if (
    record.harnessHash !== harnessHash ||
    !/^sha256:[a-f0-9]{64}$/.test(record.image)
  )
    throw new ResearchError(
      "Evaluator-Image und Harness zuerst kontrolliert erstellen/prüfen.",
    );
  return { image: record.image, harnessHash };
}
export async function evaluateResearch(
  store: Store,
  id: string,
  options: {
    shouldPause?: () => boolean;
    retryInfrastructure?: boolean;
    evaluator?: (task: Task, code: string) => Promise<Evaluation>;
  } = {},
) {
  const release = acquireExperimentLock(id);
  try {
    const plan = loadPlan(store, id);
    if (!options.evaluator) assertEvaluationSnapshot(plan, store.events(id));
    let count = 0,
      blocked = false;
    for (const run of plan.runs) {
      if (options.shouldPause?.()) break;
      const events = store.events(id),
        end = events.find(
          (e) => e.type === "attempt-end" && e.payload.runId === run.id,
        ),
        old = events
          .filter((e) => e.type === "evaluation" && e.payload.runId === run.id)
          .at(-1);
      if (!end || (old && !options.retryInfrastructure)) continue;
      if (old && ["ok", "failure"].includes(old.payload.evaluation.status))
        continue;
      const task = plan.tasks.find((t) => t.id === run.taskId)!;
      const evaluation = end.payload.extracted
        ? await (options.evaluator ?? evaluate)(
            task,
            end.payload.extracted.code,
          )
        : evaluationSchema.parse({
            taskId: task.id,
            group: task.group,
            status: "failure",
            codeSuccess: task.group === "code" ? false : null,
            suiteValid: task.group === "test" ? false : null,
            passed: null,
            total: null,
            lineCoverage: null,
            branchCoverage: null,
            killed: null,
            mutants: null,
            mutationScore: null,
            missingReason: end.payload.extractionError ?? "extraction_failed",
            details: [],
            inputHash: objectHash(end.payload),
            image: "not-executed",
            createdAt: new Date().toISOString(),
          });
      evaluationSchema.parse(evaluation);
      const syntaxStatus =
        evaluation.missingReason === "syntax_error"
          ? "invalid"
          : !end.payload.extracted ||
              ["not-executed", "unavailable"].includes(evaluation.image) ||
              evaluation.missingReason === "source_too_large"
            ? "not-checked"
            : "valid";
      store.event(id, "evaluation", {
        runId: run.id,
        attemptId: end.payload.attemptId,
        evaluation,
        syntaxStatus,
        reassessmentOf: old?.id ?? null,
      });
      count++;
      if (["blocked", "infrastructure_failure"].includes(evaluation.status)) {
        blocked = true;
        break;
      }
    }
    return { evaluated: count, blocked, noHostFallback: true };
  } finally {
    release();
  }
}
