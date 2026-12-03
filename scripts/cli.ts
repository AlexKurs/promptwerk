import { parseArgs } from "node:util";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  unlinkSync,
} from "node:fs";
import { resolve, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { idSchema, evaluationSchema } from "@promptwerk/domain";
import { Store, root } from "@promptwerk/storage";
import { ProductRepository } from "@promptwerk/product";
import { assertEvaluationSnapshot } from "@promptwerk/research/evaluation";
import { CredentialVault } from "@promptwerk/credentials";
import {
  createPlan,
  defaultConfig,
  savePlan,
  runPlan,
  loadPlan,
  readiness,
  acquireExperimentLock,
} from "@promptwerk/experiment";
import { analyze } from "@promptwerk/analysis";
import {
  evaluate,
  buildImage,
  dockerAvailable,
  validateCode,
  sandboxCheck,
} from "@promptwerk/evaluator";
import { objectHash } from "@promptwerk/prompt-core";
import {
  mainCandidates,
  pilotCandidates,
  demoTasks,
} from "../benchmarks/catalogue";
import {
  environment,
  exportExperiment,
  exportThesis,
  exportReproducibility,
  analyzeExport,
} from "./evidence";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    id: { type: "string" },
    origin: { type: "string" },
    seed: { type: "string" },
    limit: { type: "string" },
    "retry-definite": { type: "boolean" },
    "confirm-dead-process": { type: "boolean" },
    "retry-evaluation": { type: "boolean" },
  },
});
const command = positionals[0] ?? "help";
async function main() {
  // Saved-export analysis must not create or migrate a working database.
  if (command === "analyze-export") {
    console.log(
      JSON.stringify(
        analyzeExport(idSchema.parse(values.id), values.origin ?? "synthetic"),
        null,
        2,
      ),
    );
    return;
  }
  const store = new Store();
  try {
    switch (command) {
      case "doctor": {
        let npm = "unavailable";
        const npmCli =
          process.env.npm_execpath ??
          resolve(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
        try {
          if (existsSync(npmCli))
            npm = execFileSync(process.execPath, [npmCli, "--version"], {
              encoding: "utf8",
              windowsHide: true,
              stdio: ["ignore", "pipe", "pipe"],
            }).trim();
        } catch {}
        const actualVersions = Object.fromEntries(
          [
            "next",
            "react",
            "drizzle-orm",
            "better-sqlite3",
            "zod",
            "vitest",
            "typescript",
          ].map((name) => [
            name,
            JSON.parse(
              readFileSync(
                resolve(root, "node_modules", name, "package.json"),
                "utf8",
              ),
            ).version,
          ]),
        );
        console.log(
          JSON.stringify(
            {
              node: process.version,
              nodeSupported: Number(process.versions.node.split(".")[0]) === 24,
              npm,
              actualVersions,
              database: store.sqlite.pragma("integrity_check", {
                simple: true,
              }),
              sqlite: store.sqlite
                .prepare("SELECT sqlite_version() AS version")
                .get(),
              migration: (
                store.sqlite
                  .prepare(
                    "SELECT max(version) AS version FROM schema_migrations",
                  )
                  .get() as { version: number }
              ).version,
              docker: dockerAvailable(),
              provider:
                process.env.MODEL_PROVIDER === "mock" ||
                !process.env.MODEL_PROVIDER
                  ? "mock"
                  : "unapproved-provider",
              supportedProductProviders: ["mock", "openai"],
              researchRealProviderEnabled: store
                .events()
                .filter((e) => e.type === "plan")
                .some((e) => {
                  const p = loadPlan(store, e.stream);
                  return (
                    p.config.provider === "openai" &&
                    readiness(p, store.events(e.stream)).ready
                  );
                }),
              supportedResearchProviders: ["mock", "openai"],
              researchDispatchRequiresFreshApproval: true,
              modelSettingsConfigured:
                new ProductRepository(store).settings().provider === "openai",
              credentialsConfigured: new CredentialVault().status().configured,
              credentialsUnlocked: false,
              secretValuesPrinted: false,
              mainExperimentRun: store
                .events()
                .some(
                  (e) =>
                    e.type === "attempt-start" &&
                    loadPlan(store, e.stream).config.origin === "main",
                ),
            },
            null,
            2,
          ),
        );
        break;
      }
      case "plan": {
        const origin = values.origin ?? "synthetic";
        if (!["synthetic", "pilot", "main"].includes(origin))
          throw new Error("origin must be synthetic, pilot or main");
        if (origin !== "synthetic")
          throw new Error("This distribution includes only synthetic demo tasks.");
        const config = defaultConfig(origin);
        if (values.seed) config.seed = Number(values.seed);
        const plan = createPlan(
          demoTasks,
          config,
          environment(),
        );
        savePlan(store, plan);
        console.log(
          JSON.stringify(
            {
              id: plan.id,
              ...readiness(plan),
              export: exportExperiment(store, plan.id),
            },
            null,
            2,
          ),
        );
        break;
      }
      case "list":
        console.log(
          JSON.stringify(
            store
              .events()
              .filter((e) => e.type === "plan")
              .map((e) => ({
                id: e.stream,
                ...readiness(loadPlan(store, e.stream), store.events(e.stream)),
              })),
            null,
            2,
          ),
        );
        break;
      case "run":
      case "resume": {
        const id = idSchema.parse(values.id);
        if (
          values.limit !== undefined &&
          (!Number.isInteger(Number(values.limit)) || Number(values.limit) < 0)
        )
          throw new Error("limit must be a nonnegative integer");
        console.log(
          JSON.stringify(
            await runPlan(store, id, {
              limit:
                values.limit === undefined ? undefined : Number(values.limit),
              retryDefiniteFailures: values["retry-definite"],
            }),
            null,
            2,
          ),
        );
        break;
      }
      case "unlock": {
        const id = idSchema.parse(values.id),
          path = resolve(root, "artifacts/locks", `${id}.lock`);
        if (!values["confirm-dead-process"])
          throw new Error(
            "Inspect recorded PID and confirm the old runner is dead with --confirm-dead-process.",
          );
        const lock = JSON.parse(readFileSync(path, "utf8"));
        let alive = true;
        try {
          process.kill(lock.pid, 0);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "ESRCH") alive = false;
        }
        if (alive)
          throw new Error(
            "Recorded process is still alive or cannot be checked. Refusing unlock.",
          );
        unlinkSync(path);
        store.event(id, "deviation", {
          reason: "Explicit stale lock removal",
          oldProcess: lock.pid,
        });
        console.log(
          "Unlocked; unfinished requests will become uncertain, not resent.",
        );
        break;
      }
      case "build-image":
        console.log(buildImage());
        break;
      case "sandbox-check": {
        const result = sandboxCheck();
        mkdirSync(resolve(root, "artifacts/verification"), { recursive: true });
        writeFileSync(
          resolve(root, `artifacts/verification/sandbox-${Date.now()}.json`),
          JSON.stringify(result, null, 2),
        );
        console.log(JSON.stringify(result, null, 2));
        break;
      }
      case "regression-check": {
        const code = demoTasks[0],
          test = demoTasks[1];
        const cases = [
          {
            name: "syntax",
            task: code,
            source: "export function solve( {",
            expected: "failure",
          },
          {
            name: "runtime",
            task: code,
            source:
              'export function solve(input: number): number { throw new Error("fixture"); }',
            expected: "failure",
          },
          {
            name: "timeout",
            task: code,
            source:
              "export function solve(input: number): number { while(true){} }",
            expected: "failure",
          },
          {
            name: "filesystem-import",
            task: code,
            source:
              "import fs from 'node:fs'; export function solve(input: number) {return input;}",
            expected: "failure",
          },
          {
            name: "failing-suite",
            task: test,
            source:
              "import test from 'node:test'; import assert from 'node:assert/strict'; import {solve} from './target.ts'; test('wrong',()=>assert.equal(solve(-3),-3));",
            expected: "failure",
          },
          {
            name: "empty-forged-output",
            task: test,
            source:
              "import test from 'node:test'; console.log('{\"tests\":100,\"passed\":100}');",
            expected: "failure",
          },
        ];
        const results = [];
        for (const c of cases) {
          const e = await evaluate(c.task, c.source);
          results.push({
            fixture: c.name,
            expected: c.expected,
            evaluation: e,
          });
        }
        const failures = results.filter(
          (r) =>
            r.evaluation.status !== r.expected ||
            (r.evaluation.mutationScore !== null &&
              r.evaluation.suiteValid !== true),
        );
        mkdirSync(resolve(root, "artifacts/verification"), { recursive: true });
        writeFileSync(
          resolve(root, `artifacts/verification/regression-${Date.now()}.json`),
          JSON.stringify(results, null, 2),
        );
        console.log(
          JSON.stringify(
            { checks: results.length, failures: failures.length },
            null,
            2,
          ),
        );
        if (failures.length) process.exitCode = 2;
        break;
      }
      case "evaluate": {
        const id = idSchema.parse(values.id),
          plan = loadPlan(store, id);
        assertEvaluationSnapshot(plan, store.events(id));
        const release = acquireExperimentLock(id);
        try {
          let count = 0,
            blocked = false;
          for (const run of plan.runs) {
            const events = store.events(id),
              end = events.find(
                (e) => e.type === "attempt-end" && e.payload.runId === run.id,
              ),
              old = events
                .filter(
                  (e) => e.type === "evaluation" && e.payload.runId === run.id,
                )
                .at(-1);
            if (!end) continue;
            if (old && !values["retry-evaluation"]) continue;
            if (
              old &&
              ["ok", "failure"].includes(old.payload.evaluation.status)
            )
              throw new Error(
                "Substantive reevaluation needs an explicit deviation and consistent A/B protocol; not silently replaced.",
              );
            const task = plan.tasks.find((t) => t.id === run.taskId)!;
            const evaluation = end.payload.extracted
              ? await evaluate(task, end.payload.extracted.code)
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
                  missingReason: "extraction_failed",
                  details: [],
                  inputHash: objectHash(end.payload),
                  image: "not-executed",
                  createdAt: new Date().toISOString(),
                });
            store.event(id, "evaluation", {
              runId: run.id,
              attemptId: end.payload.attemptId,
              evaluation,
              reassessmentOf: old?.id ?? null,
            });
            count++;
            if (evaluation.status === "blocked") blocked = true;
          }
          console.log(
            JSON.stringify(
              { evaluated: count, blocked, noHostFallback: true },
              null,
              2,
            ),
          );
          if (blocked) process.exitCode = 2;
        } finally {
          release();
        }
        break;
      }
      case "analyze": {
        const id = idSchema.parse(values.id);
        console.log(
          JSON.stringify(
            analyze(loadPlan(store, id), store.events(id)),
            null,
            2,
          ),
        );
        break;
      }
      case "analyze-export":
        console.log(
          JSON.stringify(
            analyzeExport(
              idSchema.parse(values.id),
              values.origin ?? "synthetic",
            ),
            null,
            2,
          ),
        );
        break;
      case "export":
        console.log(exportExperiment(store, idSchema.parse(values.id)));
        break;
      case "export-thesis":
        console.log(exportThesis(store));
        break;
      case "export-source":
      case "reproducibility":
        console.log(exportReproducibility(store));
        break;
      case "benchmark-prepare": {
        for (const [folder, tasks] of [
          ["main", mainCandidates],
          ["pilot", pilotCandidates],
          ["demo", demoTasks],
        ] as const) {
          mkdirSync(resolve(root, "benchmarks", folder), { recursive: true });
          for (const t of tasks)
            writeFileSync(
              resolve(root, "benchmarks", folder, `${t.id}.json`),
              JSON.stringify(t, null, 2) + "\n",
            );
        }
        console.log(
          "20 main candidates, 2 separate pilot candidates, 2 synthetic demos written. All human approvals pending.",
        );
        break;
      }
      case "benchmark-check": {
        const results = [];
        for (const task of [
          ...mainCandidates,
          ...pilotCandidates,
          ...demoTasks,
        ]) {
          validateCode(task.reference, "code");
          validateCode(task.referenceTests, "test");
          for (const m of task.mutants) {
            validateCode(m.code, "code");
            validateCode(m.witness, "test");
            if (m.code === task.reference)
              throw new Error(`Unchanged mutant ${task.id}/${m.id}`);
          }
          results.push({
            taskId: task.id,
            staticSelfCheck: "passed",
            runtimeSelfCheck: "not_run",
            independentReview: "pending",
          });
        }
        mkdirSync(resolve(root, "artifacts/verification"), { recursive: true });
        writeFileSync(
          resolve(root, "artifacts/verification/benchmark-static.json"),
          JSON.stringify(results, null, 2),
        );
        console.log(
          JSON.stringify(
            {
              checked: results.length,
              mainCandidates: mainCandidates.length,
              runtime:
                "not run by static check; use fixture-check and benchmark-evaluate",
              humanApproval: "pending",
            },
            null,
            2,
          ),
        );
        break;
      }
      case "fixture-check":
      case "benchmark-evaluate": {
        const results = [];
        const tasks =
          command === "fixture-check"
            ? demoTasks
            : [...mainCandidates, ...pilotCandidates];
        for (const task of tasks) {
          const positive = await evaluate(
            task,
            task.group === "code" ? task.reference : task.referenceTests,
          );
          results.push({
            taskId: task.id,
            fixture: "correct",
            evaluation: positive,
            expected: true,
          });
          if (positive.status === "blocked") {
            process.exitCode = 2;
            break;
          }
          if (task.group === "code") {
            results.push({
              taskId: task.id,
              fixture: "wrong",
              evaluation: await evaluate(task, task.mutants[0].code),
              expected: false,
            });
            for (const m of task.mutants) {
              const witnessTask = { ...task, referenceTests: m.witness };
              const original = await evaluate(witnessTask, task.reference),
                mutated = await evaluate(witnessTask, m.code);
              results.push({
                taskId: task.id,
                fixture: `witness-${m.id}`,
                original,
                mutated,
                independentReview: "pending",
              });
            }
          } else {
            results.push({
              taskId: task.id,
              fixture: "empty-suite",
              evaluation: await evaluate(task, "import test from 'node:test';"),
              expected: false,
            });
            for (const m of task.mutants) {
              const witnessTask = {
                ...task,
                group: "code" as const,
                referenceTests: m.witness,
              };
              results.push({
                taskId: task.id,
                fixture: `witness-${m.id}`,
                original: await evaluate(witnessTask, task.reference),
                mutated: await evaluate(witnessTask, m.code),
                independentReview: "pending",
              });
            }
          }
        }
        mkdirSync(resolve(root, "artifacts/verification"), { recursive: true });
        writeFileSync(
          resolve(root, `artifacts/verification/${command}-${Date.now()}.json`),
          JSON.stringify(results, null, 2),
        );
        writeFileSync(
          resolve(root, `artifacts/verification/${command}.json`),
          JSON.stringify(results, null, 2),
        );
        const failures = results.filter((r: any) =>
          r.evaluation
            ? r.evaluation.status === "infrastructure_failure" ||
              r.evaluation.status === "blocked" ||
              (r.evaluation.group === "code"
                ? r.evaluation.codeSuccess
                : r.evaluation.suiteValid) !== r.expected
            : r.original.codeSuccess !== true ||
              r.mutated.codeSuccess !== false,
        );
        console.log(
          JSON.stringify(
            {
              checks: results.length,
              failures: failures.length,
              independentReview: "pending",
            },
            null,
            2,
          ),
        );
        if (failures.length) process.exitCode = 2;
        break;
      }
      default:
        console.log(
          "Commands: doctor | plan [--origin synthetic|pilot|main] [--seed INTEGER] | list | run/resume --id ID [--limit N] [--retry-definite] | build-image | evaluate --id ID [--retry-evaluation] | analyze --id ID | analyze-export --origin synthetic|pilot|main --id EXPORT-ID | export --id PLAN-ID | benchmark-prepare | benchmark-check | fixture-check | benchmark-evaluate | export-source | reproducibility | unlock --id ID --confirm-dead-process",
        );
    }
  } finally {
    store.close();
  }
}
main().catch((error) => {
  const message = error instanceof Error ? error.message : "Unknown failure";
  console.error(message.replaceAll(root, "<workspace>"));
  process.exitCode = 1;
});
