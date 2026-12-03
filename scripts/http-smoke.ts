import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { root } from "@promptwerk/storage";
import { emptyContext, emptyRequirement } from "@promptwerk/domain";
import { sha256 } from "@promptwerk/prompt-core";
const base = "http://127.0.0.1:3000",
  phase = process.argv[2] ?? "create";
const stateFile = resolve(root, "artifacts/verification/http-state.json");
function check(condition: unknown, message: string) {
  if (!condition) throw new Error(message);
}
async function post(body: unknown, origin = base) {
  const response = await fetch(`${base}/api/workspace`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify(body),
  });
  return { response, data: await response.json() };
}
const results: { check: string; passed: boolean }[] = [];
async function main() {
  mkdirSync(resolve(root, "artifacts/verification"), { recursive: true });
  check((await fetch(base)).status === 200, "Page must serve");
  results.push({ check: "HTML responds 200", passed: true });
  if (phase === "verify") {
    const state = JSON.parse(readFileSync(stateFile, "utf8")),
      response = await fetch(`${base}/api/workspace`),
      data = await response.json();
    const original = data.versions.find((v: any) => v.id === state.promptId),
      next = data.versions.find((v: any) => v.id === state.nextPromptId);
    check(
      original?.payload.textHash === state.hash,
      "Original hash after restart",
    );
    check(next?.payload.textHash === state.nextHash, "Next hash after restart");
    check(
      original.payload.source.context.stack === "TypeScript",
      "Original snapshot unchanged",
    );
    results.push({
      check: "All versions and exact hashes persisted across server restart",
      passed: true,
    });
  } else {
    const project = await post({
      action: "project",
      name: "Synthetisches Demo · HTTP-Prüfung",
      description: "Vollständig synthetische Entwicklungsdaten; keine Studie.",
    });
    check(project.response.ok, "Project save");
    const projectId = project.data.result.entityId;
    const instruction = await post({
      action: "instruction",
      projectId,
      instruction: {
        name: "Demo-Ausgabe",
        category: "format",
        text: "Gib ausschließlich TypeScript zurück.",
      },
    });
    check(instruction.response.ok, "Instruction save");
    const context = {
        ...emptyContext,
        stack: "TypeScript",
        goals: "Synthetische Demo",
      },
      requirement = {
        ...emptyRequirement,
        original: "Verdopple eine endliche Zahl.",
        inputs: "Eine endliche Zahl",
        outputs: "Eine Zahl",
        acceptance: "3 wird 6; -2 wird -4.",
      };
    const standaloneContext = await post({
      action: "content",
      projectId,
      context,
    });
    check(standaloneContext.response.ok, "Standalone context save");
    const standaloneRequirement = await post({
      action: "content",
      projectId,
      context,
      contextId: standaloneContext.data.result.context.id,
      requirement,
    });
    check(standaloneRequirement.response.ok, "Standalone requirement save");
    const preview = await post({
      action: "preview",
      source: {
        context,
        requirement,
        instructions: [instruction.data.result.payload],
      },
    });
    check(preview.response.ok, "Preview");
    const body = {
      action: "prompt",
      projectId,
      context,
      requirement,
      contextId: standaloneContext.data.result.context.id,
      requirementId: standaloneRequirement.data.result.requirement.id,
      instructionIds: [instruction.data.result.id],
      tags: ["synthetic", "http-smoke"],
    };
    const saved = await post(body);
    check(saved.response.ok, "Prompt save");
    check(
      saved.data.result.payload.resolved === preview.data.text,
      "Exact preview equals saved text",
    );
    check(
      saved.data.result.payload.textHash === sha256(preview.data.text),
      "Exact text hash",
    );
    const first = saved.data.result,
      next = await post({
        ...body,
        context: { ...context, stack: "TypeScript; Node.js" },
        entityId: first.entityId,
        contextId: first.payload.refs.context,
        requirementId: first.payload.refs.requirement,
      });
    check(
      next.response.ok && next.data.result.version === 2,
      "New immutable version",
    );
    const pair = await post({
      action: "pair",
      promptId: first.id,
      a: "Bitte verdopple eine endliche Zahl. Weitere Angaben sind vor Freigabe anhand des Inventars zu ergänzen.",
      system: "",
    });
    check(
      pair.response.ok && pair.data.result.payload.humanReview === "pending",
      "No false human approval",
    );
    const invalid = await post({ ...body, instructionIds: ["missing"] });
    check(invalid.response.status === 400, "Invalid reference must fail");
    const foreign = await post(
      { action: "project", name: "Must not exist", description: "" },
      "https://foreign.invalid",
    );
    check(foreign.response.status === 400, "Origin protection");
    const all = await (await fetch(`${base}/api/workspace`)).json(),
      backup = { schemaVersion: 1, versions: all.versions };
    const imported = await post({ action: "import", backup });
    check(
      imported.response.ok && imported.data.result.imported === 0,
      "Idempotent import",
    );
    const dbBackup = await post({ action: "backup" });
    check(dbBackup.response.ok, "SQLite online backup");
    writeFileSync(
      stateFile,
      JSON.stringify(
        {
          projectId,
          promptId: first.id,
          nextPromptId: next.data.result.id,
          hash: first.payload.textHash,
          nextHash: next.data.result.payload.textHash,
        },
        null,
        2,
      ),
    );
    results.push(
      ...[
        "Project → instruction → requirement/context → exact preview → immutable prompt",
        "New version retains earlier snapshot",
        "A/B inventory and pending review",
        "Bad references and foreign origins rejected",
        "JSON import and SQLite backup",
      ].map((check) => ({ check, passed: true })),
    );
  }
  const report = {
    phase,
    transport: "HTTP/API only; browser automation was blocked",
    createdAt: new Date().toISOString(),
    results,
  };
  writeFileSync(
    resolve(root, `artifacts/verification/http-${phase}-${Date.now()}.json`),
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
