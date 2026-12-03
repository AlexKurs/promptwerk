import { describe, it, expect } from "vitest";
import {
  createPlan,
  defaultConfig,
  savePlan,
  runPlan,
} from "@promptwerk/experiment";
import { Store } from "@promptwerk/storage";
import { analyze, stats, csv } from "@promptwerk/analysis";
import { evaluationSchema, type Evaluation } from "@promptwerk/domain";
import { demoTasks } from "../benchmarks/catalogue";
const env = {
  node: "fixture",
  platform: "fixture",
  commit: "fixture",
  lockfileHash: "fixture",
};
const base: Evaluation = {
  taskId: "demo-distance",
  group: "test",
  status: "failure",
  codeSuccess: null,
  suiteValid: false,
  passed: 0,
  total: 1,
  lineCoverage: null,
  branchCoverage: null,
  killed: null,
  mutants: null,
  mutationScore: null,
  missingReason: "invalid_suite",
  details: [],
  inputHash: "fixture",
  image: "fixture",
  createdAt: "2026-10-26T00:00:00.000Z",
};
describe("denominators and missing values", () => {
  it("does not turn missing evaluation into zero quality, mutation or a paired effect", () => {
    const p = createPlan(demoTasks, defaultConfig(), env),
      s = new Store(":memory:");
    savePlan(s, p);
    const a = analyze(p, s.events(p.id));
    expect(
      a.summaries.every(
        (x) =>
          x.rateOverPlanned === null &&
          x.mutationScore.mean === null &&
          x.quality.sd === null,
      ),
    ).toBe(true);
    expect(a.differences.every((d) => d.rateDifference === null)).toBe(true);
    expect(
      a.groups.find((g) => g.group === "test")!.excludedMutationTasks,
    ).toBe(1);
    s.close();
  });
  it("invalid suites count as failure but not zero Mutation Score", async () => {
    const p = createPlan(demoTasks, defaultConfig(), env),
      s = new Store(":memory:");
    savePlan(s, p);
    await runPlan(s, p.id);
    const runs = p.runs.filter((r) => r.taskId === "demo-distance");
    for (const run of runs) {
      const valid = run.condition === "B" && run.repetition === 1;
      const evaluation = evaluationSchema.parse({
        ...base,
        suiteValid: valid,
        status: valid ? "ok" : "failure",
        passed: valid ? 1 : 0,
        lineCoverage: valid ? 0.5 : null,
        killed: valid ? 1 : null,
        mutants: valid ? 2 : null,
        mutationScore: valid ? 0.5 : null,
        missingReason: valid ? null : "invalid_suite",
      });
      s.event(p.id, "evaluation", { runId: run.id, evaluation });
    }
    const a = analyze(p, s.events(p.id)),
      left = a.summaries.find(
        (x) => x.taskId === "demo-distance" && x.condition === "A",
      )!,
      right = a.summaries.find(
        (x) => x.taskId === "demo-distance" && x.condition === "B",
      )!;
    expect(left.executableRate).toBe(0);
    expect(left.mutationScore.mean).toBeNull();
    expect(left.mutationScore.n).toBe(0);
    expect(right.executableRate).toBe(1 / 3);
    expect(right.mutationScore.mean).toBe(0.5);
    expect(right.mutationScore.n).toBe(1);
    expect(right.quality.n).toBe(3);
    expect(
      a.differences.find((x) => x.taskId === "demo-distance")!
        .mutationDifference,
    ).toBeNull();
    s.close();
  });
  it("rejects invalid mutation denominator and scores for an invalid suite", () => {
    expect(() =>
      evaluationSchema.parse({ ...base, mutationScore: 0 }),
    ).toThrow();
    expect(() =>
      evaluationSchema.parse({
        ...base,
        status: "ok",
        suiteValid: true,
        killed: 2,
        mutants: 1,
        mutationScore: 1,
      }),
    ).toThrow();
  });
  it("SD needs two values and null is excluded", () => {
    expect(stats([null]).mean).toBeNull();
    expect(stats([1, null]).sd).toBeNull();
    expect(stats([0, 1, null]).n).toBe(2);
    expect(stats([0, 1]).sd).toBeCloseTo(Math.sqrt(0.5));
  });
  it("refuses events from a different experiment and escapes CSV formula cells", () => {
    const p = createPlan(demoTasks, defaultConfig(), env);
    expect(() =>
      analyze(p, [
        {
          id: "x",
          stream: "other",
          type: "plan",
          createdAt: "",
          hash: "",
          payload: {},
        },
      ]),
    ).toThrow("Mixed");
    expect(csv([{ a: null, b: 0, c: "=1+1" }])).toContain('"","0","\'=1+1"');
  });
});
