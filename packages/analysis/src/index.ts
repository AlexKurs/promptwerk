import { evaluationSchema, type Evaluation } from "@promptwerk/domain";
import type { Plan } from "@promptwerk/experiment";
import type { Event } from "@promptwerk/storage";
export function stats(values: (number | null)[]) {
  const valid = values.filter(
    (v): v is number => v !== null && Number.isFinite(v),
  );
  if (!valid.length)
    return { n: 0, mean: null, median: null, sd: null, range: null };
  const mean = valid.reduce((a, b) => a + b, 0) / valid.length,
    sorted = [...valid].sort((a, b) => a - b),
    n = valid.length;
  return {
    n,
    mean,
    median:
      n % 2
        ? sorted[Math.floor(n / 2)]
        : (sorted[n / 2 - 1] + sorted[n / 2]) / 2,
    sd:
      n < 2
        ? null
        : Math.sqrt(valid.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1)),
    range: Math.max(...valid) - Math.min(...valid),
  };
}
export function analyze(plan: Plan, events: Event[]) {
  if (events.some((e) => e.stream !== plan.id))
    throw new Error("Mixed experiment streams");
  const summaries = plan.tasks.flatMap((task) =>
    (["A", "B"] as const).map((condition) => {
      const runs = plan.runs.filter(
        (r) => r.taskId === task.id && r.condition === condition,
      );
      const received = runs.filter((r) =>
        events.some(
          (e) => e.type === "attempt-end" && e.payload.runId === r.id,
        ),
      );
      const evaluations = runs.map((r) => {
        const rows = events.filter(
          (e) => e.type === "evaluation" && e.payload.runId === r.id,
        );
        if (!rows.length) return null;
        return evaluationSchema.parse(rows.at(-1)!.payload.evaluation);
      });
      const usable = evaluations.filter(
        (e): e is Evaluation =>
          e !== null && ["ok", "failure"].includes(e.status),
      );
      const successes = usable.filter((e) => e.codeSuccess === true).length,
        valid = usable.filter((e) => e.suiteValid === true).length;
      const code = task.group === "code",
        metric = code ? "codeSuccess" : "executableRate";
      const quality = stats(
        evaluations.map((e) =>
          !e || !["ok", "failure"].includes(e.status)
            ? null
            : code
              ? e.codeSuccess === null
                ? null
                : Number(e.codeSuccess)
              : e.suiteValid === null
                ? null
                : Number(e.suiteValid),
        ),
      );
      const reasons: Record<string, number> = {};
      evaluations.forEach((e) => {
        const key = e?.missingReason ?? (e === null ? "not_evaluated" : null);
        if (key) reasons[key] = (reasons[key] ?? 0) + 1;
      });
      return {
        origin: plan.config.origin,
        taskId: task.id,
        group: task.group,
        condition,
        planned: runs.length,
        received: received.length,
        evaluated: usable.length,
        missingGeneration: runs.length - received.length,
        missingEvaluation: runs.length - usable.length,
        metric,
        successes: code ? successes : valid,
        rateOverPlanned: usable.length
          ? (code ? successes : valid) / runs.length
          : null,
        rateOverReceived:
          received.length && usable.length
            ? (code ? successes : valid) / received.length
            : null,
        quality,
        executableRate: code || !usable.length ? null : valid / runs.length,
        validSuites: code ? null : valid,
        referencePassRatio: stats(
          evaluations.map((e) =>
            code &&
            e &&
            ["ok", "failure"].includes(e.status) &&
            e.passed !== null &&
            e.total !== null &&
            e.total > 0
              ? e.passed / e.total
              : null,
          ),
        ),
        mutationScore: stats(
          evaluations.map((e) =>
            e?.suiteValid === true ? e.mutationScore : null,
          ),
        ),
        lineCoverage: stats(
          evaluations.map((e) =>
            e?.suiteValid === true ? e.lineCoverage : null,
          ),
        ),
        branchCoverage: stats(
          evaluations.map((e) =>
            e?.suiteValid === true ? e.branchCoverage : null,
          ),
        ),
        mutationDenominators: evaluations.map((e) =>
          e?.suiteValid === true ? e.mutants : null,
        ),
        missingReasons: reasons,
      };
    }),
  );
  const differences = plan.tasks.map((t) => {
    const a = summaries.find((s) => s.taskId === t.id && s.condition === "A")!,
      b = summaries.find((s) => s.taskId === t.id && s.condition === "B")!;
    return {
      taskId: t.id,
      group: t.group,
      rateDifference:
        a.rateOverPlanned !== null && b.rateOverPlanned !== null
          ? b.rateOverPlanned - a.rateOverPlanned
          : null,
      mutationDifference:
        a.mutationScore.mean !== null && b.mutationScore.mean !== null
          ? b.mutationScore.mean - a.mutationScore.mean
          : null,
      coverageDifference:
        a.lineCoverage.mean !== null && b.lineCoverage.mean !== null
          ? b.lineCoverage.mean - a.lineCoverage.mean
          : null,
      aValid: a.validSuites,
      bValid: b.validSuites,
      missingEvaluation: a.missingEvaluation + b.missingEvaluation,
    };
  });
  const groups = (["code", "test"] as const).map((group) => {
    const rows = differences.filter((d) => d.group === group);
    return {
      group,
      tasks: rows.length,
      rateDifference: stats(rows.map((d) => d.rateDifference)),
      mutationDifference: stats(rows.map((d) => d.mutationDifference)),
      excludedMutationTasks: rows.filter((d) => d.mutationDifference === null)
        .length,
      unequalValidity: rows.filter((d) => d.aValid !== d.bValid).length,
    };
  });
  const attempts = events.filter((e) => e.type === "attempt-start").length;
  const ends = events.filter((e) => e.type === "attempt-end");
  return {
    origin: plan.config.origin,
    unit: "task",
    summaries,
    differences,
    groups,
    attempts,
    uncertain: events.filter((e) => e.type === "attempt-uncertain").length,
    usage: {
      providerInput: stats(
        ends.map((e) => e.payload.result.usage?.input ?? null),
      ),
      providerOutput: stats(
        ends.map((e) => e.payload.result.usage?.output ?? null),
      ),
      cost: stats(ends.map((e) => e.payload.result.cost ?? null)),
      latency: stats(ends.map((e) => e.payload.result.latencyMs ?? null)),
    },
    warning:
      "Descriptive only. Missing measurements are NA. rateOverPlanned counts confirmed successes over all planned runs and must be read with missingGeneration/missingEvaluation. Synthetic fixtures are not study results.",
  };
}
export function csv(rows: Record<string, unknown>[]) {
  if (!rows.length) return "";
  const keys = Object.keys(rows[0]),
    cell = (v: unknown) => {
      let text =
        v === null || v === undefined
          ? ""
          : typeof v === "object"
            ? JSON.stringify(v)
            : String(v);
      if (/^[=+@-]/.test(text) && typeof v === "string") text = "'" + text;
      return '"' + text.replace(/"/g, '""') + '"';
    };
  return (
    [
      keys.map(cell).join(","),
      ...rows.map((r) => keys.map((k) => cell(r[k])).join(",")),
    ].join("\n") + "\n"
  );
}
