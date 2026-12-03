import { describe, it, expect } from "vitest";
import { Store } from "@promptwerk/storage";
import {
  createPlan,
  defaultConfig,
  savePlan,
  runPlan,
  requestFor,
  validatePlan,
} from "@promptwerk/experiment";
import { MockAdapter, TransportError } from "@promptwerk/model-adapter";
import { mainCandidates } from "./protocol-fixtures";
import { demoTasks } from "../benchmarks/catalogue";
const environment = {
  node: "fixture",
  platform: "fixture",
  commit: "fixture",
  lockfileHash: "fixture",
};
function setup() {
  const store = new Store(":memory:"),
    plan = createPlan(demoTasks, defaultConfig(), environment);
  savePlan(store, plan);
  return { store, plan };
}
describe("experimental control", () => {
  it("seeded plan preserves A/B blocks and 120 planned main generations", () => {
    const c = defaultConfig("main"),
      a = createPlan(mainCandidates, c, environment),
      b = createPlan(mainCandidates, c, environment);
    expect(a.runs).toEqual(b.runs);
    expect(a.runs).toHaveLength(120);
    for (let i = 0; i < a.runs.length; i += 2) {
      expect(a.runs[i].taskId).toBe(a.runs[i + 1].taskId);
      expect(a.runs[i].repetition).toBe(a.runs[i + 1].repetition);
      expect(a.runs[i].condition).not.toBe(a.runs[i + 1].condition);
    }
    expect(() => validatePlan({ ...a, runs: a.runs.slice(1) })).toThrow();
  });
  it("rejects mixed origins and keeps hidden evaluation data out of messages", () => {
    expect(() =>
      createPlan(mainCandidates, defaultConfig(), environment),
    ).toThrow();
    const { store, plan } = setup();
    for (const r of plan.runs) {
      const request = requestFor(plan, r, "id"),
        task = plan.tasks.find((t) => t.id === r.taskId)!,
        visible = request.messages.map((m) => m.content).join("\n");
      expect(visible).toContain(task.specification);
      expect(visible).not.toContain(task.referenceTests);
      for (const m of task.mutants) {
        expect(visible).not.toContain(m.witness);
        expect(visible).not.toContain(m.code);
      }
      if (task.group === "test") expect(visible).toContain(task.reference);
      expect(Object.keys(request)).not.toContain("reference");
    }
    store.close();
  });
  it("resume does not regenerate saved responses, including extraction failures", async () => {
    const { store, plan } = setup();
    const adapter = new MockAdapter(
      Object.fromEntries(
        demoTasks.map((t) => [t.id, "```ts\nx\n```\n```ts\ny\n```"]),
      ),
    );
    expect((await runPlan(store, plan.id, { limit: 2, adapter })).sent).toBe(2);
    expect((await runPlan(store, plan.id, { adapter })).sent).toBe(10);
    expect((await runPlan(store, plan.id, { adapter })).sent).toBe(0);
    expect(
      store.events(plan.id).filter((e) => e.type === "attempt-start"),
    ).toHaveLength(12);
    expect(
      store
        .events(plan.id)
        .filter((e) => e.type === "attempt-end")
        .every((e) => e.payload.extractionError),
    ).toBe(true);
    store.close();
  });
  it("crashed intent becomes uncertain and is never resent", async () => {
    const { store, plan } = setup();
    store.event(plan.id, "attempt-start", {
      runId: plan.runs[0].id,
      attemptId: "interrupted",
    });
    await runPlan(store, plan.id);
    expect(
      store.events(plan.id).filter((e) => e.type === "attempt-uncertain"),
    ).toHaveLength(1);
    expect(
      store.events(plan.id).filter((e) => e.type === "attempt-start"),
    ).toHaveLength(12);
    await runPlan(store, plan.id);
    expect(
      store.events(plan.id).filter((e) => e.type === "attempt-uncertain"),
    ).toHaveLength(1);
    store.close();
  });
  it("never retries ambiguous transport errors and never logs secret exception text", async () => {
    const { store, plan } = setup();
    const adapter = {
      provider: "mock",
      generate: async () => {
        throw new TransportError("uncertain", "secret-api-key");
      },
    };
    await runPlan(store, plan.id, { adapter, limit: 1 });
    await runPlan(store, plan.id, {
      adapter,
      limit: 0,
      retryDefiniteFailures: true,
    });
    const events = store.events(plan.id);
    expect(events.filter((e) => e.type === "attempt-start")).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain("secret-api-key");
    store.close();
  });
  it("definite transport retry is explicit, append-only and counts toward attempt guard", async () => {
    const { store, plan } = setup();
    const adapter = {
      provider: "mock",
      generate: async () => {
        throw new TransportError("definite_failure", "safe failure");
      },
    };
    await runPlan(store, plan.id, { adapter, limit: 1 });
    await runPlan(store, plan.id, { limit: 1, retryDefiniteFailures: true });
    const events = store.events(plan.id);
    expect(events.filter((e) => e.type === "attempt-start")).toHaveLength(2);
    expect(events.some((e) => e.payload.category === "retry")).toBe(true);
    store.close();
  });
  it("budget attempts guard stops before another request", async () => {
    const store = new Store(":memory:"),
      config = defaultConfig();
    config.maxAttempts = 1;
    const p = createPlan(demoTasks, config, environment);
    savePlan(store, p);
    await runPlan(store, p.id);
    await runPlan(store, p.id);
    expect(
      store.events(p.id).filter((e) => e.type === "attempt-start"),
    ).toHaveLength(1);
    expect(store.events(p.id).some((e) => e.type === "budget-stop")).toBe(true);
    store.close();
  });
  it("main plan never sends a mock or real request", async () => {
    const s = new Store(":memory:"),
      p = createPlan(mainCandidates, defaultConfig("main"), environment);
    savePlan(s, p);
    await expect(runPlan(s, p.id)).rejects.toThrow("blocked");
    expect(
      s.events(p.id).filter((e) => e.type === "attempt-start"),
    ).toHaveLength(0);
    s.close();
  });
});
