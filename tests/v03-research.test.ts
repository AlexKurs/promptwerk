import { describe, it, expect } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import { Store, root, uid } from "@promptwerk/storage";
import {
  defaultProductSettings,
  type ProductSettings,
} from "@promptwerk/domain/product";
import { type Evaluation } from "@promptwerk/domain";
import {
  createResearchPlan,
  recordReview,
  freezeResearchPlan,
  resolveUncertain,
  researchSummary,
  researchDetail,
} from "@promptwerk/research";
import {
  jobs,
  claimJob,
  finishJob,
  pauseJob,
  reconcileJobs,
  pauseCredentialJobs,
} from "@promptwerk/research/jobs";
import { startResearchJob } from "@promptwerk/research/controller";
import { evaluateResearch } from "@promptwerk/research/evaluation";
import {
  createPlan,
  defaultConfig,
  savePlan,
  runPlan,
  requestFor,
  readiness,
  validatePlan,
  loadPlan,
} from "@promptwerk/experiment";
import { CredentialVault } from "@promptwerk/credentials";
import { OpenAIAdapter, ProviderError } from "@promptwerk/model-adapter/openai";
import { TransportError } from "@promptwerk/model-adapter";
import { objectHash, sha256, canonical } from "@promptwerk/prompt-core";
import {
  exportExperiment,
  analyzeExport,
  files,
  isHandoffSourcePath,
} from "../scripts/evidence";
import { evidenceZip } from "@promptwerk/research/archive";
import { pilotCandidates, mainCandidates } from "./protocol-fixtures";
import { demoTasks } from "../benchmarks/catalogue";
const environment = {
  node: "fixture",
  platform: "fixture",
  commit: "fixture",
  lockfileHash: "fixture",
  sourceHash: "3".repeat(64),
};
const key = "fixture-scientific-credential-not-real";
const settings: ProductSettings = {
  ...defaultProductSettings,
  provider: "openai",
  model: "fixture-responses-model",
  maxOutputTokens: 128,
  tariff: {
    model: "fixture-responses-model",
    currency: "USD",
    inputPerMillion: 2,
    outputPerMillion: 4,
    cachedInputPerMillion: 1,
    source: "Mocked test tariff only",
    recordedAt: "2026-10-28T00:00:00.000Z",
    kind: "manual",
  },
};
// Fixture approval actors/evaluator hashes exist only in disposable test databases.
const evaluator = {
  image: "sha256:" + "1".repeat(64),
  harnessHash: "2".repeat(64),
};
const input = (origin: "synthetic" | "pilot" | "main" = "pilot") => ({
  origin,
  seed: 20261028,
  maxCost: 10,
  maxAttempts: 200,
  minIntervalMs: 1000,
  system: "Identical fixture system for both conditions",
});
function setup(
  origin: "synthetic" | "pilot" | "main" = "pilot",
  path = ":memory:",
) {
  const store = new Store(path),
    plan = createResearchPlan(
      store,
      input(origin),
      settings,
      origin === "main"
        ? mainCandidates
        : origin === "pilot"
          ? pilotCandidates
          : demoTasks,
      environment,
    );
  return { store, plan };
}
function reviewAll(store: Store, plan: ReturnType<typeof createResearchPlan>) {
  for (const task of plan.tasks)
    for (const kind of ["task", "pair"] as const)
      recordReview(store, plan.id, {
        kind,
        taskId: task.id,
        expectedPlanHash: objectHash(plan),
        reviewerAlias: "fixture-reviewer",
        note: "Synthetic test attestation, not a human study approval",
        explicitHumanReview: true,
        approved: true,
        checks: {
          content: true,
          equivalenceOrCorrectness: true,
          licenseOrSharedInstructions: true,
          hiddenMaterial: true,
        },
      });
}
function freeze(store: Store, plan: ReturnType<typeof createResearchPlan>) {
  reviewAll(store, plan);
  return freezeResearchPlan(
    store,
    plan.id,
    {
      expectedPlanHash: objectHash(plan),
      reviewerAlias: "fixture-reviewer",
      attestations: {
        modelBudget: true,
        analysis: true,
        evaluation: true,
        freeze: true,
        pilot: false,
      },
    },
    evaluator,
  );
}
const launch = (plan: ReturnType<typeof createResearchPlan>) => ({
  expectedPlanHash: objectHash(plan),
  approveRun: true,
  approveCosts: true,
  retryDefinite: false,
  retryInfrastructure: false,
  limit: 1,
});
function fixtureTransport(
  plan: ReturnType<typeof createResearchPlan>,
  status = "completed",
): typeof fetch {
  return async (_url, options) => {
    const body = JSON.parse(String(options?.body));
    expect(body.model).toBe(plan.config.model);
    expect(body.store).toBe(false);
    expect(body.stream).toBe(false);
    expect(Object.keys(body).sort()).toEqual([
      "input",
      "max_output_tokens",
      "model",
      "store",
      "stream",
    ]);
    const run = plan.runs.find(
      (r) =>
        requestFor(plan, r, "fixture").messages[1].content ===
        body.input[1].content,
    )!;
    const task = plan.tasks.find((t) => t.id === run.taskId)!;
    expect(body.input[0]).toEqual({ role: "system", content: input().system });
    expect(JSON.stringify(body)).not.toContain(
      JSON.stringify(task.referenceTests).slice(1, -1),
    );
    return new Response(
      JSON.stringify({
        id: "resp_fixture",
        model: "fixture-reported-model",
        status,
        output: [
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text:
                  task.group === "code" ? task.reference : task.referenceTests,
              },
            ],
          },
        ],
        usage: {
          input_tokens: 100,
          output_tokens: 20,
          input_tokens_details: { cached_tokens: 40 },
          output_tokens_details: { reasoning_tokens: 3 },
        },
      }),
      { headers: { "x-request-id": "req_fixture" } },
    );
  };
}
describe("controlled research planning, reviews and scientific dispatch (mocked transports only)", () => {
  it("preserves reproducible A/B order, task definitions and the 120-generation main design", () => {
    const { store, plan } = setup("main"),
      second = createResearchPlan(
        store,
        input("main"),
        settings,
        mainCandidates,
        environment,
      );
    expect(plan.runs).toEqual(second.runs);
    expect(plan.runs).toHaveLength(120);
    expect(plan.tasks).toEqual(mainCandidates);
    const changed = structuredClone(plan);
    [changed.runs[0], changed.runs[1]] = [changed.runs[1], changed.runs[0]];
    expect(() => validatePlan(changed)).toThrow("Randomization");
    expect(readiness(plan, store.events(plan.id)).ready).toBe(false);
    store.close();
  });
  it("requires actual matching review events and a freeze; config flags cannot grant approval", async () => {
    const { store, plan } = setup();
    let calls = 0;
    const adapter = {
      provider: "openai",
      generate: async () => {
        calls++;
        throw new Error("Must not send");
      },
    };
    await expect(runPlan(store, plan.id, { adapter })).rejects.toThrow(
      "blocked",
    );
    expect(() =>
      freezeResearchPlan(
        store,
        plan.id,
        {
          expectedPlanHash: objectHash(plan),
          reviewerAlias: "fixture",
          attestations: {
            modelBudget: true,
            analysis: true,
            evaluation: true,
            freeze: true,
            pilot: false,
          },
        },
        evaluator,
      ),
    ).toThrow("Prüfung");
    freeze(store, plan);
    expect(readiness(plan, store.events(plan.id)).ready).toBe(true);
    expect(plan.tasks.every((t) => t.humanApproval === "pending")).toBe(true);
    expect(plan.pairs.every((p) => p.pair.humanReview === "pending")).toBe(
      true,
    );
    await expect(runPlan(store, plan.id, { adapter })).rejects.toThrow(
      "approval",
    );
    expect(calls).toBe(0);
    expect(() =>
      recordReview(store, plan.id, {
        kind: "pair",
        taskId: plan.tasks[0].id,
        expectedPlanHash: objectHash(plan),
        reviewerAlias: "fixture",
        note: "fixture",
        approved: true,
        explicitHumanReview: true,
        checks: {
          content: true,
          equivalenceOrCorrectness: true,
          licenseOrSharedInstructions: true,
          hiddenMaterial: true,
        },
      }),
    ).toThrow("Neue Version");
    store.close();
  });
  it("rejects forged review/hash confirmations, hidden fixture insertion and missing scientific tariffs", () => {
    const { store, plan } = setup();
    expect(() =>
      recordReview(store, plan.id, {
        kind: "task",
        taskId: plan.tasks[0].id,
        expectedPlanHash: "0".repeat(64),
        reviewerAlias: "fixture",
        note: "fixture",
        approved: true,
        explicitHumanReview: true,
        checks: {
          content: true,
          equivalenceOrCorrectness: true,
          licenseOrSharedInstructions: true,
          hiddenMaterial: true,
        },
      }),
    ).toThrow("neu laden");
    expect(() =>
      createResearchPlan(
        store,
        {
          ...input(),
          pairOverrides: [
            { taskId: plan.tasks[0].id, a: plan.tasks[0].referenceTests },
          ],
        },
        settings,
        pilotCandidates,
        environment,
      ),
    ).toThrow("Hidden");
    expect(() =>
      createResearchPlan(
        store,
        input(),
        { ...settings, tariff: null },
        pilotCandidates,
        environment,
      ),
    ).toThrow("Tarif");
    expect(() =>
      createPlan(
        demoTasks,
        { ...defaultConfig(), provider: "openai", model: "fixture" },
        environment,
      ),
    ).toThrow();
    expect(
      store.events().filter((e) => e.type === "research-review"),
    ).toHaveLength(0);
    store.close();
  });
  it("requires compatible completed pilot evidence before main freeze", () => {
    const { store, plan } = setup("main");
    reviewAll(store, plan);
    expect(() =>
      freezeResearchPlan(
        store,
        plan.id,
        {
          expectedPlanHash: objectHash(plan),
          reviewerAlias: "fixture",
          attestations: {
            modelBudget: true,
            analysis: true,
            evaluation: true,
            freeze: true,
            pilot: true,
          },
        },
        evaluator,
      ),
    ).toThrow("Pilot");
    const pilot = createResearchPlan(
      store,
      input("pilot"),
      settings,
      pilotCandidates,
      environment,
    );
    freeze(store, pilot);
    expect(() =>
      freezeResearchPlan(
        store,
        plan.id,
        {
          expectedPlanHash: objectHash(plan),
          reviewerAlias: "fixture",
          attestations: {
            modelBudget: true,
            analysis: true,
            evaluation: true,
            freeze: true,
            pilot: true,
          },
          pilotPlanId: pilot.id,
        },
        evaluator,
      ),
    ).toThrow("fehlende");
    store.close();
  });
  it("allows main only after a completed reviewed compatible pilot (all provider/evaluation outputs mocked)", async () => {
    const { store, plan: pilot } = setup();
    freeze(store, pilot);
    const job = claimJob(store, pilot.id, "generation", {
      ...launch(pilot),
      limit: undefined,
    });
    await runPlan(store, pilot.id, {
      adapter: new OpenAIAdapter(key, fixtureTransport(pilot)),
      dispatchApprovalId: job.approval_id!,
    });
    finishJob(store, job, "completed", "Mocked fixture pilot");
    await evaluateResearch(store, pilot.id, {
      evaluator: async (task) => ({
        taskId: task.id,
        group: task.group,
        status: "ok",
        codeSuccess: task.group === "code" ? true : null,
        suiteValid: task.group === "test" ? true : null,
        passed: 1,
        total: 1,
        lineCoverage: task.group === "test" ? 1 : null,
        branchCoverage: task.group === "test" ? 1 : null,
        killed: task.group === "test" ? task.mutants.length : null,
        mutants: task.group === "test" ? task.mutants.length : null,
        mutationScore: task.group === "test" ? 1 : null,
        missingReason: null,
        details: [],
        inputHash: "fixture",
        image: evaluator.image,
        createdAt: new Date().toISOString(),
      }),
    });
    const main = createResearchPlan(
      store,
      input("main"),
      settings,
      mainCandidates,
      environment,
    );
    reviewAll(store, main);
    freezeResearchPlan(
      store,
      main.id,
      {
        expectedPlanHash: objectHash(main),
        reviewerAlias: "fixture",
        attestations: {
          modelBudget: true,
          analysis: true,
          evaluation: true,
          freeze: true,
          pilot: true,
        },
        pilotPlanId: pilot.id,
      },
      evaluator,
    );
    expect(readiness(main, store.events(main.id)).ready).toBe(true);
    const approved = claimJob(store, main.id, "generation", launch(main));
    await runPlan(store, main.id, {
      adapter: new OpenAIAdapter(key, fixtureTransport(main)),
      dispatchApprovalId: approved.approval_id!,
      limit: 1,
    });
    expect(researchSummary(store, main).completed).toBe(1);
    finishJob(store, approved, "paused", "Mocked fixture only");
    store.close();
  }, 25000);
  it("credential locking pauses new real dispatch without altering the frozen plan", () => {
    const { store, plan } = setup();
    freeze(store, plan);
    const job = claimJob(store, plan.id, "generation", launch(plan));
    const hash = objectHash(loadPlan(store, plan.id));
    pauseCredentialJobs(store);
    expect(jobs(store)[0].status).toBe("pausing");
    expect(jobs(store)[0].pause_requested).toBe(1);
    expect(objectHash(loadPlan(store, plan.id))).toBe(hash);
    finishJob(store, job, "paused", "Credential fixture");
    store.close();
  });
  it("creates a separate reviewed-plan revision and records deviations without mutating prior snapshots", () => {
    const { store, plan } = setup();
    freeze(store, plan);
    const original = canonical(loadPlan(store, plan.id));
    const newer = createResearchPlan(
      store,
      {
        ...input(),
        revisionOf: plan.id,
        deviationReason:
          "Fixture clarification before a new independent review",
        pairOverrides: [
          {
            taskId: plan.tasks[0].id,
            a:
              plan.pairs[0].pair.a +
              "\nEquivalent fixture wording requires review.",
          },
        ],
      },
      settings,
      pilotCandidates,
      environment,
    );
    expect(canonical(loadPlan(store, plan.id))).toBe(original);
    expect(newer.id).not.toBe(plan.id);
    expect(newer.revisionOf).toBe(plan.id);
    expect(newer.pairs[0].pairHash).not.toBe(plan.pairs[0].pairHash);
    expect(readiness(newer, store.events(newer.id)).ready).toBe(false);
    expect(
      store
        .events(plan.id)
        .some(
          (e) => e.type === "deviation" && e.payload.newPlanId === newer.id,
        ),
    ).toBe(true);
    store.close();
  });
  it("wires the existing Responses adapter and persists exact requests, raw/hash, usage, model and estimated cost", async () => {
    const { store, plan } = setup();
    freeze(store, plan);
    const job = claimJob(store, plan.id, "generation", launch(plan));
    const result = await runPlan(store, plan.id, {
      adapter: new OpenAIAdapter(key, fixtureTransport(plan)),
      dispatchApprovalId: job.approval_id!,
      limit: 1,
    });
    expect(result.sent).toBe(1);
    const events = store.events(plan.id),
      start = events.find((e) => e.type === "attempt-start")!,
      end = events.find((e) => e.type === "attempt-end")!;
    expect(start.payload.request).toEqual(
      requestFor(plan, plan.runs[0], start.payload.attemptId),
    );
    expect(end.payload.rawHash).toBe(sha256(end.payload.result.rawResponse));
    expect(end.payload.result.actualModel).toBe("fixture-reported-model");
    expect(end.payload.result.detailedUsage).toMatchObject({
      input: 100,
      output: 20,
      cachedInput: 40,
      reasoningOutput: 3,
    });
    expect(end.payload.result.cost).toBeCloseTo((60 * 2 + 40 + 20 * 4) / 1e6);
    expect(end.payload.result.providerBilledCost).toBeNull();
    expect(JSON.stringify(events)).not.toContain(key);
    await expect(
      runPlan(store, plan.id, {
        adapter: new OpenAIAdapter(key, fixtureTransport(plan)),
        dispatchApprovalId: job.approval_id!,
        limit: 1,
      }),
    ).rejects.toThrow("fresh");
    finishJob(store, job, "paused", "Fixture limit");
    store.close();
  });
  it("preserves incomplete received responses as terminal extraction failures, never replacement samples", async () => {
    const { store, plan } = setup();
    freeze(store, plan);
    const job = claimJob(store, plan.id, "generation", launch(plan));
    await runPlan(store, plan.id, {
      adapter: new OpenAIAdapter(key, fixtureTransport(plan, "incomplete")),
      dispatchApprovalId: job.approval_id!,
      limit: 1,
    });
    const end = store.events(plan.id).find((e) => e.type === "attempt-end")!;
    expect(end.payload.result.status).toBe("incomplete");
    expect(end.payload.extracted).toBeNull();
    expect(end.payload.extractionError).toBe("provider_incomplete");
    finishJob(store, job, "paused", "Fixture");
    store.close();
  });
  it("stops before dispatch on total-budget or attempt-limit exhaustion", async () => {
    const store = new Store(":memory:"),
      plan = createResearchPlan(
        store,
        { ...input(), maxCost: 0 },
        settings,
        pilotCandidates,
        environment,
      );
    freeze(store, plan);
    const job = claimJob(store, plan.id, "generation", launch(plan));
    let calls = 0;
    const result = await runPlan(store, plan.id, {
      adapter: {
        provider: "openai",
        generate: async () => {
          calls++;
          throw new Error("Must not send");
        },
      },
      dispatchApprovalId: job.approval_id!,
    });
    expect(calls).toBe(0);
    expect(result.sent).toBe(0);
    expect(store.events(plan.id).some((e) => e.type === "budget-stop")).toBe(
      true,
    );
    finishJob(store, job, "blocked", "Fixture budget");
    store.close();
  });
  it("persists provider cooldown, stops at 429 and never implicitly retries", async () => {
    const { store, plan } = setup();
    freeze(store, plan);
    const job = claimJob(store, plan.id, "generation", launch(plan));
    let calls = 0;
    const adapter = new OpenAIAdapter(key, async () => {
      calls++;
      return new Response(
        JSON.stringify({
          error: { code: "rate_limit_exceeded", message: key },
        }),
        { status: 429, headers: { "retry-after": "120" } },
      );
    });
    await runPlan(store, plan.id, {
      adapter,
      dispatchApprovalId: job.approval_id!,
    });
    expect(calls).toBe(1);
    const error = store
      .events(plan.id)
      .find((e) => e.type === "attempt-error")!;
    expect(error.payload.code).toBe("rate_limit");
    expect(Date.parse(error.payload.retryNotBefore)).toBeGreaterThan(
      Date.now() + 100000,
    );
    expect(JSON.stringify(error)).not.toContain(key);
    finishJob(store, job, "blocked", "Fixture rate limit");
    expect(() => claimJob(store, plan.id, "generation", launch(plan))).toThrow(
      "Wartefrist",
    );
    store.close();
  });
  it("blocks uncertain replay until an explicit missing-data decision and then skips that run forever", async () => {
    const { store, plan } = setup("synthetic");
    await runPlan(store, plan.id, {
      adapter: {
        provider: "mock",
        generate: async () => {
          throw new TransportError("uncertain", key);
        },
      },
      limit: 1,
    });
    const uncertain = store
      .events(plan.id)
      .find((e) => e.type === "attempt-uncertain")!;
    expect(() => claimJob(store, plan.id, "generation", launch(plan))).toThrow(
      "Ungeklärte",
    );
    resolveUncertain(
      store,
      plan.id,
      uncertain.payload.attemptId,
      "Fixture decision: preserve missing, never resample",
    );
    await runPlan(store, plan.id);
    const rows = store.events(plan.id);
    expect(
      rows.filter(
        (e) =>
          e.type === "attempt-start" &&
          e.payload.runId === uncertain.payload.runId,
      ),
    ).toHaveLength(1);
    expect(rows.filter((e) => e.type === "attempt-end")).toHaveLength(11);
    expect(JSON.stringify(rows)).not.toContain(key);
    store.close();
  });
  it("reuses Docker evaluation stages with blocked/NA behavior and preserves substantive evaluations", async () => {
    const { store, plan } = setup("synthetic");
    await runPlan(store, plan.id, { limit: 1 });
    let calls = 0;
    const blocked: Parameters<typeof evaluateResearch>[2] = {
      evaluator: async (task) => {
        calls++;
        return {
          taskId: task.id,
          group: task.group,
          status: "blocked",
          codeSuccess: null,
          suiteValid: null,
          passed: null,
          total: null,
          lineCoverage: null,
          branchCoverage: null,
          killed: null,
          mutants: null,
          mutationScore: null,
          missingReason: "docker_unavailable_no_host_fallback",
          details: [],
          inputHash: "fixture",
          image: "unavailable",
          createdAt: new Date().toISOString(),
        };
      },
    };
    expect((await evaluateResearch(store, plan.id, blocked)).blocked).toBe(
      true,
    );
    await evaluateResearch(store, plan.id, blocked);
    expect(calls).toBe(1);
    await evaluateResearch(store, plan.id, {
      ...blocked,
      retryInfrastructure: true,
    });
    expect(calls).toBe(2);
    const report = researchDetail(store, plan.id).analysis;
    expect(
      report.summaries.every(
        (r) => r.mutationScore.mean === null && r.lineCoverage.mean === null,
      ),
    ).toBe(true);
    expect(report.summaries.reduce((s, r) => s + r.missingGeneration, 0)).toBe(
      11,
    );
    expect(report.groups.every((g) => g.rateDifference.n === 0)).toBe(true);
    const end = store.events(plan.id).find((e) => e.type === "attempt-end")!;
    const task = plan.tasks.find((t) => t.id === plan.runs[0].taskId)!;
    const evaluation: Evaluation = {
      ...store.events(plan.id).find((e) => e.type === "evaluation")!.payload
        .evaluation,
      status: "failure",
      codeSuccess: task.group === "code" ? false : null,
      suiteValid: task.group === "test" ? false : null,
    };
    store.event(plan.id, "evaluation", {
      runId: plan.runs[0].id,
      attemptId: end.payload.attemptId,
      evaluation,
    });
    await evaluateResearch(store, plan.id, {
      ...blocked,
      retryInfrastructure: true,
    });
    expect(calls).toBe(2);
    store.close();
  });
  it("exports neutral, checksummed offline evidence without review identities/notes or ordinary product data", async () => {
    const { store, plan } = setup();
    freeze(store, plan);
    const job = claimJob(store, plan.id, "generation", launch(plan));
    await runPlan(store, plan.id, {
      adapter: new OpenAIAdapter(key, fixtureTransport(plan)),
      dispatchApprovalId: job.approval_id!,
      limit: 1,
    });
    finishJob(store, job, "paused", "Fixture");
    const path = resolve(root, exportExperiment(store, plan.id)),
      all = files(path)
        .map((p) => readFileSync(p, "utf8"))
        .join("\n");
    expect(all).not.toContain("fixture-reviewer");
    expect(all).not.toContain("Synthetic test attestation");
    expect(all).not.toContain(key);
    expect(readFileSync(join(path, "plan.json"), "utf8")).toBe(
      JSON.stringify(plan, null, 2),
    );
    expect(analyzeExport(path.split(/[\\/]/).at(-1)!, "pilot").attempts).toBe(
      1,
    );
    expect(evidenceZip(path).readUInt32LE(0)).toBe(0x04034b50);
    writeFileSync(join(path, "randomization.json"), "{}");
    expect(() => evidenceZip(path)).toThrow("checksum");
    expect(isHandoffSourcePath("docs/private/notes.md")).toBe(false);
    expect(isHandoffSourcePath("docs/THESIS_HANDOFF.md")).toBe(false);
    expect(isHandoffSourcePath("apps/web/instrumentation.ts")).toBe(true);
    store.close();
  });
});

