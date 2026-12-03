import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { root, uid } from "@promptwerk/storage";
import {
  emptyContext,
  emptyRequirement,
  payloadSchemas,
} from "@promptwerk/domain";
import { sha256, canonical } from "@promptwerk/prompt-core";
import { renderStudio } from "@promptwerk/prompt-core/studio";
const base = "http://127.0.0.1:3000",
  phase = process.argv[2] ?? "create",
  file = resolve(root, "artifacts/verification/v02-http-state.json");
function assert(value: unknown, message: string) {
  if (!value) throw new Error(message);
}
async function post(body: unknown, origin = base) {
  const response = await fetch(`${base}/api/product`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  return { response, data };
}
async function main() {
  mkdirSync(resolve(root, "artifacts/verification"), { recursive: true });
  const before = await (await fetch(`${base}/api/product`)).json(),
    workspaceBefore = await (await fetch(`${base}/api/workspace`)).json();
  assert((await fetch(base)).ok, "HTML response");
  const checks: string[] = [];
  if (phase === "verify") {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    assert(
      before.environment.serverInstanceId !== saved.serverInstanceId,
      "Server has not restarted. Stop and restart it before verify.",
    );
    const execution = before.executions.find(
        (e: any) => e.intent.id === saved.executionId,
      ),
      prompt = workspaceBefore.versions.find(
        (v: any) => v.id === saved.promptId,
      );
    assert(
      execution?.outcome.responseHash === saved.responseHash,
      "Response persistence",
    );
    assert(
      execution?.intent.promptHash === saved.promptHash,
      "Submitted prompt persistence",
    );
    assert(
      prompt?.payload.textHash === saved.promptHash,
      "Prompt version persistence",
    );
    checks.push(
      "New server instance confirmed",
      "Exact prompt, response, usage and immutable version persisted after restart",
    );
  } else {
    assert(
      before.settings.provider === "mock",
      "This smoke test only runs when Mock is already selected; it never switches a real provider or sends a paid request.",
    );
    const instruction = {
      name: "Synthetische HTTP-Instruktion",
      category: "role",
      text: "Synthetic fixture role, not study data.",
    };
    const source = {
      context: {
        ...emptyContext,
        stack: "TypeScript",
        interfaces: "Synthetic existing interface",
      },
      requirement: {
        ...emptyRequirement,
        original: "Synthetische v0.2 HTTP-Aufgabe",
        acceptance: "Preserve acceptance metadata",
        questions: "Synthetic open question",
      },
      instructions: [instruction],
    };
    const preview = await post({
      action: "preview",
      source,
      taskType: "code",
      outputFormat: "Only TypeScript",
    });
    assert(preview.response.ok, "Preview API");
    assert(
      preview.data.text ===
        renderStudio(source as any, "code", "Only TypeScript"),
      "Deterministic client/server composition",
    );
    const input = {
      projectName: "Synthetische v0.2 HTTP-Prüfung · keine Studie",
      source,
      taskType: "code",
      outputFormat: "Only TypeScript",
      tags: ["synthetic", "http-v02"],
      instructionIds: [],
      customInstructions: [instruction],
    };
    const first = await post({ action: "save-studio", input });
    assert(first.response.ok, "Save studio");
    const old = first.data.result,
      p = payloadSchemas.prompt.parse(old.payload);
    assert(p.resolved === preview.data.text, "Exact preview saved");
    const manual =
      "  // Synthetic manually edited prompt\nReturn a pure TypeScript function.\n";
    const nextInput = {
      ...input,
      projectId: old.projectId,
      projectName: undefined,
      entityId: old.entityId,
      contextId: p.refs.context,
      requirementId: p.refs.requirement,
      source: p.source,
      instructionIds: p.refs.instructions,
      customInstructions: [],
      finalText: manual,
    };
    const second = await post({ action: "save-studio", input: nextInput });
    assert(second.response.ok, "Save manual edit");
    const next = second.data.result,
      n = payloadSchemas.prompt.parse(next.payload);
    assert(
      next.version === 2 && n.studio?.manuallyEdited,
      "Manual immutable version",
    );
    assert(
      n.source.requirement.acceptance === source.requirement.acceptance,
      "Advanced metadata preserved",
    );
    const same = await post({
      action: "save-studio",
      input: {
        ...nextInput,
        source: n.source,
        contextId: n.refs.context,
        requirementId: n.refs.requirement,
      },
    });
    assert(
      same.response.ok && same.data.result.id === next.id,
      "Unchanged save reuses current immutable version",
    );
    const id = uid(),
      command = {
        action: "execute",
        id,
        promptVersionId: next.id,
        approvePaid: false,
        approveUnknownPrice: false,
        settingsHash: before.settingsHash,
      },
      executed = await post(command);
    assert(executed.response.ok, "Mock execution");
    const execution = executed.data.execution;
    assert(
      execution.intent.prompt === manual &&
        execution.intent.promptHash === sha256(manual),
      "Exact visible final text submitted",
    );
    assert(
      execution.outcome.status === "success" &&
        execution.outcome.usage === null &&
        execution.outcome.providerBilledCost === null,
      "Mock remains synthetic; no fabricated provider usage or charge",
    );
    const again = await post(command);
    assert(
      again.response.ok &&
        again.data.execution.outcome.responseHash ===
          execution.outcome.responseHash,
      "Idempotent replay",
    );
    const foreign = await post(
      { action: "settings", settings: before.settings },
      "https://foreign.invalid",
    );
    assert(foreign.response.status === 400, "Foreign origin rejection");
    const workspaceAfter = await (await fetch(`${base}/api/workspace`)).json();
    for (const v of workspaceBefore.versions)
      assert(
        canonical(v) ===
          canonical(workspaceAfter.versions.find((x: any) => x.id === v.id)),
        "Historical version unchanged",
      );
    const research = await fetch(`${base}/api/research-summary`);
    assert(research.ok, "Existing research analysis available");
    writeFileSync(
      file,
      JSON.stringify(
        {
          serverInstanceId: before.environment.serverInstanceId,
          promptId: next.id,
          executionId: id,
          promptHash: n.textHash,
          responseHash: execution.outcome.responseHash,
        },
        null,
        2,
      ),
    );
    checks.push(
      "Basic and advanced deterministic preview",
      "Lightweight project and explicit instruction versions",
      "Exact manual final text, source preservation and immutable v2",
      "Idempotent unchanged save and request replay",
      "Mock response, hashes, usage, cost and associations persisted",
      "Cross-origin mutation rejected",
      "All pre-existing versions unchanged; research summaries still available",
    );
  }
  const report = {
    phase,
    transport: "HTTP/API, not browser E2E",
    liveOpenAICalls: 0,
    createdAt: new Date().toISOString(),
    checks,
  };
  writeFileSync(
    resolve(
      root,
      `artifacts/verification/v02-http-${phase}-${Date.now()}.json`,
    ),
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
