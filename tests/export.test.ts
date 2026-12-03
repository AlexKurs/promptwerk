import { it, expect } from "vitest";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  existsSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve, relative, dirname } from "node:path";
import { Store, root } from "@promptwerk/storage";
import {
  createPlan,
  defaultConfig,
  savePlan,
  runPlan,
} from "@promptwerk/experiment";
import { analyze } from "@promptwerk/analysis";
import {
  exportExperiment,
  analyzeExport,
  redactEvidence,
  isHandoffSourcePath,
} from "../scripts/evidence";
import { demoTasks } from "../benchmarks/catalogue";
import {
  ProductRepository,
  saveStudio,
  ExecutionService,
  createExecutionRuntime,
} from "@promptwerk/product";
import { CredentialVault } from "@promptwerk/credentials";
import { emptyContext, emptyRequirement } from "@promptwerk/domain";
import { files } from "../scripts/evidence";
it("handoff source allowlist rejects nested secrets, runtime data and misleading prefix names", () => {
  for (const path of [
    "packages/product/src/index.ts",
    "packages/storage/migrations/0002.sql",
    ".env.example",
    "apps/web/app/ui/studio.tsx",
  ])
    expect(isHandoffSourcePath(path)).toBe(true);
  for (const path of [
    "packages/product/.env",
    "apps/web/app/.env.local",
    "packages/product/src/credentials.vault.json",
    "packages/product/data/user.sqlite",
    "packages/product/keys/private.pem",
    "apps/web/package.json.secret",
    "data/promptwerk.sqlite",
  ])
    expect(isHandoffSourcePath(path)).toBe(false);
});
it("scientific export excludes ordinary prompt runs, responses and provider settings", async () => {
  const s = new Store(":memory:");
  const plan = createPlan(demoTasks, defaultConfig(), {
    node: "fixture",
    platform: "fixture",
    commit: "fixture",
    lockfileHash: "fixture",
  });
  savePlan(s, plan);
  const prompt = saveStudio(s, {
    projectName: "PRIVATE_PRODUCT_PROJECT",
    source: {
      context: emptyContext,
      requirement: { ...emptyRequirement, original: "PRIVATE_PRODUCT_PROMPT" },
      instructions: [],
    },
    taskType: "code",
    outputFormat: "",
    instructionIds: [],
    customInstructions: [],
    tags: [],
  });
  const repo = new ProductRepository(s);
  repo.saveSettings({ ...repo.settings(), maxOutputTokens: 2345 });
  const service = new ExecutionService(
    repo,
    new CredentialVault(
      resolve(root, "tmp", "unused-export-vault"),
      () => undefined,
    ),
    createExecutionRuntime(),
  );
  const run = await service.execute({
    id: crypto.randomUUID(),
    promptVersionId: prompt.id,
    approvePaid: false,
    approveUnknownPrice: false,
  });
  const dir = resolve(root, exportExperiment(s, plan.id));
  const exported = files(dir)
    .map((f) => readFileSync(f, "utf8"))
    .join("\n");
  expect(exported).not.toContain("PRIVATE_PRODUCT");
  expect(exported).not.toContain(run.intent.id);
  expect(exported).not.toContain(run.outcome!.responseHash);
  expect(exported).not.toContain('"maxOutputTokens":2345');
  s.close();
});
it("redacts JSON-escaped Unicode paths while retaining failed check evidence", () => {
  const input = JSON.stringify({
    name: "C:/Users/fixture-person/Documents/Arbeitsfläche/tests/test.ts",
    message: "Failed assertion",
    windows: "C:\\Users\\fixture-person\\private\\data.json",
  }).replace("ä", "\\u00e4");
  const clean = redactEvidence(input);
  expect(clean).not.toContain("fixture-person");
  expect(clean).not.toContain("C:/Users");
  expect(JSON.parse(clean).message).toBe("Failed assertion");
});
it("offline export reproduces analysis without a model/DB and rejects changed artifacts", async () => {
  const s = new Store(":memory:"),
    p = createPlan(demoTasks, defaultConfig(), {
      node: "fixture",
      platform: "fixture",
      commit: "fixture",
      lockfileHash: "fixture",
    });
  savePlan(s, p);
  await runPlan(s, p.id, { limit: 2 });
  const expected = analyze(p, s.events(p.id)),
    path = exportExperiment(s, p.id),
    id = path.split("/").at(-1)!;
  s.close();
  expect(analyzeExport(id, "synthetic")).toEqual(expected);
  expect(() => analyzeExport("../private", "synthetic")).toThrow();
  const file = resolve(root, path, "events.jsonl");
  writeFileSync(file, readFileSync(file, "utf8") + " ");
  expect(() => analyzeExport(id, "synthetic")).toThrow("integrity");
});
it("offline CLI analyzes a saved export from a clean source root without creating a working database", () => {
  const store = new Store(":memory:"),
    plan = createPlan(demoTasks, defaultConfig(), {
      node: "fixture",
      platform: "fixture",
      commit: "fixture",
      lockfileHash: "fixture",
    });
  savePlan(store, plan);
  const exported = exportExperiment(store, plan.id);
  store.close();
  mkdirSync(resolve(root, "tmp"), { recursive: true });
  const isolated = mkdtempSync(resolve(root, "tmp", "offline-cli-"));
  writeFileSync(
    resolve(isolated, "package.json"),
    JSON.stringify({ name: "promptwerk", type: "module" }),
  );
  const id = exported.split("/").at(-1)!,
    target = resolve(isolated, "artifacts/exports/synthetic", id);
  mkdirSync(resolve(target, ".."), { recursive: true });
  for (const file of files(resolve(root, exported))) {
    const out = resolve(target, relative(resolve(root, exported), file));
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, readFileSync(file));
  }
  const cleanEnv = { ...process.env };
  for (const key of Object.keys(cleanEnv))
    if (/^(?:VITEST|NODE_CHANNEL_)/.test(key)) delete cleanEnv[key];
  const run = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      resolve(root, "scripts/cli.ts"),
      "analyze-export",
      "--origin",
      "synthetic",
      "--id",
      id,
    ],
    {
      cwd: isolated,
      env: cleanEnv,
      encoding: "utf8",
      windowsHide: true,
      timeout: 15000,
    },
  );
  expect(run.status).toBe(0);
  expect(JSON.parse(run.stdout).origin).toBe("synthetic");
  expect(existsSync(resolve(isolated, "data"))).toBe(false);
});
