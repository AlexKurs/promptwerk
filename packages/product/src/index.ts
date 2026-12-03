import { z } from "zod";
import { Store, uid } from "@promptwerk/storage";
import { payloadSchemas, sourceSchema, type Kind } from "@promptwerk/domain";
import {
  studioInputSchema,
  type ExecutionOutcome,
  type ProductSettings,
} from "@promptwerk/domain/product";
import { renderStudio } from "@promptwerk/prompt-core/studio";
import { canonical, sha256, objectHash } from "@promptwerk/prompt-core";
import { CredentialVault } from "@promptwerk/credentials";
import {
  OpenAIAdapter,
  StudioMockAdapter,
  ProviderError,
  type ProviderResult,
} from "@promptwerk/model-adapter/openai";
import type { ModelAdapter } from "@promptwerk/model-adapter";
import { ProductRepository } from "./repository";
import { requestBudget, calculateCost } from "./pricing";
export { ProductRepository } from "./repository";
export { calculateCost, requestBudget } from "./pricing";
export class ProductError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export function saveStudio(store: Store, input: unknown) {
  const data = studioInputSchema.parse(input);
  return store.transaction(() => {
    let projectId = data.projectId;
    if (!projectId) {
      if (!data.projectName)
        throw new ProductError("project", "Bitte einen Projektnamen eingeben.");
      projectId = uid();
      store.append(
        "project",
        projectId,
        { name: data.projectName, description: "" },
        projectId,
      );
    }
    const selected = data.instructionIds.map((id) => {
      const v = store.get(id);
      if (v.kind !== "instruction" || v.projectId !== projectId)
        throw new ProductError(
          "reference",
          "Instruktionsversion gehört zu einem anderen Projekt.",
        );
      return v;
    });
    if (
      canonical([
        ...selected.map((v) => v.payload),
        ...data.customInstructions,
      ]) !== canonical(data.source.instructions)
    )
      throw new ProductError(
        "instructions",
        "Instruktionen und ausgewählte Versionen stimmen nicht überein.",
      );
    function revise(
      kind: "context" | "requirement",
      payload: unknown,
      id?: string,
    ) {
      const old = id ? store.get(id) : undefined;
      if (old && (old.kind !== kind || old.projectId !== projectId))
        throw new ProductError(
          "reference",
          "Inhaltsversion gehört zu einem anderen Projekt.",
        );
      return old && canonical(old.payload) === canonical(payload)
        ? old
        : store.append(kind, projectId!, payload, old?.entityId);
    }
    const context = revise("context", data.source.context, data.contextId),
      requirement = revise(
        "requirement",
        { ...data.source.requirement, contextVersionId: context.id },
        data.requirementId,
      );
    const custom = data.customInstructions.map((i) =>
      store.append("instruction", projectId!, i),
    );
    const refs = {
        context: context.id,
        requirement: requirement.id,
        instructions: [...selected, ...custom].map((v) => v.id),
      },
      source = store.resolveSource(projectId, refs);
    const draft = renderStudio(source, data.taskType, data.outputFormat),
      resolved = data.finalText ?? draft;
    const payload = {
      source,
      refs,
      resolved,
      textHash: sha256(resolved),
      renderer: "studio-v1" as const,
      tags: data.tags,
      studio: {
        taskType: data.taskType,
        outputFormat: data.outputFormat,
        draft,
        manuallyEdited: resolved !== draft,
      },
    };
    const previous = data.entityId ? store.latest(data.entityId) : undefined;
    if (
      previous &&
      previous.kind === "prompt" &&
      previous.projectId === projectId &&
      canonical(previous.payload) === canonical(payload)
    )
      return previous;
    return store.append("prompt", projectId, payload, data.entityId);
  });
}
export type ExecutionRuntime = {
  id: string;
  active: Map<string, AbortController>;
};
export const createExecutionRuntime = (): ExecutionRuntime => ({
  id: uid(),
  active: new Map(),
});
export class ExecutionService {
  constructor(
    private repo: ProductRepository,
    private vault: CredentialVault,
    private runtime: ExecutionRuntime,
    private adapterFactory?: (
      settings: ProductSettings,
      key: string | undefined,
    ) => ModelAdapter,
  ) {}
  recoverInterrupted() {
    for (const e of this.repo.list())
      if (!e.outcome && !this.runtime.active.has(e.intent.id)) {
        if (
          e.intent.runtimeId !== this.runtime.id ||
          Date.now() - Date.parse(e.intent.createdAt) >
            e.intent.settings.timeoutMs + 10000
        )
          this.repo.finish(
            this.failure(
              e.intent.id,
              "uncertain",
              "interrupted",
              "Unterbrochene Anfrage: Ausgang und mögliche Kosten unbekannt. Keine automatische Wiederholung.",
            ),
          );
      }
  }
  private failure(
    id: string,
    status: "failed" | "uncertain" | "cancelled_uncertain",
    code: string,
    message: string,
    latencyMs: number | null = null,
  ): ExecutionOutcome {
    return {
      executionId: id,
      status,
      completedAt: new Date().toISOString(),
      latencyMs,
      reportedModel: null,
      providerRequestId: null,
      response: "",
      responseHash: sha256(""),
      usage: null,
      estimatedCost: null,
      providerBilledCost: null,
      costNote:
        "Keine verlässliche Kostenmessung. Mögliche Anbieterabrechnung separat prüfen.",
      error: { code, message },
      finishReason: null,
      sensitiveContentRedacted: false,
    };
  }
  summary() {
    this.recoverInterrupted();
    const day = new Date().toISOString().slice(0, 10),
      all = this.repo.list(),
      today = all.filter(
        (e) =>
          e.intent.createdAt.startsWith(day) && e.intent.provider === "openai",
      );
    const currencies = ["USD", "EUR"] as const;
    return {
      day,
      timezone: "UTC",
      unknown: today.filter(
        (e) => !e.outcome || e.outcome.estimatedCost === null,
      ).length,
      currencies: Object.fromEntries(
        currencies.map((currency) => [
          currency,
          today
            .filter((e) => e.intent.settings.currency === currency)
            .reduce(
              (sum, e) =>
                sum + (e.outcome?.estimatedCost ?? e.intent.reservedCost ?? 0),
              0,
            ),
        ]),
      ),
      count: all.length,
    };
  }
  cancel(id: string) {
    const controller = this.runtime.active.get(id);
    if (controller) {
      controller.abort();
      return {
        requested: true,
        warning:
          "Lokal abgebrochen; Anbieter-Verarbeitung und Kosten können fortbestehen.",
      };
    }
    return {
      requested: false,
      warning: "Keine aktive Anfrage gefunden. Verlauf prüfen.",
    };
  }
  async execute(input: {
    id: string;
    promptVersionId: string;
    approvePaid: boolean;
    approveUnknownPrice: boolean;
    settingsHash?: string;
  }) {
    this.recoverInterrupted();
    const old = this.repo.get(input.id);
    if (old) {
      if (old.intent.promptVersionId !== input.promptVersionId)
        throw new ProductError(
          "idempotency",
          "Diese Anfrage-ID gehört zu einem anderen Prompt.",
        );
      return old;
    }
    const store = this.repo.store,
      version = store.get(input.promptVersionId);
    if (version.kind !== "prompt")
      throw new ProductError(
        "prompt",
        "Gespeicherte Prompt-Version erforderlich.",
      );
    const prompt = payloadSchemas.prompt.parse(version.payload),
      settings = this.repo.settings(),
      budget = requestBudget(prompt.resolved, settings);
    if (
      input.settingsHash !== undefined &&
      input.settingsHash !== objectHash(settings)
    )
      throw new ProductError(
        "settings_changed",
        "Anbieter, Modell oder Ausführungsstandard wurden inzwischen geändert. Bitte aktualisieren und die Anfrage erneut bewusst bestätigen.",
      );
    if (settings.provider === "openai" && !input.approvePaid)
      throw new ProductError(
        "approval",
        "Bitte das Senden an OpenAI und mögliche Kosten ausdrücklich bestätigen.",
      );
    if (
      settings.provider === "openai" &&
      !budget.priceKnown &&
      (!settings.allowUnknownPrice || !input.approveUnknownPrice)
    )
      throw new ProductError(
        "price_unknown",
        "Preis nicht verfügbar. Tarif hinterlegen oder unbekannte Kosten ausdrücklich in Einstellungen und für diese Anfrage zulassen.",
      );
    if (
      budget.reservedCost !== null &&
      budget.reservedCost > settings.perRunLimit
    )
      throw new ProductError(
        "budget",
        "Konservative Kostenschätzung überschreitet das Limit pro Anfrage. Outputlimit oder Tarif prüfen.",
      );
    if (this.runtime.active.size)
      throw new ProductError(
        "busy",
        "Eine Anfrage läuft bereits. Bitte warten oder abbrechen.",
      );
    const key =
      settings.provider === "openai" ? this.vault.getOpenAIKey() : undefined;
    if (key && (prompt.resolved.includes(key) || settings.model.includes(key)))
      throw new ProductError(
        "secret_in_prompt",
        "API-Schlüssel darf nicht Bestandteil von Prompt oder Modell-ID sein.",
      );
    const controller = new AbortController(),
      started = performance.now();
    const intent = this.repo.begin({
      id: input.id,
      origin: "product",
      runtimeId: this.runtime.id,
      projectId: version.projectId,
      promptVersionId: version.id,
      provider: settings.provider,
      requestedModel: settings.model,
      prompt: prompt.resolved,
      promptHash: prompt.textHash,
      draftHash: sha256(prompt.studio?.draft ?? prompt.resolved),
      manuallyEdited: prompt.studio?.manuallyEdited ?? false,
      settings,
      estimatedInputTokens: budget.estimatedInputTokens,
      reservedCost: budget.reservedCost,
      createdAt: new Date().toISOString(),
      paidApproved: input.approvePaid,
      unknownPriceApproved: input.approveUnknownPrice,
    });
    this.runtime.active.set(input.id, controller);
    try {
      const adapter =
        this.adapterFactory?.(settings, key) ??
        (settings.provider === "openai"
          ? new OpenAIAdapter(key!)
          : new StudioMockAdapter());
      const result = (await adapter.generate({
        requestId: input.id,
        taskId: "product",
        model: settings.model,
        messages: [{ role: "user", content: intent.prompt }],
        parameters: { max_output_tokens: settings.maxOutputTokens },
        timeoutMs: settings.timeoutMs,
        signal: controller.signal,
      })) as ProviderResult;
      const usage = result.detailedUsage ?? null,
        cost =
          settings.provider === "mock"
            ? { value: 0, note: "Mock: keine API-Abrechnung." }
            : calculateCost(usage, settings.tariff, settings.model);
      this.repo.finish({
        executionId: input.id,
        status: result.status ?? "success",
        completedAt: new Date().toISOString(),
        latencyMs: result.latencyMs,
        reportedModel: result.actualModel ?? result.model,
        providerRequestId: result.providerRequestId,
        response: result.text,
        responseHash: sha256(result.text),
        usage,
        estimatedCost: cost.value,
        providerBilledCost: null,
        costNote: cost.note,
        error: null,
        finishReason: result.finishReason,
        sensitiveContentRedacted: result.sensitiveContentRedacted ?? false,
      });
    } catch (error) {
      const known = error instanceof ProviderError,
        code = known ? error.code : "unknown",
        status =
          known && error.code === "cancelled"
            ? "cancelled_uncertain"
            : known && !error.uncertain
              ? "failed"
              : "uncertain";
      const outcome = this.failure(
        input.id,
        status,
        code,
        known
          ? error.message
          : "Anfrage fehlgeschlagen; Ausgang unbekannt. Keine automatische Wiederholung.",
        performance.now() - started,
      );
      if (known) outcome.providerRequestId = error.requestId;
      this.repo.finish(outcome);
    } finally {
      this.runtime.active.delete(input.id);
    }
    return this.repo.get(input.id)!;
  }
}
