import { z } from "zod";
import { sha256, canonical } from "@promptwerk/prompt-core";
import type { GenerateRequest, GenerateResult, ModelAdapter } from "./index";
import { productUsageSchema } from "@promptwerk/domain/product";

export type ProviderErrorCode =
  | "authentication"
  | "quota"
  | "rate_limit"
  | "model_unavailable"
  | "unsupported_parameters"
  | "network"
  | "timeout"
  | "cancelled"
  | "provider"
  | "invalid_response";
const messages: Record<ProviderErrorCode, string> = {
  authentication: "API-Schlüssel ungültig oder ohne Berechtigung.",
  quota: "OpenAI meldet ein Guthaben- oder Kontingentproblem.",
  rate_limit:
    "OpenAI-Anfragelimit erreicht. Kein automatischer Wiederholungsversuch.",
  model_unavailable:
    "Modell nicht verfügbar oder für diesen API-Aufruf nicht freigegeben.",
  unsupported_parameters:
    "Modell oder Parameter werden für diese Responses-Anfrage nicht unterstützt.",
  network: "Netzwerkfehler. Der Ausgang der Anfrage kann unbekannt sein.",
  timeout:
    "Zeitlimit erreicht. OpenAI kann die Anfrage bereits verarbeitet haben.",
  cancelled:
    "Lokal abgebrochen. Verarbeitung und Kosten beim Anbieter können fortbestehen.",
  provider: "Anbieterfehler. Bitte Verlauf und OpenAI-Konto prüfen.",
  invalid_response:
    "Unerwartete Anbieterantwort; der Ausgang bleibt ungeklärt.",
};
export class ProviderError extends Error {
  constructor(
    public code: ProviderErrorCode,
    public uncertain: boolean,
    public requestId: string | null = null,
    public retryAfterMs: number | null = null,
  ) {
    super(messages[code]);
  }
}
export type ProviderResult = GenerateResult & {
  actualModel?: string;
  detailedUsage?: z.infer<typeof productUsageSchema> | null;
  status?: "success" | "incomplete" | "refused";
  sensitiveContentRedacted?: boolean;
};
const parameterSchema = z
  .object({ max_output_tokens: z.number().int().min(16).max(32000) })
  .strict();
