import { Store } from "@promptwerk/storage";
import { loadPlan, runPlan } from "@promptwerk/experiment";
import { OpenAIAdapter } from "@promptwerk/model-adapter/openai";
import { evaluateResearch } from "@promptwerk/research/evaluation";
import { jobs, finishJob, alive, type Job } from "@promptwerk/research/jobs";
import { researchSummary } from "@promptwerk/research";
import { sourceFingerprint } from "@promptwerk/research/source";
const [id, token, databasePath] = process.argv.slice(2);
let received = false;
const abort = new AbortController();
process.on("disconnect", () => abort.abort());
const timer = setTimeout(() => {
  if (!received) process.exit(2);
}, 10000);
process.once("message", (message) => {
  received = true;
  clearTimeout(timer);
  void work(message).finally(() => {
    if (process.connected) process.disconnect();
  });
});
async function work(message: unknown) {
  const store = new Store(databasePath);
  let job: Job | undefined;
  try {
    job = jobs(store).find(
      (j) => j.id === id && j.token === token && j.worker_pid === process.pid,
    );
    if (!job || !["starting", "pausing"].includes(job.status))
      throw new Error("Invalid worker claim");
    const current = job;
    const shouldPause = () => {
      const row = jobs(store).find((j) => j.id === id && j.token === token);
      return (
        !row ||
        !!row.pause_requested ||
        !alive(current.owner_pid) ||
        !process.connected ||
        abort.signal.aborted
      );
    };
    store.sqlite
      .prepare(
        "UPDATE experiment_jobs SET status=CASE WHEN pause_requested=1 THEN 'pausing' ELSE 'running' END,updated_at=?,message=? WHERE id=? AND token=?",
      )
      .run(new Date().toISOString(), "Server-Worker aktiv.", id, token);
    const plan = loadPlan(store, job.plan_id),
      approval = store
        .events(plan.id)
        .find(
          (e) => e.id === job!.approval_id && e.type === "dispatch-approval",
        );
    if (!approval) throw new Error("Dispatch approval missing");
    if (job.stage === "generation") {
      let apiKey = (message as { apiKey?: unknown })?.apiKey;
      if (
        plan.config.provider === "openai" &&
        (typeof apiKey !== "string" || apiKey.length < 8)
      )
        throw new Error("Missing IPC credential");
      const adapter =
        plan.config.provider === "openai"
          ? new OpenAIAdapter(apiKey as string)
          : undefined;
      apiKey = undefined;
      const result = await runPlan(store, plan.id, {
        adapter,
        dispatchApprovalId: job.approval_id ?? undefined,
        shouldPause,
        signal: abort.signal,
        retryDefiniteFailures: approval.payload.retryDefinite,
        limit: approval.payload.limit ?? undefined,
        beforeDispatch: () => {
          if (shouldPause()) throw new Error("Worker paused before dispatch");
          if (
            plan.config.provider === "openai" &&
            plan.environment.sourceHash !== sourceFingerprint()
          )
            throw new Error("Frozen software changed");
        },
      });
      const s = researchSummary(store, plan);
      const limited =
        approval.payload.limit !== null &&
        result.sent >= approval.payload.limit;
      finishJob(
        store,
        job,
        shouldPause() || (limited && s.completed < s.planned)
          ? "paused"
          : s.completed === s.planned
            ? "completed"
            : "blocked",
        shouldPause()
          ? "Versand pausiert. Gespeicherte Antworten bleiben erhalten."
          : limited && s.completed < s.planned
            ? "Bewusstes Anfragelimit erreicht; weitere Requests nur durch erneutes Starten."
            : s.completed === s.planned
              ? "Alle geplanten Antworten gespeichert."
              : "Versand beendet; Budget, fehlende Antworten und Fehler prüfen.",
      );
    } else {
      const result = await evaluateResearch(store, plan.id, {
        shouldPause,
        retryInfrastructure: approval.payload.retryInfrastructure,
      });
      finishJob(
        store,
        job,
        shouldPause() ? "paused" : result.blocked ? "blocked" : "completed",
        shouldPause()
          ? "Bewertung nach aktueller Stufe pausiert."
          : result.blocked
            ? "Docker-Bewertung blockiert/technisch fehlgeschlagen; kein Host-Fallback."
            : "Verfügbare Antworten bewertet. Fehlende Antworten bleiben NA.",
      );
    }
  } catch {
    if (job)
      finishJob(
        store,
        job,
        "failed",
        "Worker gestoppt. Gespeicherte Attempts, Freigaben, Budget und Evaluator prüfen. Keine automatische Wiederholung.",
      );
  } finally {
    store.close();
  }
}
