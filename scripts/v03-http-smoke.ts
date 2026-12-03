import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { root } from "@promptwerk/storage";
import { objectHash } from "@promptwerk/prompt-core";
const base = process.env.PROMPTWERK_SMOKE_BASE ?? "http://127.0.0.1:3000";
const phase = process.argv[2] ?? "create",
  file = resolve(root, "artifacts/verification/v03-http-state.json");
const checks: string[] = [];
function check(value: unknown, label: string) {
  if (!value) throw new Error(label);
  checks.push(label);
}
async function get(path: string) {
  const r = await fetch(base + path);
  const data = await r.json();
  if (!r.ok) throw new Error("Local API read failed");
  return data;
}
async function post(body: unknown, origin = base) {
  const response = await fetch(base + "/api/experiments", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify(body),
  });
  return { response, data: await response.json() };
}
async function act(body: unknown) {
  const r = await post(body);
  if (!r.response.ok) throw new Error(r.data.error ?? "Local action failed");
  return r.data;
}
async function wait(id: string, jobId: string) {
  for (let n = 0; n < 600; n++) {
    const detail = await get(`/api/experiments?id=${id}`),
      job = detail.jobs.find((j: any) => j.id === jobId);
    if (job && !["starting", "running", "pausing"].includes(job.status))
      return { detail, job };
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("Worker timeout");
}
async function main() {
  mkdirSync(resolve(root, "artifacts/verification"), { recursive: true });
  mkdirSync(resolve(root, "artifacts/v03"), { recursive: true });
  const page = await fetch(base);
  check(page.ok, "Local page responds 200");
  if (phase === "verify") {
    const state = JSON.parse(readFileSync(file, "utf8")),
      product = await get("/api/product"),
      detail = await get(`/api/experiments?id=${state.id}`);
    check(
      product.environment.serverInstanceId !== state.serverInstanceId,
      "New server process/runtime confirmed",
    );
    check(
      detail.summary.planHash === state.planHash,
      "Exact immutable plan persisted after restart",
    );
    check(
      detail.summary.completed === 12 && detail.summary.attempts === 12,
      "Twelve Mock responses and no duplicate dispatch persisted",
    );
    check(
      objectHash(
        detail.runs.flatMap((r: any) =>
          r.events
            .filter((e: any) => e.type === "attempt-end")
            .map((e: any) => ({
              id: e.id,
              rawHash: e.payload.rawHash,
              textHash: e.payload.textHash,
            })),
        ),
      ) === state.responseHashes,
      "Exact response hashes persisted after restart",
    );
    check(
      product.settingsHash === state.settingsHash &&
        objectHash(product.executions) === state.productHash,
      "Existing owner settings and product history unchanged",
    );
  } else {
    const before = await get("/api/experiments"),
      productBefore = await get("/api/product"),
      versionsBefore = (await get("/api/workspace")).versions;
    const foreign = await post(
      { action: "create", settingsHash: before.settingsHash, input: {} },
      "https://foreign.invalid",
    );
    check(foreign.response.status === 400, "Foreign-origin mutation rejected");
    const created = await act({
      action: "create",
      settingsHash: before.settingsHash,
      input: {
        origin: "synthetic",
        seed: 20261028,
        maxCost: 0,
        maxAttempts: 30,
        minIntervalMs: 1000,
        system: "Synthetic HTTP verification only. Identical A/B system.",
      },
    });
    const id = created.id;
    let detail = await get(`/api/experiments?id=${id}`);
    check(
      detail.summary.origin === "synthetic" &&
        detail.summary.provider === "mock" &&
        detail.runs.length === 12,
      "Origin-isolated 12-run Mock plan created without changing provider settings",
    );
    check(
      detail.tasks.every(
        (t: any) =>
          t.referenceMetadata && !("referenceTests" in t) && !("mutants" in t),
      ),
      "Review UI projection exposes reference metadata, not hidden test/mutant source",
    );
    const stale = await post({
      action: "start",
      id,
      stage: "generation",
      expectedPlanHash: "0".repeat(64),
      approveRun: false,
      approveCosts: false,
      retryDefinite: false,
      retryInfrastructure: false,
    });
    check(
      stale.response.status === 400,
      "Stale plan confirmation rejected before dispatch",
    );
    const auto = await post({
      action: "review",
      id,
      input: {
        kind: "task",
        taskId: detail.tasks[0].id,
        expectedPlanHash: detail.summary.planHash,
        reviewerAlias: "fixture",
        note: "fixture",
        explicitHumanReview: false,
        approved: true,
        checks: {
          content: true,
          equivalenceOrCorrectness: true,
          licenseOrSharedInstructions: true,
          hiddenMaterial: true,
        },
      },
    });
    check(
      auto.response.status === 400,
      "Automatic validation cannot be submitted as human approval",
    );
    const command = {
      action: "start",
      id,
      stage: "generation",
      expectedPlanHash: detail.summary.planHash,
      approveRun: false,
      approveCosts: false,
      retryDefinite: false,
      retryInfrastructure: false,
    };
    const first = await act({ ...command, limit: 2 });
    await act({ action: "pause", id });
    const duplicate = await post({ ...command, limit: 2 });
    check(
      duplicate.response.status === 400,
      "Active controller prevents duplicate worker dispatch",
    );
    const paused = await wait(id, first.job.id);
    check(paused.job.status === "paused", "Persisted dispatch pause observed");
    const second = await act({ ...command, limit: 2 });
    const partial = await wait(id, second.job.id);
    check(
      partial.job.status === "paused" && partial.detail.summary.completed >= 2,
      "Deliberate request limit persists partial progress",
    );
    const resumed = await act(command);
    const complete = await wait(id, resumed.job.id);
    detail = complete.detail;
    check(
      complete.job.status === "completed" &&
        detail.summary.completed === 12 &&
        detail.summary.attempts === 12,
      "Safe resume generates remaining Mock runs without duplicates",
    );
    const replay = await act(command);
    const done = await wait(id, replay.job.id);
    check(
      done.detail.summary.attempts === 12,
      "Completed plan resume dispatches zero requests",
    );
    const docker = await act({ action: "check-docker" });
    const evaluation = await act({ ...command, stage: "evaluation" });
    const evaluated = await wait(id, evaluation.job.id);
    detail = evaluated.detail;
    check(
      docker.docker.available
        ? evaluated.job.status === "completed" &&
            detail.summary.evaluationUsable === 12
        : evaluated.job.status === "blocked" &&
            detail.summary.evaluationBlocked > 0,
      "Separate Docker evaluation completed or explicitly blocked without host fallback",
    );
    const exported = await act({ action: "export", id }),
      download = await fetch(base + exported.url);
    check(
      download.ok && download.headers.get("content-type") === "application/zip",
      "UI evidence download returns a ZIP",
    );
    const bytes = Buffer.from(await download.arrayBuffer());
    check(
      bytes.readUInt32LE(0) === 0x04034b50,
      "ZIP format signature verified",
    );
    writeFileSync(resolve(root, "artifacts/v03/http-evidence.zip"), bytes);
    const productAfter = await get("/api/product"),
      versionsAfter = (await get("/api/workspace")).versions;
    check(
      productAfter.settingsHash === before.settingsHash &&
        objectHash(productAfter.executions) ===
          objectHash(productBefore.executions),
      "Owner provider settings and ordinary product executions preserved",
    );
    check(
      versionsBefore.every((v: any) =>
        versionsAfter.some(
          (a: any) => a.id === v.id && objectHash(a) === objectHash(v),
        ),
      ),
      "All pre-existing immutable versions preserved",
    );
    writeFileSync(
      file,
      JSON.stringify(
        {
          id,
          planHash: detail.summary.planHash,
          serverInstanceId: productBefore.environment.serverInstanceId,
          responseHashes: objectHash(
            detail.runs.flatMap((r: any) =>
              r.events
                .filter((e: any) => e.type === "attempt-end")
                .map((e: any) => ({
                  id: e.id,
                  rawHash: e.payload.rawHash,
                  textHash: e.payload.textHash,
                })),
            ),
          ),
          settingsHash: before.settingsHash,
          productHash: objectHash(productBefore.executions),
          exportUrl: exported.url,
          dockerAvailable: docker.docker.available,
        },
        null,
        2,
      ),
    );
  }
  const report = {
    createdAt: new Date().toISOString(),
    phase,
    transport: "HTTP/API, not browser E2E",
    checks,
    realProviderCallsMade: 0,
    realPilotOrMainDispatches: 0,
    ownerProviderConfigurationChanged: false,
  };
  writeFileSync(
    resolve(
      root,
      `artifacts/verification/v03-http-${phase}-${Date.now()}.json`,
    ),
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
