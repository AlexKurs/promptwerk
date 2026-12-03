import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  statSync,
  copyFileSync,
  existsSync,
  lstatSync,
} from "node:fs";
import { resolve, join, relative, sep } from "node:path";
import { execFileSync } from "node:child_process";
import { root, uid, Store } from "@promptwerk/storage";
import { sha256, canonical, objectHash } from "@promptwerk/prompt-core";
import { loadPlan, requestFor } from "@promptwerk/experiment";
import { analyze, csv } from "@promptwerk/analysis";
import { idSchema, originSchema, evaluationSchema } from "@promptwerk/domain";
import { validatePlan } from "@promptwerk/experiment";
import type { Event } from "@promptwerk/storage";
import { sourceFingerprint } from "@promptwerk/research/source";

export function environment() {
  let commit = "uncommitted";
  try {
    commit = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
    }).trim();
    if (
      execFileSync("git", ["status", "--porcelain"], {
        cwd: root,
        encoding: "utf8",
        windowsHide: true,
      }).trim()
    )
      commit += "-dirty";
  } catch {}
  return {
    node: process.version,
    platform: process.platform,
    commit,
    lockfileHash: sha256(readFileSync(resolve(root, "package-lock.json"))),
    sourceHash: sourceFingerprint(),
  };
}
export function files(dir: string): string[] {
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path) : [path];
    });
}
export function manifest(dir: string, meta: Record<string, unknown>) {
  const entries = files(dir)
    .filter((f) => relative(dir, f) !== "manifest.json")
    .map((path) => ({
      path: relative(dir, path).replaceAll("\\", "/"),
      bytes: statSync(path).size,
      sha256: sha256(readFileSync(path)),
    }));
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify({ schemaVersion: 1, ...meta, files: entries }, null, 2),
  );
  return entries;
}
export function exportExperiment(store: Store, id: string) {
  const plan = loadPlan(store, id),
    allEvents = store.events(id),
    events = allEvents.filter(
      (e) => !["research-review", "research-freeze"].includes(e.type),
    ),
    dir = resolve(root, "artifacts/exports", plan.config.origin, uid());
  mkdirSync(dir, { recursive: true });
  const write = (name: string, value: unknown) =>
    writeFileSync(
      join(dir, name),
      typeof value === "string" ? value : JSON.stringify(value, null, 2),
    );
  const jsonl = (name: string, rows: unknown[]) =>
    write(name, rows.map(canonical).join("\n") + (rows.length ? "\n" : ""));
  const report = analyze(plan, events);
  write("plan.json", plan);
  write("config.json", plan.config);
  write("environment.json", plan.environment);
  write("tasks.json", plan.tasks);
  write(
    "randomization.json",
    plan.runs.map((r, i) => ({ ...r, order: i + 1 })),
  );
  jsonl(
    "review_evidence.jsonl",
    allEvents
      .filter((e) => e.type === "research-review")
      .map((e) => ({
        id: e.id,
        createdAt: e.createdAt,
        originalEventHash: e.hash,
        kind: e.payload.kind,
        taskId: e.payload.taskId,
        planHash: e.payload.planHash,
        taskHash: e.payload.taskHash,
        pairHash: e.payload.pairHash,
        approved: e.payload.approved,
        explicitHumanReview: e.payload.explicitHumanReview,
        checks: e.payload.checks,
        reviewIdentityAndNoteExcluded: true,
      })),
  );
  const frozen = allEvents.find((e) => e.type === "research-freeze");
  if (frozen) {
    const { reviewerAlias, ...publicFreeze } = frozen.payload;
    write("freeze.json", {
      id: frozen.id,
      createdAt: frozen.createdAt,
      originalEventHash: frozen.hash,
      payload: publicFreeze,
      reviewIdentityExcluded: true,
    });
  }
  jsonl(
    "attempts.jsonl",
    events.filter((e) => e.type.startsWith("attempt-")),
  );
  jsonl(
    "evaluations.jsonl",
    events.filter((e) => e.type === "evaluation"),
  );
  jsonl("events.jsonl", events);
  jsonl(
    "deviations.jsonl",
    events.filter((e) =>
      [
        "attempt-error",
        "attempt-uncertain",
        "budget-stop",
        "deviation",
      ].includes(e.type),
    ),
  );
  for (const folder of ["raw", "extracted", "prompts"])
    mkdirSync(join(dir, folder));
  const runs = plan.runs.map((run) => {
    const ends = events.filter(
      (e) => e.type === "attempt-end" && e.payload.runId === run.id,
    );
    if (ends.length > 1)
      throw new Error("Multiple responses violate selection policy");
    const end = ends[0],
      evals = events.filter(
        (e) => e.type === "evaluation" && e.payload.runId === run.id,
      ),
      evaluation = evals.at(-1)?.payload.evaluation ?? null;
    const pair = plan.pairs.find((p) => p.taskId === run.taskId)!.pair,
      prompt = run.condition === "A" ? pair.a : pair.b;
    const promptPath = `prompts/${run.id}.txt`;
    write(promptPath, prompt);
    let rawPath: string | null = null,
      extractedPath: string | null = null;
    if (end) {
      if (sha256(end.payload.result.rawResponse) !== end.payload.rawHash)
        throw new Error("Raw hash mismatch");
      rawPath = `raw/${end.payload.attemptId}.json`;
      write(rawPath, end.payload.result.rawResponse);
      if (end.payload.extracted) {
        if (sha256(end.payload.extracted.code) !== end.payload.extracted.hash)
          throw new Error("Extracted hash mismatch");
        extractedPath = `extracted/${end.payload.attemptId}.ts`;
        write(extractedPath, end.payload.extracted.code);
      }
    }
    return {
      ...run,
      origin: plan.config.origin,
      group: plan.tasks.find((t) => t.id === run.taskId)!.group,
      attemptId: end?.payload.attemptId ?? null,
      status: end
        ? end.payload.extractionError
          ? "extraction_failed"
          : (evaluation?.status ?? "extracted")
        : "not_received",
      promptPath,
      rawPath,
      rawHash: end?.payload.rawHash ?? null,
      extractedPath,
      extractedHash: end?.payload.extracted?.hash ?? null,
      evaluation,
      usage: end?.payload.result.usage ?? null,
      localInputEstimate:
        events.find(
          (e) => e.type === "attempt-start" && e.payload.runId === run.id,
        )?.payload.inputEstimate ?? null,
      usageMissingReason: end?.payload.result.usage
        ? null
        : "provider_usage_unavailable_mock",
      localOutputEstimate: end?.payload.outputEstimate ?? null,
      model: plan.config.model,
      tariff: plan.config.tariff,
      cost: end?.payload.result.cost ?? null,
      latencyMs: end?.payload.result.latencyMs ?? null,
      missing_reason: end ? null : "generation_missing",
      configHash: objectHash(plan.config),
    };
  });
  jsonl("runs.jsonl", runs);
  write("analysis.json", report);
  write("task_summary.csv", csv(report.summaries));
  write("paired_summary.csv", csv(report.differences));
  write(
    "metrics_dictionary.md",
    "# Metrics\n\nUnit: task; three repeats are not independent tasks. null/empty CSV = NA, never zero imputation.\nrateOverPlanned = confirmed successes / all planned runs (NA if no usable evaluation); read missingGeneration and missingEvaluation. rateOverReceived uses received responses. quality.n counts evaluated repeats; quality.sd is sample SD and NA for n<2. MS and coverage include valid measurable suites only. Mutation denominators and executable rate are always reported. Provider usage excludes local estimates. Mock cost=0 reflects no billing, not a real provider tariff.\n",
  );
  write(
    "analysis_report.md",
    `# ${plan.config.origin.toUpperCase()} · descriptive analysis\n\n${report.warning}\n\nPlanned: ${plan.runs.length}; received: ${runs.filter((r) => r.rawPath).length}; attempts: ${report.attempts}; uncertain: ${report.uncertain}.\n\nNo inferential tests implemented before the owner selects and freezes methods. The main experiment has not been authorized or run.\n`,
  );
  manifest(dir, {
    data_origin: plan.config.origin,
    planId: id,
    planHash: objectHash(plan),
    environment: environment(),
    privacyProjection:
      "Review identities and notes excluded; original approval hashes retained. Source database evidence is unchanged.",
  });
  return relative(root, dir).replaceAll("\\", "/");
}
export function analyzeExport(id: string, origin: string) {
  idSchema.parse(id);
  originSchema.parse(origin);
  const dir = resolve(root, "artifacts/exports", origin, id),
    meta = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  if (
    meta.schemaVersion !== 1 ||
    meta.data_origin !== origin ||
    !Array.isArray(meta.files)
  )
    throw new Error("Export schema/origin mismatch");
  for (const entry of meta.files) {
    if (
      typeof entry.path !== "string" ||
      entry.path.includes("..") ||
      /[:\\\x00]/.test(entry.path)
    )
      throw new Error("Unsafe manifest path");
    const path = resolve(dir, entry.path);
    if (
      !path.startsWith(dir + sep) ||
      lstatSync(path).isSymbolicLink() ||
      statSync(path).size !== entry.bytes ||
      sha256(readFileSync(path)) !== entry.sha256
    )
      throw new Error("Export integrity check failed");
  }
  for (const name of ["plan.json", "events.jsonl"])
    if (!meta.files.some((e: any) => e.path === name))
      throw new Error("Incomplete manifest");
  const plan = validatePlan(
    JSON.parse(readFileSync(join(dir, "plan.json"), "utf8")),
  );
  if (plan.config.origin !== origin || meta.planHash !== objectHash(plan))
    throw new Error("Mixed or changed plan");
  const events: Event[] = readFileSync(join(dir, "events.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const e = JSON.parse(line);
      idSchema.parse(e.id);
      idSchema.parse(e.stream);
      idSchema.parse(e.type);
      if (e.stream !== plan.id || e.hash !== objectHash(e.payload))
        throw new Error("Event integrity or origin mismatch");
      if (e.type === "evaluation") evaluationSchema.parse(e.payload.evaluation);
      return e;
    });
  for (const e of events) {
    if (e.type === "attempt-start") {
      const run = plan.runs.find((r) => r.id === e.payload.runId);
      if (
        !run ||
        e.payload.requestHash !== objectHash(e.payload.request) ||
        canonical(e.payload.request) !==
          canonical(requestFor(plan, run, e.payload.attemptId))
      )
        throw new Error("Invalid request snapshot");
    }
    if (e.type === "attempt-end") {
      const p = e.payload;
      if (
        sha256(p.result.rawResponse) !== p.rawHash ||
        sha256(p.result.text) !== p.textHash ||
        (p.extracted && sha256(p.extracted.code) !== p.extracted.hash)
      )
        throw new Error("Response hash mismatch");
      if (
        events.filter(
          (x) => x.type === "attempt-end" && x.payload.runId === p.runId,
        ).length !== 1
      )
        throw new Error("Multiple selected responses");
    }
  }
  return analyze(plan, events);
}
export function redactEvidence(value: string): string {
  const clean = (text: string) =>
    text
      .replaceAll(root, "<workspace>")
      .replaceAll(root.replaceAll("\\", "/"), "<workspace>")
      .replaceAll(JSON.stringify(root).slice(1, -1), "<workspace>")
      .replace(/sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/g, "<redacted-secret>")
      .replace(/[A-Za-z]:[\\/]+Users[\\/]+[^\r\n"'<>]*/g, "<private-path>")
      .replace(/\/(?:Users|home)\/[^\r\n"'<>]*/g, "<private-path>");
  const visit = (item: unknown): unknown =>
    typeof item === "string"
      ? clean(item)
      : Array.isArray(item)
        ? item.map(visit)
        : item && typeof item === "object"
          ? Object.fromEntries(
              Object.entries(item).map(([key, v]) => [
                clean(key),
                /^(?:apiKey|passphrase|password|authorization|OPENAI_API_KEY)$/i.test(
                  key,
                ) && typeof v === "string"
                  ? "<redacted-secret>"
                  : visit(v),
              ]),
            )
          : item;
  try {
    return JSON.stringify(visit(JSON.parse(value)), null, 2);
  } catch {
    return clean(value);
  }
}
export function isHandoffSourcePath(f: string) {
  if (
    /^(?:docs\/(?:private\/|THESIS_HANDOFF\.md$)|reference\/|thesis\/|manifest\.json$|START_CODEX\.md$)/.test(
      f,
    )
  )
    return false;
  if (
    /(^|\/)(?:\.env(?:\.[^/]*)?|data|node_modules|\.next|\.git)(\/|$)/.test(
      f,
    ) &&
    f !== ".env.example"
  )
    return false;
  if (
    /(?:\.sqlite(?:-wal|-shm)?|\.db|\.pem|\.key|\.tsbuildinfo|credentials\.vault\.json)$/i.test(
      f,
    )
  )
    return false;
  return /^(apps\/web\/(app\/|instrumentation.ts$|next.config.ts$|next-env.d.ts$|package.json$|tsconfig.json$)|packages\/[^/]+\/(src\/|migrations\/|container\/|package.json$)|scripts\/|tests\/|benchmarks\/|experiments\/configs\/|docs\/|package(-lock)?\.json$|tsconfig.json$|vitest.config.ts$|README_RU.md$|AGENTS.md$|\.nvmrc$|\.npmrc$|\.gitignore$|\.gitattributes$|\.env.example$)/.test(
    f,
  );
}
export function exportReproducibility(store: Store) {
  const dir = resolve(root, "artifacts/reproducibility", uid());
  mkdirSync(dir, { recursive: true });
  // Exact allowlist, no Git history, environment values, user DB, personal documents or real datasets.
  const tracked = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard"],
    { cwd: root, encoding: "utf8", windowsHide: true },
  )
    .split("\n")
    .filter(Boolean);
  const allowed = tracked.filter(isHandoffSourcePath);
  for (const f of allowed) {
    const source = resolve(root, f);
    if (
      !existsSync(source) ||
      lstatSync(source).isSymbolicLink() ||
      !statSync(source).isFile()
    )
      continue;
    const out = join(dir, "source", f);
    mkdirSync(resolve(out, ".."), { recursive: true });
    copyFileSync(source, out);
  }
  const verification = resolve(root, "artifacts/verification");
  if (existsSync(verification))
    for (const f of files(verification)) {
      if (!/\.(?:json|md|txt)$/.test(f)) continue;
      const out = join(dir, "verification", relative(verification, f));
      mkdirSync(resolve(out, ".."), { recursive: true });
      writeFileSync(out, redactEvidence(readFileSync(f, "utf8")));
    }
  writeFileSync(
    join(dir, "environment.json"),
    JSON.stringify(environment(), null, 2),
  );
  writeFileSync(
    join(dir, "README.md"),
    "# Promptwerk Reproducibility Report\n\nSource, implementation checks and synthetic fixtures only; no empirical claims. Run npm ci then npm run verify in source/. Private material, credentials, runtime database, ordinary product outputs, dependencies and Git history are excluded. File hashes attest integrity, not scientific correctness. Synthetic exports are under source/artifacts/exports/synthetic/PLAN_ID. In source/, run npm run experiment -- analyze-export --origin synthetic --id PLAN_ID for a listed folder ID; this reads saved data without model requests. Review identities/notes are excluded from public evidence projections; original evidence remains local. See source/docs/PROJECT_STATE.md and source/docs/VERIFICATION.md for current limits.\n",
  );
  for (const e of store
    .events()
    .filter(
      (e) => e.type === "plan" && e.payload.plan.config.origin === "synthetic",
    )) {
    const exported = resolve(root, exportExperiment(store, e.stream));
    for (const f of files(exported)) {
      const out = join(
        dir,
        "source/artifacts/exports/synthetic",
        e.stream,
        relative(exported, f),
      );
      mkdirSync(resolve(out, ".."), { recursive: true });
      copyFileSync(f, out);
    }
  }
  manifest(dir, {
    data_origin: "implementation-and-synthetic-only",
    environment: environment(),
  });
  return relative(root, dir).replaceAll("\\", "/");
}
// Compatibility alias retained for existing local scripts.
export const exportThesis = exportReproducibility;
