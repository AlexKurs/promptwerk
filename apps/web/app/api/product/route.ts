import { NextResponse } from "next/server";
import { z } from "zod";
import { Store } from "@promptwerk/storage";
import { idSchema, sourceSchema, taskTypeSchema } from "@promptwerk/domain";
import {
  productSettingsSchema,
  studioInputSchema,
} from "@promptwerk/domain/product";
import { renderStudio } from "@promptwerk/prompt-core/studio";
import { estimate, objectHash } from "@promptwerk/prompt-core";
import {
  ExecutionService,
  ProductRepository,
  ProductError,
  saveStudio,
} from "@promptwerk/product";
import { VaultError } from "@promptwerk/credentials";
import { ProviderError, OpenAIAdapter } from "@promptwerk/model-adapter/openai";
import { requireLocalRequest, localJson } from "../security";
import { productRuntime } from "./runtime";
import { pauseCredentialJobs } from "@promptwerk/research/jobs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const actions = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("preview"),
      source: sourceSchema,
      taskType: taskTypeSchema,
      outputFormat: z.string().max(5000),
    })
    .strict(),
  z
    .object({ action: z.literal("save-studio"), input: studioInputSchema })
    .strict(),
  z
    .object({ action: z.literal("settings"), settings: productSettingsSchema })
    .strict(),
  z
    .object({
      action: z.literal("vault-create"),
      passphrase: z.string().max(1024),
      apiKey: z.string().max(512),
    })
    .strict(),
  z
    .object({
      action: z.literal("vault-unlock"),
      passphrase: z.string().max(1024),
    })
    .strict(),
  z
    .object({ action: z.literal("vault-replace"), apiKey: z.string().max(512) })
    .strict(),
  z.object({ action: z.literal("vault-lock") }).strict(),
  z.object({ action: z.literal("vault-remove") }).strict(),
  z.object({ action: z.literal("models") }).strict(),
  z.object({ action: z.literal("connection") }).strict(),
  z
    .object({
      action: z.literal("execute"),
      id: z.uuid(),
      promptVersionId: idSchema,
      approvePaid: z.boolean(),
      approveUnknownPrice: z.boolean(),
      settingsHash: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict(),
  z.object({ action: z.literal("cancel"), id: idSchema }).strict(),
]);
function failure(error: unknown) {
  if (
    error instanceof ProviderError ||
    error instanceof VaultError ||
    error instanceof ProductError
  )
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: 400 },
    );
  if (error instanceof z.ZodError)
    return NextResponse.json(
      {
        error: "Bitte Pflichtfelder, Modell-ID und gültige Zahlen prüfen.",
        code: "validation",
      },
      { status: 400 },
    );
  return NextResponse.json(
    {
      error:
        "Anfrage nicht möglich. Eingaben, lokalen Zugriff und Einstellungen prüfen.",
      code: "request_failed",
    },
    { status: 400 },
  );
}
export async function GET(request: Request) {
  let store: Store | undefined;
  try {
    requireLocalRequest(request);
    store = new Store();
    const repo = new ProductRepository(store),
      service = new ExecutionService(
        repo,
        productRuntime.vault,
        productRuntime.execution,
      );
    const spending = service.summary();
    return NextResponse.json({
      settings: repo.settings(),
      settingsHash: objectHash(repo.settings()),
      vault: productRuntime.vault.status(),
      executions: repo.list(),
      spending,
      environment: {
        node: process.version,
        migration: 3,
        serverInstanceId: productRuntime.execution.id,
        localOnly: true,
        researchExecution:
          "Server-Worker; unabhängige Experimentfreigaben erforderlich",
      },
    });
  } catch (e) {
    return failure(e);
  } finally {
    store?.close();
  }
}
export async function POST(request: Request) {
  let store: Store | undefined;
  try {
    const data = actions.parse(await localJson(request));
    const vault = productRuntime.vault;
    switch (data.action) {
      case "preview": {
        const text = renderStudio(
          data.source,
          data.taskType,
          data.outputFormat,
        );
        return NextResponse.json({ text, estimate: estimate(text) });
      }
      case "vault-create":
        await vault.initialize(data.passphrase, data.apiKey);
        return NextResponse.json({ vault: vault.status() });
      case "vault-unlock":
        await vault.unlock(data.passphrase);
        return NextResponse.json({ vault: vault.status() });
      case "vault-replace":
        vault.replace(data.apiKey);
        store = new Store();
        pauseCredentialJobs(store);
        return NextResponse.json({ vault: vault.status() });
      case "vault-lock":
        store = new Store();
        pauseCredentialJobs(store);
        vault.lock();
        return NextResponse.json({ vault: vault.status() });
      case "vault-remove": {
        store = new Store();
        pauseCredentialJobs(store);
        vault.remove();
        const repo = new ProductRepository(store),
          settings = repo.settings();
        repo.saveSettings({
          ...settings,
          provider: "mock",
          model: "mock-deterministic-v1",
        });
        return NextResponse.json({ vault: vault.status() });
      }
      case "models":
      case "connection": {
        const adapter = new OpenAIAdapter(vault.getOpenAIKey()),
          models = await adapter.listModels(request.signal);
        return NextResponse.json({
          authenticated: true,
          models,
          executionVerified: false,
          mayGenerateUsage: false,
          message:
            "Verbindung erfolgreich: Authentifizierung und Modellliste geprüft. Responses-Kompatibilität und Guthaben für Generierungen sind damit nicht bestätigt.",
        });
      }
    }
    store = new Store();
    const repo = new ProductRepository(store),
      service = new ExecutionService(repo, vault, productRuntime.execution);
    switch (data.action) {
      case "save-studio":
        return NextResponse.json({ result: saveStudio(store, data.input) });
      case "settings":
        if (data.settings.provider !== "openai") pauseCredentialJobs(store);
        return NextResponse.json({
          settings: repo.saveSettings(data.settings),
        });
      case "execute":
        return NextResponse.json({ execution: await service.execute(data) });
      case "cancel":
        return NextResponse.json(service.cancel(data.id));
    }
  } catch (e) {
    return failure(e);
  } finally {
    store?.close();
  }
}
