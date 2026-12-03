import { ResearchError } from "./errors";
import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { Store, root } from "@promptwerk/storage";
import { CredentialVault } from "@promptwerk/credentials";
import { ProductRepository } from "@promptwerk/product";
import { loadPlan } from "@promptwerk/experiment";
import { claimJob, finishJob, publicJob } from "./jobs";
import { sourceFingerprint } from "./source";
import { assertEvaluationSnapshot } from "./evaluation";
const scope = globalThis as typeof globalThis & {
  promptwerkResearchChildren?: Map<string, ChildProcess>;
};
const children = (scope.promptwerkResearchChildren ??= new Map());
export function startResearchJob(
  store: Store,
  vault: CredentialVault,
  id: string,
  stage: "generation" | "evaluation",
  input: Parameters<typeof claimJob>[3],
) {
  const plan = loadPlan(store, id);
  if (stage === "evaluation") assertEvaluationSnapshot(plan, store.events(id));
  let apiKey: string | undefined;
  if (stage === "generation" && plan.config.provider === "openai") {
    if (plan.environment.sourceHash !== sourceFingerprint())
      throw new ResearchError(
        "Softwarestand weicht vom Plan ab. Neue Planversion prüfen und freigeben.",
      );
    if (new ProductRepository(store).settings().provider !== "openai")
      throw new ResearchError(
        "OpenAI zuerst in Einstellungen konfigurieren und entsperren.",
      );
    apiKey = vault.getOpenAIKey();
    if (JSON.stringify(plan).includes(apiKey))
      throw new ResearchError(
        "Schlüssel darf nicht in Forschungsdaten oder Modell-ID enthalten sein.",
      );
  }
  const job = claimJob(store, id, stage, input);
  const databasePath = store.sqlite.name;
  try {
    const env = { ...process.env };
    delete env.OPENAI_API_KEY;
    const worker = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        resolve(root, "scripts/experiment-worker.ts"),
        job.id,
        job.token,
        databasePath,
      ],
      {
        cwd: root,
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        windowsHide: true,
        env,
      },
    );
    children.set(job.id, worker);
    store.sqlite
      .prepare(
        "UPDATE experiment_jobs SET worker_pid=?,updated_at=? WHERE id=? AND token=?",
      )
      .run(worker.pid ?? null, new Date().toISOString(), job.id, job.token);
    const close = () => {
      children.delete(job.id);
      const db = new Store(databasePath);
      try {
        finishJob(
          db,
          job,
          "interrupted",
          "Worker beendet. Persistierte Versuche vor Fortsetzung prüfen.",
        );
      } finally {
        db.close();
      }
    };
    worker.once("exit", close);
    worker.once("error", () => {
      const db = new Store(databasePath);
      try {
        finishJob(db, job, "failed", "Worker konnte nicht gestartet werden.");
      } finally {
        db.close();
      }
    });
    worker.send({ apiKey: apiKey ?? null });
    apiKey = undefined;
    return publicJob({ ...job, worker_pid: worker.pid ?? null });
  } catch {
    finishJob(
      store,
      job,
      "failed",
      "Worker konnte nicht gestartet werden. Keine automatische Wiederholung.",
    );
    throw new ResearchError(
      "Worker konnte nicht gestartet werden. Verlauf prüfen.",
    );
  }
}
