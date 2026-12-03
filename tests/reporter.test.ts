import { it, expect } from "vitest";
import reporter from "../packages/evaluator/container/reporter.mjs";
async function result(events: any[]) {
  async function* stream() {
    yield* events;
  }
  let text = "";
  for await (const chunk of reporter(stream())) text += chunk;
  return JSON.parse(text);
}
const summary = {
  type: "test:summary",
  data: {
    counts: {
      tests: 1,
      passed: 1,
      failed: 0,
      cancelled: 0,
      skipped: 0,
      todo: 0,
    },
  },
};
it("file-wrapper success is not a nonempty generated suite", async () => {
  const r = await result([
    {
      type: "test:pass",
      data: { name: "/input/suite.test.ts", details: { type: "test" } },
    },
    summary,
  ]);
  expect(r.tests).toBe(0);
  expect(r.passed).toBe(0);
});
it("actual test events and target-only coverage produce measurements", async () => {
  const r = await result([
    {
      type: "test:pass",
      data: { name: "actual assertion", details: { type: "test" } },
    },
    summary,
    {
      type: "test:coverage",
      data: {
        summary: {
          files: [
            {
              path: "/input/target.ts",
              totalLineCount: 4,
              coveredLineCount: 3,
              totalBranchCount: 0,
              coveredBranchCount: 0,
            },
            {
              path: "/harness/reporter.mjs",
              totalLineCount: 5,
              coveredLineCount: 5,
            },
          ],
        },
      },
    },
  ]);
  expect(r.tests).toBe(1);
  expect(r.lineCoverage).toBe(0.75);
  expect(r.branchCoverage).toBeNull();
});