const responseSchema = z
  .object({
    id: z.string(),
    model: z.string(),
    status: z.string(),
    output: z.array(
      z
        .object({
          type: z.string(),
          content: z
            .array(
              z
                .object({
                  type: z.string(),
                  text: z.string().optional(),
                  refusal: z.string().optional(),
                })
                .passthrough(),
            )
            .optional(),
        })
        .passthrough(),
    ),
    usage: z
      .object({
        input_tokens: z.number().int().nonnegative(),
        output_tokens: z.number().int().nonnegative(),
        input_tokens_details: z
          .object({
            cached_tokens: z.number().int().nonnegative().optional(),
            cache_write_tokens: z.number().int().nonnegative().optional(),
          })
          .passthrough()
          .optional(),
        output_tokens_details: z
          .object({
            reasoning_tokens: z.number().int().nonnegative().optional(),
          })
          .passthrough()
          .optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
    incomplete_details: z
      .object({ reason: z.string().optional() })
      .passthrough()
      .nullable()
      .optional(),
    error: z.unknown().optional(),
  })
  .passthrough();
function safeId(value: string | null) {
  return value && /^[A-Za-z0-9_-]{1,200}$/.test(value) ? value : null;
}
export class OpenAIAdapter implements ModelAdapter {
  readonly provider = "openai";
  constructor(
    private apiKey: string,
    private transport: typeof fetch = fetch,
  ) {}
  private async call(
    path: "/responses" | "/models",
    options: {
      body?: unknown;
      timeoutMs: number;
      signal?: AbortSignal;
      requestId?: string;
    },
  ) {
    const timeout = AbortSignal.timeout(options.timeoutMs),
      signal = options.signal
        ? AbortSignal.any([timeout, options.signal])
        : timeout;
    if (options.signal?.aborted) throw new ProviderError("cancelled", false);
    try {
      const response = await this.transport(
        `https://api.openai.com/v1${path}`,
        {
          method: options.body ? "POST" : "GET",
          redirect: "error",
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            ...(options.body ? { "Content-Type": "application/json" } : {}),
            ...(options.requestId
              ? { "X-Client-Request-Id": options.requestId }
              : {}),
          },
          body: options.body ? JSON.stringify(options.body) : undefined,
          signal,
          cache: "no-store",
        },
      );
      const headerId = response.headers.get("x-request-id"),
        requestId = headerId?.includes(this.apiKey) ? null : safeId(headerId);
      const raw = await response.text();
      if (raw.length > 2_000_000)
        throw new ProviderError("invalid_response", !!options.body, requestId);
      let data: unknown;
      try {
        data = JSON.parse(raw);
      } catch {
        throw new ProviderError("invalid_response", !!options.body, requestId);
      }
      if (!response.ok) {
        const code = (data as { error?: { code?: unknown } })?.error?.code;
        const kind: ProviderErrorCode =
          response.status === 401 || response.status === 403
            ? "authentication"
            : response.status === 429
              ? [
                  "insufficient_quota",
                  "credit_balance_exhausted",
                  "organization_spend_limit_exceeded",
                  "project_spend_limit_exceeded",
                  "organization_usage_limit_exceeded",
                ].includes(String(code))
                ? "quota"
                : "rate_limit"
              : response.status === 404
                ? "model_unavailable"
                : response.status === 400
                  ? "unsupported_parameters"
                  : "provider";
        throw new ProviderError(
          kind,
          response.status >= 500 && !!options.body,
          requestId,
          [429, 503].includes(response.status)
            ? retryAfter(response.headers.get("retry-after"))
            : null,
        );
      }
      return { data, raw, requestId };
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (timeout.aborted) throw new ProviderError("timeout", !!options.body);
      if (options.signal?.aborted)
        throw new ProviderError("cancelled", !!options.body);
      throw new ProviderError("network", !!options.body);
    }
  }
  async listModels(signal?: AbortSignal) {
    const { data } = await this.call("/models", { timeoutMs: 15000, signal });
    const parsed = z
      .object({
        data: z
          .array(z.object({ id: z.string().min(1).max(200) }).passthrough())
          .max(10000),
      })
      .passthrough()
      .safeParse(data);
    if (!parsed.success) throw new ProviderError("invalid_response", false);
    return [...new Set(parsed.data.data.map((m) => m.id))]
      .filter((id) => !id.includes(this.apiKey))
      .sort();
  }
  async generate(request: GenerateRequest): Promise<ProviderResult> {
    const parameters = parameterSchema.safeParse(request.parameters);
    if (!parameters.success)
      throw new ProviderError("unsupported_parameters", false);
    if (
      !request.model.trim() ||
      request.messages.some((m) => m.content.includes(this.apiKey))
    )
      throw new ProviderError("unsupported_parameters", false);
    const started = performance.now();
    const { data, raw, requestId } = await this.call("/responses", {
      body: {
        model: request.model,
        input: request.messages,
        store: false,
        stream: false,
        max_output_tokens: parameters.data.max_output_tokens,
      },
      timeoutMs: request.timeoutMs,
      signal: request.signal,
      requestId: request.requestId,
    });
    const parsed = responseSchema.safeParse(data);
    if (!parsed.success)
      throw new ProviderError("invalid_response", true, requestId);
    const result = parsed.data;
    if (!["completed", "incomplete"].includes(result.status))
      throw new ProviderError("provider", true, requestId);
    const parts = result.output
        .filter((o) => o.type === "message")
        .flatMap((o) => o.content ?? []),
      refused = parts.some((p) => p.type === "refusal");
    const rawText = parts
      .filter((p) => p.type === "output_text" || p.type === "refusal")
      .map((p) => p.text ?? p.refusal ?? "")
      .join("");
    if (result.status === "completed" && !refused && !rawText)
      throw new ProviderError("invalid_response", true, requestId);
    if (rawText.length > 50000)
      throw new ProviderError("invalid_response", true, requestId);
    const redact = (s: string) =>
        s.replaceAll(this.apiKey, "[API-Schlüssel entfernt]"),
      text = redact(rawText),
      usage = result.usage;
    const detailedUsage = usage
      ? productUsageSchema.parse({
          input: usage.input_tokens,
          output: usage.output_tokens,
          cachedInput: usage.input_tokens_details?.cached_tokens ?? null,
          cacheWriteInput:
            usage.input_tokens_details?.cache_write_tokens ?? null,
          reasoningOutput:
            usage.output_tokens_details?.reasoning_tokens ?? null,
          source: "provider",
        })
      : null;
    if (
      detailedUsage &&
      detailedUsage.cachedInput !== null &&
      detailedUsage.cachedInput > detailedUsage.input
    )
      throw new ProviderError("invalid_response", true, requestId);
    return {
      provider: "openai",
      model: request.model,
      actualModel: redact(result.model),
      providerRequestId: requestId,
      rawResponse: redact(raw),
      text,
      usage: usage
        ? {
            input: usage.input_tokens,
            output: usage.output_tokens,
            source: "provider",
          }
        : null,
      detailedUsage,
      finishReason: refused
        ? "refusal"
        : result.status === "incomplete"
          ? (result.incomplete_details?.reason ?? "incomplete")
          : "completed",
      status: refused
        ? "refused"
        : result.status === "incomplete"
          ? "incomplete"
          : "success",
      latencyMs: Math.max(0, performance.now() - started),
      cost: null,
      sensitiveContentRedacted: raw.includes(this.apiKey),
    };
  }
}
function retryAfter(value: string | null) {
  if (!value) return null;
  const milliseconds = /^\d+(?:\.\d+)?$/.test(value)
    ? Number(value) * 1000
    : Date.parse(value) - Date.now();
  return Number.isFinite(milliseconds) && milliseconds > 0
    ? Math.min(Math.ceil(milliseconds), 8.64e15 - Date.now() - 1000)
    : null;
}
export class StudioMockAdapter implements ModelAdapter {
  readonly provider = "mock";
  async generate(request: GenerateRequest): Promise<ProviderResult> {
    if (request.signal?.aborted) throw new ProviderError("cancelled", false);
    if (
      request.model !== "mock-deterministic-v1" ||
      !parameterSchema.safeParse(request.parameters).success
    )
      throw new ProviderError("unsupported_parameters", false);
    const text =
      'Synthetische Mock-Antwort · kein echtes Modell\n\n```typescript\n// Demonstration: Diesen Text durch eine echte KI-Anfrage ersetzen.\nexport function example(): string {\n  return "Prompt erfolgreich übergeben";\n}\n```';
    return {
      provider: "mock",
      model: request.model,
      actualModel: request.model,
      providerRequestId: `mock-${request.requestId}`,
      rawResponse: canonical({
        provider: "mock",
        origin: "product-mock",
        text,
      }),
      text,
      usage: null,
      detailedUsage: null,
      finishReason: "mock",
      status: "success",
      latencyMs: 0,
      cost: 0,
    };
  }
}
