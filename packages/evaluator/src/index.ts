import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { resolve, join } from "node:path";
import ts from "typescript";
import { z } from "zod";
import {
  evaluationSchema,
  type Evaluation,
  type Task,
} from "@promptwerk/domain";
import { objectHash, sha256, canonical } from "@promptwerk/prompt-core";
import { root, uid } from "@promptwerk/storage";

export const imageRecordPath = resolve(root, "artifacts/evaluator-image.json");
const reportSchema = z
  .object({
    tests: z.number().int().nonnegative(),
    passed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    cancelled: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
    todo: z.number().int().nonnegative(),
    lineCoverage: z.number().min(0).max(1).nullable(),
    branchCoverage: z.number().min(0).max(1).nullable(),
  })
  .strict()
  .refine(
    (r) => r.passed + r.failed + r.cancelled + r.skipped + r.todo === r.tests,
    "Inconsistent test counts",
  );
const prohibited = new Set([
  "process",
  "globalThis",
  "global",
  "require",
  "module",
  "__filename",
  "__dirname",
  "eval",
  "Function",
  "WebAssembly",
  "fetch",
  "XMLHttpRequest",
  "Worker",
  "SharedArrayBuffer",
  "Atomics",
  "setInterval",
  "setTimeout",
  "setImmediate",
  "constructor",
  "__proto__",
  "prototype",
  "mock",
  "skip",
  "todo",
  "only",
]);
export function validateCode(code: string, group: "code" | "test") {
  if (Buffer.byteLength(code) > 200000) throw new Error("source_too_large");
  const file = ts.createSourceFile(
    "candidate.ts",
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const diagnostics = (
    file as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }
  ).parseDiagnostics;
  if (diagnostics.length) throw new Error("syntax_error");
  let solveExport = false,
    testImport = false;
  function visit(node: ts.Node) {
    if (ts.isIdentifier(node) && prohibited.has(node.text))
      throw new Error("prohibited_capability");
    // Ordinary string data and test names are not capability access. Keep
    // forbidden quoted/computed property names blocked, just like identifiers.
    if (
      ts.isStringLiteral(node) &&
      prohibited.has(node.text) &&
      ((ts.isElementAccessExpression(node.parent) &&
        node.parent.argumentExpression === node) ||
        ts.isComputedPropertyName(node.parent) ||
        ("name" in node.parent &&
          node.parent.name === node))
    )
      throw new Error("prohibited_capability");
    if (
      ts.isImportEqualsDeclaration(node) ||
      ts.isExportDeclaration(node) ||
      ts.isMetaProperty(node)
    )
      throw new Error("prohibited_module_access");
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    )
      throw new Error("dynamic_import");
    if (ts.isImportDeclaration(node)) {
      const name = ts.isStringLiteral(node.moduleSpecifier)
        ? node.moduleSpecifier.text
        : "";
      if (
        group === "code" ||
        !["node:test", "node:assert/strict", "./target.ts"].includes(name)
      )
        throw new Error("import_not_allowed");
      if (name === "node:test") {
        testImport = true;
        const bindings = node.importClause?.namedBindings;
        if (
          bindings &&
          (!ts.isNamedImports(bindings) ||
            bindings.elements.some(
              (e) => (e.propertyName ?? e.name).text !== "test",
            ))
        )
          throw new Error("test_import_not_allowed");
      }
    }
    if (
      ts.isFunctionDeclaration(node) &&
      node.name?.text === "solve" &&
      node.body &&
      node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) &&
      !node.modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)
    )
      solveExport = true;
    if (
      ts.isVariableStatement(node) &&
      node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) &&
      node.declarationList.declarations.some(
        (d) =>
          ts.isIdentifier(d.name) &&
          d.name.text === "solve" &&
          d.initializer &&
          (ts.isArrowFunction(d.initializer) ||
            ts.isFunctionExpression(d.initializer)),
      )
    )
      solveExport = true;
    ts.forEachChild(node, visit);
  }
  visit(file);
  if (group === "code" && !solveExport) throw new Error("missing_solve_export");
  if (group === "test" && !testImport) throw new Error("missing_test_import");
}
export function referenceCount(source: string) {
  const file = ts.createSourceFile(
    "reference.test.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  let count = 0;
  function visit(node: ts.Node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "test"
    )
      count++;
    ts.forEachChild(node, visit);
  }
  visit(file);
  // This MVP's fixed reference harness uses static top-level test(...) calls.
  // A future dynamic harness needs an explicitly frozen count, not this fallback.
  return count || null;
}
export function dockerAvailable() {
  const r = spawnSync("docker", ["info", "--format", "{{.ServerVersion}}"], {
    encoding: "utf8",
    timeout: 8000,
    windowsHide: true,
  });
  return {
    available: r.status === 0,
    version: r.status === 0 ? r.stdout.trim() : null,
  };
}
export function buildImage() {
  if (!dockerAvailable().available)
    throw new Error(
      "Docker Engine unavailable. Start Docker Desktop with Linux containers. Evaluation is blocked; no host fallback.",
    );
  const context = resolve(root, "packages/evaluator/container");
  const built = spawnSync(
    "docker",
    ["build", "--pull", "-t", "promptwerk-evaluator:local", context],
    {
      encoding: "utf8",
      timeout: 300000,
      maxBuffer: 2000000,
      windowsHide: true,
    },
  );
  if (built.status !== 0) throw new Error("Evaluator image build failed.");
  const inspect = spawnSync(
    "docker",
    ["image", "inspect", "promptwerk-evaluator:local", "--format", "{{.Id}}"],
    { encoding: "utf8", timeout: 10000, windowsHide: true },
  );
  const image = inspect.stdout.trim();
  if (!/^sha256:[a-f0-9]{64}$/.test(image))
    throw new Error("Missing immutable image ID");
  const harnessHash = objectHash(
    ["Dockerfile", "reporter.mjs"].map((f) =>
      sha256(readFileSync(resolve(context, f))),
    ),
  );
  mkdirSync(resolve(root, "artifacts"), { recursive: true });
  writeFileSync(
    imageRecordPath,
    canonical({ image, harnessHash, createdAt: new Date().toISOString() }),
  );
  return image;
}
export function containerArgs(name: string, image: string, directory: string) {
  return [
    "run",
    "--name",
    name,
    "--network",
    "none",
    "--user",
    "10001:10001",
    "--read-only",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges:true",
    "--pids-limit",
    "64",
    "--cpus",
    "1",
    "--memory",
    "256m",
    "--memory-swap",
    "256m",
    "--tmpfs",
    "/tmp:rw,noexec,nosuid,size=32m,mode=1777",
    "--ulimit",
    "nofile=128:128",
    "--mount",
    `type=bind,source=${join(directory, "target.ts")},target=/input/target.ts,readonly`,
    "--mount",
    `type=bind,source=${join(directory, "suite.test.ts")},target=/input/suite.test.ts,readonly`,
    image,
  ];
}
type SandboxResult = {
  status:
    | "ok"
    | "test_failure"
    | "timeout"
    | "resource_limit"
    | "infrastructure_failure";
  report: z.infer<typeof reportSchema> | null;
  stdout: string;
  stderr: string;
};
function sandbox(
  target: string,
  suite: string,
  image: string,
  base: string,
): SandboxResult {
  const dir = mkdtempSync(join(base, "case-"));
  writeFileSync(join(dir, "target.ts"), target, { mode: 0o444 });
  writeFileSync(join(dir, "suite.test.ts"), suite, { mode: 0o444 });
  const name = `promptwerk-${uid()}`;
  let result: SandboxResult;
  try {
    const r = spawnSync("docker", containerArgs(name, image, dir), {
      encoding: "utf8",
      timeout: 15000,
      maxBuffer: 200000,
      windowsHide: true,
    });
    if (r.error)
      result = {
        status:
          (r.error as NodeJS.ErrnoException).code === "ETIMEDOUT"
            ? "timeout"
            : "infrastructure_failure",
        report: null,
        stdout: r.stdout ?? "",
        stderr: r.stderr ?? "",
      };
    else if (r.status === 125 || r.status === 126 || r.status === 127)
      result = {
        status: "infrastructure_failure",
        report: null,
        stdout: r.stdout,
        stderr: r.stderr,
      };
    else if (r.status === 137) {
      const inspect = spawnSync(
        "docker",
        ["inspect", name, "--format", "{{.State.OOMKilled}}"],
        { encoding: "utf8", timeout: 5000, windowsHide: true },
      );
      result = {
        status:
          inspect.stdout.trim() === "true"
            ? "resource_limit"
            : "infrastructure_failure",
        report: null,
        stdout: r.stdout,
        stderr: r.stderr,
      };
    } else {
      let report: SandboxResult["report"] = null;
      try {
        report = reportSchema.parse(JSON.parse(r.stdout.trim()));
      } catch {}
      result = {
        status: report
          ? r.status === 0
            ? "ok"
            : "test_failure"
          : "infrastructure_failure",
        report,
        stdout: r.stdout,
        stderr: r.stderr,
      };
    }
    writeFileSync(join(dir, "execution.json"), canonical(result));
  } finally {
    // The Docker client can time out while the container is still alive.
    spawnSync("docker", ["kill", name], {
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
    });
    spawnSync("docker", ["rm", "-f", name], {
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
    });
  }
  return result;
}
export async function evaluate(task: Task, code: string): Promise<Evaluation> {
  const inputHash = objectHash({
    taskHash: objectHash(task),
    codeHash: sha256(code),
  });
  const plannedReferenceCount =
    task.group === "code" ? referenceCount(task.referenceTests) : null;
  const base: Evaluation = {
    taskId: task.id,
    group: task.group,
    status: "blocked",
    codeSuccess: null,
    suiteValid: null,
    passed: null,
    total: plannedReferenceCount,
    lineCoverage: null,
    branchCoverage: null,
    killed: null,
    mutants: null,
    mutationScore: null,
    missingReason: null,
    details: [],
    inputHash,
    image: "unavailable",
    createdAt: new Date().toISOString(),
  };
  if (!dockerAvailable().available)
    return evaluationSchema.parse({
      ...base,
      missingReason: "docker_unavailable_no_host_fallback",
    });
  if (!existsSync(imageRecordPath))
    return evaluationSchema.parse({
      ...base,
      missingReason: "build_evaluator_image_first",
    });
  const imageRecord = JSON.parse(readFileSync(imageRecordPath, "utf8"));
  const context = resolve(root, "packages/evaluator/container");
  if (
    imageRecord.harnessHash !==
      objectHash(
        ["Dockerfile", "reporter.mjs"].map((f) =>
          sha256(readFileSync(resolve(context, f))),
        ),
      ) ||
    !/^sha256:[a-f0-9]{64}$/.test(imageRecord.image)
  )
    return evaluationSchema.parse({
      ...base,
      missingReason: "evaluator_image_stale",
    });
  base.image = imageRecord.image;
  try {
    validateCode(code, task.group);
  } catch (e) {
    return evaluationSchema.parse({
      ...base,
      status: "failure",
      codeSuccess: task.group === "code" ? false : null,
      suiteValid: task.group === "test" ? false : null,
      passed: task.group === "code" ? 0 : null,
      missingReason: (e as Error).message,
    });
  }
  if (task.group === "code" && plannedReferenceCount === null)
    return evaluationSchema.parse({
      ...base,
      status: "blocked",
      missingReason: "reference_count_unknown",
    });
  const output = resolve(root, "artifacts/evaluations", uid());
  mkdirSync(output, { recursive: true });
  const target = task.group === "code" ? code : task.reference,
    suite = task.group === "code" ? task.referenceTests : code;
  const original = sandbox(target, suite, base.image, output),
    r = original.report;
  if (original.status === "infrastructure_failure")
    return evaluationSchema.parse({
      ...base,
      status: "infrastructure_failure",
      missingReason: "container_or_reporter_failure",
    });
  const valid =
    original.status === "ok" &&
    !!r &&
    r.tests > 0 &&
    r.passed === r.tests &&
    r.failed === 0 &&
    r.skipped === 0 &&
    r.todo === 0 &&
    r.cancelled === 0 &&
    (task.group !== "code" || r.tests === plannedReferenceCount);
  if (task.group === "code")
    return evaluationSchema.parse({
      ...base,
      status: valid ? "ok" : "failure",
      codeSuccess: valid,
      passed: r ? Math.min(r.passed, plannedReferenceCount!) : null,
      total: plannedReferenceCount,
      missingReason: valid
        ? null
        : ["timeout", "resource_limit"].includes(original.status)
          ? original.status
          : "reference_tests_failed",
    });
  if (!valid)
    return evaluationSchema.parse({
      ...base,
      status: "failure",
      suiteValid: false,
      passed: r?.passed ?? null,
      total: r?.tests ?? null,
      missingReason: ["timeout", "resource_limit"].includes(original.status)
        ? `suite_${original.status}`
        : "invalid_or_empty_suite",
    });
  let killed = 0,
    measurable = true;
  const details: Evaluation["details"] = [];
  for (const mutant of task.mutants) {
    const m = sandbox(mutant.code, code, base.image, output);
    const kill =
      m.status === "test_failure" &&
      !!m.report &&
      m.report.failed > 0 &&
      m.report.cancelled === 0;
    if (kill) killed++;
    if (
      ["infrastructure_failure", "timeout", "resource_limit"].includes(m.status)
    )
      measurable = false;
    details.push({
      id: mutant.id,
      status: kill ? "killed" : m.status === "ok" ? "survived" : m.status,
    });
  }
  return evaluationSchema.parse({
    ...base,
    status: "ok",
    suiteValid: true,
    passed: r!.passed,
    total: r!.tests,
    lineCoverage: r!.lineCoverage,
    branchCoverage: r!.branchCoverage,
    killed: measurable ? killed : null,
    mutants: task.mutants.length,
    mutationScore:
      measurable && task.mutants.length ? killed / task.mutants.length : null,
    missingReason: !measurable
      ? "mutant_timeout_or_infrastructure"
      : !task.mutants.length
        ? "no_included_mutants"
        : r!.lineCoverage === null
          ? "coverage_unavailable"
          : null,
    details,
  });
}
export function sandboxCheck() {
  if (!dockerAvailable().available || !existsSync(imageRecordPath))
    throw new Error("Docker/image unavailable; no host fallback");
  const image = JSON.parse(readFileSync(imageRecordPath, "utf8")).image;
  const parent = resolve(root, "artifacts/evaluations");
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, "probe-"));
  writeFileSync(join(dir, "target.ts"), "export const target = 1;");
  writeFileSync(join(dir, "suite.test.ts"), "// trusted boundary probe");
  const name = `promptwerk-${uid()}`,
    args = containerArgs(name, image, dir);
  args.splice(args.length - 1, 0, "--entrypoint", "node");
  const probe = `const fs=require('node:fs'),os=require('node:os');const denied={};for(const p of ['/input/target.ts','/harness/reporter.mjs','/forbidden']){try{fs.writeFileSync(p,'tampered');denied[p]=false;}catch{denied[p]=true;}}const status=fs.readFileSync('/proc/self/status','utf8');console.log(JSON.stringify({uid:process.getuid(),denied,network:Object.keys(os.networkInterfaces()),noNewPrivileges:/NoNewPrivs:\\s+1/.test(status),capsDropped:/CapEff:\\s+0000000000000000/.test(status),secretAbsent:process.env.MODEL_API_KEY===undefined}));`;
  try {
    const r = spawnSync("docker", [...args, "-e", probe], {
      encoding: "utf8",
      timeout: 15000,
      maxBuffer: 100000,
      windowsHide: true,
    });
    if (r.status !== 0) throw new Error("Sandbox probe failed");
    const result = JSON.parse(r.stdout);
    if (
      result.uid !== 10001 ||
      !Object.values(result.denied).every(Boolean) ||
      result.network.some((n: string) => n !== "lo") ||
      !result.noNewPrivileges ||
      !result.capsDropped ||
      !result.secretAbsent
    )
      throw new Error("Sandbox boundary mismatch");
    return { image, ...result };
  } finally {
    spawnSync("docker", ["rm", "-f", name], {
      timeout: 5000,
      windowsHide: true,
    });
  }
}