describe("durable local worker and restart reconciliation", () => {
  function path() {
    mkdirSync(resolve(root, "tmp"), { recursive: true });
    return join(mkdtempSync(resolve(root, "tmp", "research-")), "test.sqlite");
  }
  async function wait(database: string, id: string) {
    for (let n = 0; n < 250; n++) {
      const s = new Store(database);
      const j = jobs(s).find((j) => j.id === id);
      s.close();
      if (j && !["starting", "running", "pausing"].includes(j.status)) return j;
      await new Promise((r) => setTimeout(r, 40));
    }
    throw new Error("Worker did not finish");
  }
  it("runs independent of the request Store, prevents duplicates, pauses startup and resumes without replay", async () => {
    const database = path(),
      { store, plan } = setup("synthetic", database),
      vault = new CredentialVault(resolve(root, "tmp", uid()), () => undefined);
    const job = startResearchJob(
      store,
      vault,
      plan.id,
      "generation",
      launch(plan),
    );
    expect(() =>
      startResearchJob(store, vault, plan.id, "generation", launch(plan)),
    ).toThrow("aktiv");
    pauseJob(store, plan.id);
    store.close();
    expect((await wait(database, job.id)).status).toBe("paused");
    const reopened = new Store(database);
    expect(researchSummary(reopened, plan).attempts).toBe(0);
    const next = startResearchJob(reopened, vault, plan.id, "generation", {
      ...launch(plan),
      limit: undefined,
    });
    reopened.close();
    expect((await wait(database, next.id)).status).toBe("completed");
    const final = new Store(database);
    expect(researchSummary(final, plan).completed).toBe(12);
    const repeat = startResearchJob(final, vault, plan.id, "generation", {
      ...launch(plan),
      limit: undefined,
    });
    final.close();
    expect((await wait(database, repeat.id)).status).toBe("completed");
    const last = new Store(database);
    expect(researchSummary(last, plan).attempts).toBe(12);
    last.close();
  }, 25000);
  it("reconciles a dead worker/lock and crash intent after reopening without automatically dispatching", () => {
    const database = path(),
      { store, plan } = setup("synthetic", database),
      dead = spawnSync(process.execPath, ["-e", "process.exit(0)"], {
        windowsHide: true,
      });
    const job = claimJob(store, plan.id, "generation", launch(plan), dead.pid);
    store.sqlite
      .prepare("UPDATE experiment_jobs SET worker_pid=? WHERE id=?")
      .run(dead.pid, job.id);
    mkdirSync(resolve(root, "artifacts/locks"), { recursive: true });
    const lock = resolve(root, "artifacts/locks", `${plan.id}.lock`);
    writeFileSync(lock, JSON.stringify({ pid: dead.pid }));
    store.event(plan.id, "attempt-start", {
      runId: plan.runs[0].id,
      attemptId: uid(),
      request: requestFor(plan, plan.runs[0], "fixture"),
    });
    store.close();
    const next = new Store(database);
    reconcileJobs(next);
    expect(jobs(next)[0].status).toBe("interrupted");
    expect(existsSync(lock)).toBe(false);
    const s = researchSummary(next, plan);
    expect(s.attempts).toBe(1);
    expect(s.uncertain).toBe(1);
    expect(s.completed).toBe(0);
    expect(() => claimJob(next, plan.id, "generation", launch(plan))).toThrow(
      "Ungeklärte",
    );
    reconcileJobs(next);
    expect(researchSummary(next, plan).uncertain).toBe(1);
    next.close();
  });
});
