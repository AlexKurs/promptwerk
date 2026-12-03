import { it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { root, Store } from "@promptwerk/storage";
import { isHandoffSourcePath, redactEvidence } from "../scripts/evidence";
import { createResearchPlan } from "@promptwerk/research";
import { startResearchJob } from "@promptwerk/research/controller";
import { ProductRepository } from "@promptwerk/product";
import { CredentialVault } from "@promptwerk/credentials";
import {
  defaultProductSettings,
  type ProductSettings,
} from "@promptwerk/domain/product";
import { objectHash } from "@promptwerk/prompt-core";
import { pilotCandidates } from "./protocol-fixtures";
function files(path: string): string[] {
  return readdirSync(path).flatMap((name) => {
    const file = resolve(path, name);
    return statSync(file).isDirectory() ? files(file) : [file];
  });
}
it("keeps current public product copy neutral and exposes neutral export aliases", () => {
  const prohibited = new RegExp(
    [
      "\u0042achelor",
      "\u0053RH\\s+Fernhochschule",
      "\u0062achelorExperiment",
      "\u0074hesisEvaluation",
      "\u0062achelorResults",
      "\u0075niversityStudy",
      "\u0431\u0430\u043a\u0430\u043b\u0430\u0432\u0440",
    ].join("|"),
    "i",
  );
  for (const path of [
    ...files(resolve(root, "apps/web/app")),
    ...files(resolve(root, "docs")),
    resolve(root, "README.md"),
  ])
    expect(
      readFileSync(path, "utf8"),
      path.replace(root, "<workspace>"),
    ).not.toMatch(prohibited);
  const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
  expect(pkg.scripts["export:source"]).toContain("export-source");
  expect(pkg.scripts.reproducibility).toContain("reproducibility");
  for (const path of [
    "reference/private.pdf",
    "thesis/private.md",
    "docs/private/context.md",
    "docs/THESIS_HANDOFF.md",
    "START_CODEX.md",
    "manifest.json",
    "data/credentials.vault.json",
  ])
    expect(isHandoffSourcePath(path)).toBe(false);
});
it("redacts explicit secret fields in evidence while preserving failed-check facts", () => {
  const clean = JSON.parse(
    redactEvidence(
      JSON.stringify({
        apiKey: "fixture-secret",
        passphrase: "fixture-master",
        authorization: "fixture-bearer",
        status: "failed",
        message: "A retained failure",
      }),
    ),
  );
  expect(clean.status).toBe("failed");
  expect(clean.message).toBe("A retained failure");
  expect(JSON.stringify(clean)).not.toContain("fixture-secret");
  expect(JSON.stringify(clean)).not.toContain("fixture-master");
});
it("rejects stale source snapshots before a real worker can be launched or a key requested", () => {
  const store = new Store(":memory:");
  const settings: ProductSettings = {
    ...defaultProductSettings,
    provider: "openai",
    model: "fixture-model",
    tariff: {
      model: "fixture-model",
      currency: "USD",
      inputPerMillion: 1,
      outputPerMillion: 1,
      cachedInputPerMillion: null,
      source: "Fixture only",
      kind: "manual",
      recordedAt: "2026-10-28T00:00:00.000Z",
    },
  };
  new ProductRepository(store).saveSettings(settings);
  const plan = createResearchPlan(
    store,
    {
      origin: "pilot",
      seed: 3,
      maxCost: 1,
      maxAttempts: 12,
      minIntervalMs: 1000,
      system: "",
    },
    settings,
    pilotCandidates,
    {
      node: "fixture",
      platform: "fixture",
      commit: "fixture",
      lockfileHash: "fixture",
      sourceHash: "0".repeat(64),
    },
  );
  const vault = new CredentialVault(
    resolve(root, "tmp", "unused-source-test"),
    () => {
      throw new Error("Must not request a credential");
    },
  );
  expect(() =>
    startResearchJob(store, vault, plan.id, "generation", {
      expectedPlanHash: objectHash(plan),
      approveRun: true,
      approveCosts: true,
      retryDefinite: false,
      retryInfrastructure: false,
    }),
  ).toThrow("Softwarestand");
  expect(
    store.sqlite.prepare("SELECT count(*) AS n FROM experiment_jobs").get(),
  ).toEqual({ n: 0 });
  store.close();
});
