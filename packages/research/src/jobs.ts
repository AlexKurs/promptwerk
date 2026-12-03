import { ResearchError } from "./errors";
import { Store, uid, root } from "@promptwerk/storage";
import { loadPlan, readiness } from "@promptwerk/experiment";
import { objectHash } from "@promptwerk/prompt-core";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { resolve } from "node:path";
export type Job = {
  id: string;
  plan_id: string;
  stage: "generation" | "evaluation";
  token: string;
  owner_pid: number;
  worker_pid: number | null;
  status: string;
  pause_requested: number;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
  approval_id: string | null;
  message: string;
};
export function alive(pid: number | null) {
  if (!pid || !Number.isSafeInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
export function jobs(store: Store, id?: string) {
  return (
    id
      ? store.sqlite
          .prepare(
            "SELECT * FROM experiment_jobs WHERE plan_id=? ORDER BY rowid DESC",
          )
          .all(id)
      : store.sqlite
          .prepare("SELECT * FROM experiment_jobs ORDER BY rowid DESC")
          .all()
  ) as Job[];
}
export function publicJob(j: Job) {
  const { token, owner_pid, worker_pid, ...safe } = j;
  return {
    ...safe,
    workerAlive: alive(worker_pid),
    serverAlive: alive(owner_pid),
  };
}
export function recoverIntents(store: Store, id: string) {
  const events = store.events(id);
  for (const start of events.filter((e) => e.type === "attempt-start"))
    if (
      !events.some(
        (e) =>
          ["attempt-end", "attempt-error", "attempt-uncertain"].includes(
            e.type,
          ) && e.payload.attemptId === start.payload.attemptId,
      )
    )
      store.event(id, "attempt-uncertain", {
        runId: start.payload.runId,
        attemptId: start.payload.attemptId,
        reason:
          "Prozess unterbrochen; Ausgang unbekannt. Keine automatische Wiederholung.",
        possibleCost: loadPlan(store, id).config.reservePerAttempt,
      });
}
export function clearDeadLock(store: Store, id: string) {
  const path = resolve(root, "artifacts/locks", `${id}.lock`);
  if (!existsSync(path)) return;
  const lock = JSON.parse(readFileSync(path, "utf8"));
  if (alive(lock.pid))
    throw new ResearchError(
      "Ein Runner-Prozess ist noch aktiv. Keine doppelte Ausführung.",
    );
  if (!Number.isSafeInteger(lock.pid) || lock.pid < 1)
    throw new ResearchError("Runner-Lock manuell prüfen.");
  unlinkSync(path);
  store.event(id, "deviation", {
    reason:
      "Verified dead-process lock reconciled before explicit controller resume",
    oldProcess: lock.pid,
  });
}
export function reconcileJobs(store: Store) {
  for (const job of jobs(store).filter((j) =>
    ["starting", "running", "pausing"].includes(j.status),
  )) {
    if (job.worker_pid && alive(job.worker_pid)) {
      if (!alive(job.owner_pid))
        store.sqlite
          .prepare(
            "UPDATE experiment_jobs SET pause_requested=1,status='pausing',message=?,updated_at=? WHERE id=? AND token=?",
          )
          .run(
            "Server unterbrochen; Worker beendet die aktuelle Stufe. Kein neuer Versand.",
            new Date().toISOString(),
            job.id,
            job.token,
          );
      continue;
    }
    if (
      !job.worker_pid &&
      alive(job.owner_pid) &&
      Date.now() - Date.parse(job.created_at) < 30000
    )
      continue;
    finishJob(
      store,
      job,
      "interrupted",
      "Worker/Server unterbrochen. Vor Fortsetzung ungeklärte Versuche prüfen.",
    );
    clearDeadLock(store, job.plan_id);
    recoverIntents(store, job.plan_id);
  }
}
export function finishJob(
  store: Store,
  job: Job,
  status: "completed" | "paused" | "blocked" | "interrupted" | "failed",
  message: string,
) {
  const changed = store.sqlite
    .prepare(
      "UPDATE experiment_jobs SET status=?,message=?,updated_at=?,finished_at=? WHERE id=? AND token=? AND status IN ('starting','running','pausing')",
    )
    .run(
      status,
      message,
      new Date().toISOString(),
      new Date().toISOString(),
      job.id,
      job.token,
    );
  if (changed.changes)
    store.event(job.plan_id, "job-ended", {
      jobId: job.id,
      stage: job.stage,
      status,
      message,
    });
}
export function claimJob(
  store: Store,
  id: string,
  stage: Job["stage"],
  input: {
    expectedPlanHash: string;
    approveCosts: boolean;
    approveRun: boolean;
    retryDefinite: boolean;
    retryInfrastructure: boolean;
    limit?: number;
  },
  ownerPid = process.pid,
) {
  reconcileJobs(store);
  const plan = loadPlan(store, id),
    events = store.events(id);
  if (input.expectedPlanHash !== objectHash(plan))
    throw new ResearchError("Plan vor dem Start neu laden.");
  if (
    jobs(store).some((j) =>
      ["starting", "running", "pausing"].includes(j.status),
    )
  )
    throw new ResearchError("Ein Experiment-Worker ist bereits aktiv.");
  clearDeadLock(store, id);
  recoverIntents(store, id);
  if (stage === "generation") {
    const ready = readiness(plan, store.events(id));
    if (!ready.ready) throw new ResearchError(ready.blockers.join(" "));
    if (
      plan.config.provider === "openai" &&
      (!input.approveRun || !input.approveCosts)
    )
      throw new ResearchError(
        "Jede reale Fortsetzung benötigt eine bewusste Versand- und Kostenfreigabe.",
      );
    const nowEvents = store.events(id);
    if (
      nowEvents.some(
        (e) =>
          e.payload.retryNotBefore &&
          Date.parse(e.payload.retryNotBefore) > Date.now(),
      )
    )
      throw new ResearchError(
        "Anbieter-Wartefrist noch aktiv (Retry-After). Vor einem neuen Start warten.",
      );
    if (
      plan.protocol &&
      nowEvents.some(
        (u) =>
          u.type === "attempt-uncertain" &&
          !nowEvents.some(
            (r) =>
              r.type === "uncertain-resolution" &&
              r.payload.attemptId === u.payload.attemptId,
          ),
      )
    )
      throw new ResearchError(
        "Ungeklärte Versuche zuerst ausdrücklich als fehlend belassen. Niemals automatisch erneut senden.",
      );
  }
  return store.transaction(() => {
    const job: Job = {
      id: uid(),
      plan_id: id,
      stage,
      token: uid(),
      owner_pid: ownerPid,
      worker_pid: null,
      status: "starting",
      pause_requested: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      finished_at: null,
      approval_id: null,
      message: "Worker wird gestartet.",
    };
    const approval = store.event(id, "dispatch-approval", {
      jobId: job.id,
      stage,
      planHash: objectHash(plan),
      approveRun: input.approveRun,
      approveCosts: input.approveCosts,
      retryDefinite: input.retryDefinite,
      retryInfrastructure: input.retryInfrastructure,
      limit: input.limit ?? null,
    });
    job.approval_id = approval.id;
    store.sqlite
      .prepare(
        "INSERT INTO experiment_jobs(id,plan_id,stage,token,owner_pid,status,created_at,updated_at,approval_id,message) VALUES(?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        job.id,
        id,
        stage,
        job.token,
        ownerPid,
        job.status,
        job.created_at,
        job.updated_at,
        job.approval_id,
        job.message,
      );
    store.event(id, "job-created", {
      jobId: job.id,
      stage,
      approvalId: approval.id,
      planHash: objectHash(plan),
    });
    return job;
  });
}
export function pauseJob(store: Store, id: string) {
  const job = jobs(store, id).find((j) =>
    ["starting", "running", "pausing"].includes(j.status),
  );
  if (!job) throw new ResearchError("Kein aktiver Worker.");
  store.sqlite
    .prepare(
      "UPDATE experiment_jobs SET pause_requested=1,status='pausing',updated_at=?,message=? WHERE id=?",
    )
    .run(
      new Date().toISOString(),
      "Pause angefordert; aktuelle Anfrage/Bewertung wird noch gespeichert.",
      job.id,
    );
  store.event(id, "pause-requested", { jobId: job.id, stage: job.stage });
  return publicJob({ ...job, status: "pausing", pause_requested: 1 });
}
export function pauseCredentialJobs(store: Store) {
  for (const job of jobs(store).filter(
    (j) =>
      j.stage === "generation" && ["starting", "running"].includes(j.status),
  ))
    if (loadPlan(store, job.plan_id).config.provider === "openai")
      pauseJob(store, job.plan_id);
}
