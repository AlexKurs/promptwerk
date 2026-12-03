import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { Store, uid, root } from "@promptwerk/storage";
import {
  emptyContext,
  emptyRequirement,
  payloadSchemas,
} from "@promptwerk/domain";
import { defaultProductSettings } from "@promptwerk/domain/product";
import { renderStudio } from "@promptwerk/prompt-core/studio";
import {
  saveStudio,
  ProductRepository,
  ExecutionService,
  createExecutionRuntime,
  calculateCost,
} from "@promptwerk/product";
import { CredentialVault } from "@promptwerk/credentials";
import { OpenAIAdapter, ProviderError } from "@promptwerk/model-adapter/openai";
import { sha256, canonical, objectHash } from "@promptwerk/prompt-core";
const source = {
  context: {
    ...emptyContext,
    stack: "TypeScript",
    interfaces: "Existing interface",
    quality: "Owner quality goal",
  },
  requirement: {
    ...emptyRequirement,
    original: "  Keep original text\nwith whitespace.\n",
    acceptance: "Existing acceptance",
    examples: "Visible example",
    questions: "Open question",
  },
  instructions: [],
};
const input = () => ({
  projectName: "Fixture product project",
  source,
  taskType: "code" as const,
  outputFormat: "Only TypeScript",
  instructionIds: [],
  customInstructions: [],
  tags: ["fixture"],
});
function setup(path = ":memory:") {
  const store = new Store(path),
    repo = new ProductRepository(store),
    vault = new CredentialVault(
      join(root, "tmp", "unused-vault-" + uid()),
      () => "fixture-api-key-for-tests",
    ),
    runtime = createExecutionRuntime(),
    prompt = saveStudio(store, input());
  return { store, repo, vault, runtime, prompt };
}
describe("product studio and history", () => {
  it("rejects a stale model/settings confirmation before dispatch", async () => {
    const { store, repo, vault, runtime, prompt } = setup();
    const originalHash = objectHash(repo.settings());
    repo.saveSettings({ ...repo.settings(), maxOutputTokens: 2048 });
    let calls = 0;
    const service = new ExecutionService(repo, vault, runtime, () => ({
      provider: "mock",
      generate: async () => {
        calls++;
        throw new Error("Must not dispatch");
      },
    }));
    await expect(
      service.execute({
        id: uid(),
        promptVersionId: prompt.id,
        approvePaid: false,
        approveUnknownPrice: false,
        settingsHash: originalHash,
      }),
    ).rejects.toMatchObject({ code: "settings_changed" });
    expect(calls).toBe(0);
    expect(repo.list()).toHaveLength(0);
    store.close();
  });
  it("preserves advanced/source data, exact manual text and immutable versions with validated import/export", () => {
    const s = new Store(":memory:"),
      first = saveStudio(s, input()),
      p = payloadSchemas.prompt.parse(first.payload);
    expect(p.resolved).toBe(renderStudio(p.source, "code", "Only TypeScript"));
    expect(p.source.requirement.original).toBe(source.requirement.original);
    expect(p.source.requirement.questions).toBe("Open question");
    const manual = "  manually edited final\n";
    const next = saveStudio(s, {
      ...input(),
      projectId: first.projectId,
      projectName: undefined,
      entityId: first.entityId,
      contextId: p.refs.context,
      requirementId: p.refs.requirement,
      source: {
        ...p.source,
        requirement: { ...p.source.requirement, original: "New basic task" },
      },
      finalText: manual,
    });
    const n = payloadSchemas.prompt.parse(next.payload);
    expect(next.version).toBe(2);
    expect(n.resolved).toBe(manual);
    expect(n.studio?.manuallyEdited).toBe(true);
    expect(n.source.context.interfaces).toBe(source.context.interfaces);
    expect(n.source.requirement.acceptance).toBe(source.requirement.acceptance);
    expect((s.get(first.id).payload as typeof p).resolved).toBe(p.resolved);
    expect(n.textHash).toBe(sha256(manual));
    const imported = new Store(":memory:");
    expect(imported.import(s.export())).toBeGreaterThan(0);
    expect(imported.export()).toEqual(s.export());
    expect(() => s.savePair(next.id)).toThrow("Produktprompts");
    s.close();
    imported.close();
  });
  it("custom instruction versions are explicit and mismatched selection rolls back completely", () => {
    const s = new Store(":memory:"),
      instruction = {
        name: "Fixture role",
        category: "role" as const,
        text: "Owner role",
      };
    const v = saveStudio(s, {
      ...input(),
      source: { ...source, instructions: [instruction] },
      customInstructions: [instruction],
    });
    const p = payloadSchemas.prompt.parse(v.payload);
    expect(s.get(p.refs.instructions[0]).payload).toEqual(instruction);
    const before = s.list().length;
    expect(() =>
      saveStudio(s, {
        ...input(),
        source: { ...source, instructions: [instruction] },
      }),
    ).toThrow();
    expect(s.list()).toHaveLength(before);
    s.close();
  });
  it("successful execution submits exact saved manual text and persists after restart without changing research events", async () => {
    mkdirSync(join(root, "tmp"), { recursive: true });
    const path = join(
        mkdtempSync(join(root, "tmp", "product-")),
        "test.sqlite",
      ),
      { store, repo, vault, runtime, prompt } = setup(path);
    const baseline = canonical(store.events());
    const id = uid(),
      service = new ExecutionService(repo, vault, runtime);
    const result = await service.execute({
      id,
      promptVersionId: prompt.id,
      approvePaid: false,
      approveUnknownPrice: false,
    });
    expect(result.intent.prompt).toBe(
      payloadSchemas.prompt.parse(prompt.payload).resolved,
    );
    expect(result.outcome?.status).toBe("success");
    expect(result.outcome?.usage).toBeNull();
    expect(result.outcome?.providerBilledCost).toBeNull();
    expect(() =>
      repo.begin({
        ...result.intent,
        id: uid(),
        prompt: "tampered",
        promptHash: sha256("tampered"),
      }),
    ).toThrow("exakt gespeicherten");
    expect(canonical(store.events())).toBe(baseline);
    expect(
      (
        await service.execute({
          id,
          promptVersionId: prompt.id,
          approvePaid: false,
          approveUnknownPrice: false,
        })
      ).intent.id,
    ).toBe(id);
    expect(repo.list()).toHaveLength(1);
    expect(() => store.sqlite.exec("DELETE FROM product_executions")).toThrow(
      "append-only",
    );
    store.close();
    const reopened = new Store(path);
    expect(new ProductRepository(reopened).get(id)?.outcome?.responseHash).toBe(
      result.outcome?.responseHash,
    );
    expect(JSON.stringify(reopened.export())).not.toContain(
      "fixture-api-key-for-tests",
    );
    reopened.close();
  });
  it("real execution requires explicit consent, model and price guard and stores provider usage/cost snapshot", async () => {
    const { store, repo, vault, runtime, prompt } = setup();
    repo.saveSettings({
      ...defaultProductSettings,
      provider: "openai",
      model: "fixture-responses-model",
    });
    let calls = 0;
    const transport: typeof fetch = async (_url, options) => {
      calls++;
      const body = JSON.parse(String(options?.body));
      expect(body.input).toEqual([
        {
          role: "user",
          content: payloadSchemas.prompt.parse(prompt.payload).resolved,
        },
      ]);
      return new Response(
        JSON.stringify({
          id: "resp_fixture",
          model: "fixture-actual-model",
          status: "completed",
          output: [
            {
              type: "message",
              content: [{ type: "output_text", text: "Fixture response" }],
            },
          ],
          usage: {
            input_tokens: 100,
            output_tokens: 20,
            input_tokens_details: { cached_tokens: 40 },
          },
        }),
      );
    };
    const service = new ExecutionService(
      repo,
      vault,
      runtime,
      (_s, key) => new OpenAIAdapter(key!, transport),
    );
    const command = {
      id: uid(),
      promptVersionId: prompt.id,
      approvePaid: false,
      approveUnknownPrice: false,
    };
    await expect(service.execute(command)).rejects.toMatchObject({
      code: "approval",
    });
    await expect(
      service.execute({ ...command, approvePaid: true }),
    ).rejects.toMatchObject({ code: "price_unknown" });
    expect(calls).toBe(0);
    expect(repo.list()).toHaveLength(0);
    const tariff = {
      model: "fixture-responses-model",
      currency: "USD" as const,
      inputPerMillion: 2,
      outputPerMillion: 4,
      cachedInputPerMillion: 1,
      source: "Fixture tariff, not a real price",
      recordedAt: "2026-10-26T00:00:00.000Z",
      kind: "manual" as const,
    };
    repo.saveSettings({ ...repo.settings(), tariff });
    const result = await service.execute({ ...command, approvePaid: true });
    expect(result.outcome?.usage?.cachedInput).toBe(40);
    expect(result.outcome?.estimatedCost).toBeCloseTo(
      (60 * 2 + 40 + 20 * 4) / 1e6,
    );
    expect(result.outcome?.reportedModel).toBe("fixture-actual-model");
    expect(result.intent.settings.tariff).toEqual(tariff);
    expect(JSON.stringify(result)).not.toContain("fixture-api-key-for-tests");
    expect(calls).toBe(1);
    repo.saveSettings({ ...defaultProductSettings });
    expect(repo.get(command.id)?.intent.settings.provider).toBe("openai");
    store.close();
  });
  it("unknown price requires two deliberate permissions; oversized reserve blocks before request", async () => {
    const { store, repo, vault, runtime, prompt } = setup();
    repo.saveSettings({
      ...defaultProductSettings,
      provider: "openai",
      model: "fixture-model",
      allowUnknownPrice: true,
    });
    const service = new ExecutionService(repo, vault, runtime, () => ({
      provider: "openai",
      generate: async () => {
        throw new ProviderError("authentication", false);
      },
    }));
    await expect(
      service.execute({
        id: uid(),
        promptVersionId: prompt.id,
        approvePaid: true,
        approveUnknownPrice: false,
      }),
    ).rejects.toMatchObject({ code: "price_unknown" });
    const failed = await service.execute({
      id: uid(),
      promptVersionId: prompt.id,
      approvePaid: true,
      approveUnknownPrice: true,
    });
    expect(failed.outcome?.status).toBe("failed");
    expect(failed.outcome?.error?.code).toBe("authentication");
    repo.saveSettings({
      ...repo.settings(),
      allowUnknownPrice: false,
      perRunLimit: 0.000001,
      tariff: {
        model: "fixture-model",
        currency: "USD",
        inputPerMillion: 1000,
        outputPerMillion: 1000,
        cachedInputPerMillion: null,
        kind: "manual",
        source: "Fixture",
        recordedAt: "2026-10-26T00:00:00.000Z",
      },
    });
    await expect(
      service.execute({
        id: uid(),
        promptVersionId: prompt.id,
        approvePaid: true,
        approveUnknownPrice: false,
      }),
    ).rejects.toMatchObject({ code: "budget" });
    store.close();
  });
  it("cancellation and interrupted intents stay uncertain and are not implicitly retried", async () => {
    const { store, repo, vault, runtime, prompt } = setup();
    let calls = 0;
    const service = new ExecutionService(repo, vault, runtime, () => ({
      provider: "mock",
      generate: (request) => {
        calls++;
        return new Promise((_r, reject) =>
          request.signal!.addEventListener(
            "abort",
            () => reject(new ProviderError("cancelled", true)),
            { once: true },
          ),
        );
      },
    }));
    const command = {
      id: uid(),
      promptVersionId: prompt.id,
      approvePaid: false,
      approveUnknownPrice: false,
    };
    const pending = service.execute(command);
    expect(service.cancel(command.id).requested).toBe(true);
    const cancelled = await pending;
    expect(cancelled.outcome?.status).toBe("cancelled_uncertain");
    await service.execute(command);
    expect(calls).toBe(1);
    const interrupted = {
      ...cancelled.intent,
      id: uid(),
      runtimeId: "old-process",
    };
    repo.begin(interrupted);
    new ExecutionService(
      repo,
      vault,
      createExecutionRuntime(),
    ).recoverInterrupted();
    expect(repo.get(interrupted.id)?.outcome?.status).toBe("uncertain");
    expect(repo.get(interrupted.id)?.outcome?.estimatedCost).toBeNull();
    store.close();
  });
  it("pricing never treats missing usage/tariffs or cache-write categories as confirmed charges", () => {
    expect(calculateCost(null, null, "any").value).toBeNull();
    expect(
      calculateCost(
        {
          input: 20,
          output: 10,
          cachedInput: 0,
          reasoningOutput: null,
          cacheWriteInput: 3,
          source: "provider",
        },
        {
          model: "x",
          currency: "USD",
          inputPerMillion: 1,
          outputPerMillion: 1,
          cachedInputPerMillion: null,
          source: "Fixture",
          recordedAt: "2026-10-26T00:00:00.000Z",
          kind: "manual",
        },
        "x",
      ).value,
    ).toBeNull();
  });
});
