import { sha256, canonical } from "@promptwerk/prompt-core";
import type { z } from "zod";
import { usageSchema } from "@promptwerk/domain";
export type GenerateRequest = {
  requestId: string;
  taskId: string;
  model: string;
  messages: { role: "system" | "user"; content: string }[];
  parameters: Record<string, unknown>;
  timeoutMs: number;
  signal?: AbortSignal;
};
export type GenerateResult = {
  provider: string;
  model: string;
  providerRequestId: string | null;
  rawResponse: string;
  text: string;
  usage: z.infer<typeof usageSchema> | null;
  finishReason: string;
  latencyMs: number;
  cost: number | null;
};
export interface ModelAdapter {
  readonly provider: string;
  generate(request: GenerateRequest): Promise<GenerateResult>;
}
export class TransportError extends Error {
  constructor(
    public outcome: "definite_failure" | "uncertain",
    message: string,
  ) {
    super(message);
  }
}
export class MockAdapter implements ModelAdapter {
  readonly provider = "mock";
  constructor(private fixtures: Record<string, string> = {}) {}
  async generate(request: GenerateRequest): Promise<GenerateResult> {
    if (
      request.model !== "mock-deterministic-v1" ||
      Object.keys(request.parameters).length
    )
      throw new Error("Unsupported mock model or parameters");
    const text =
      this.fixtures[request.taskId] ??
      "export function solve(input: number) { return input; }";
    const rawResponse = canonical({
      provider: "mock",
      dataOrigin: "synthetic",
      requestId: request.requestId,
      text,
    });
    return {
      provider: "mock",
      model: request.model,
      providerRequestId: `mock-${sha256(rawResponse).slice(0, 16)}`,
      rawResponse,
      text,
      usage: null,
      finishReason: "stop",
      latencyMs: 0,
      cost: 0,
    };
  }
}
export function configuredAdapter(
  provider = process.env.MODEL_PROVIDER ?? "mock",
): ModelAdapter {
  if (provider !== "mock")
    throw new Error(
      "Real provider is not enabled. Select and approve a provider/model, then implement and review the server-only adapter. No request was sent.",
    );
  return new MockAdapter();
}
export function extract(text: string) {
  const normalized = text.replace(/\r\n/g, "\n");
  const fences = [...normalized.matchAll(/```([^\n]*)\n([\s\S]*?)```/g)];
  if (fences.length > 1)
    throw new Error("Mehrere Codeblöcke: Extraktion abgelehnt.");
  if (fences.length === 1) {
    if (!/^(typescript|ts|javascript|js)?\s*$/.test(fences[0][1]))
      throw new Error("Unerwartete Codeblocksprache.");
    const outside = normalized.replace(fences[0][0], "").trim();
    if (outside) throw new Error("Zusätzlicher Text außerhalb der Quelldatei.");
    return {
      code: fences[0][2],
      hash: sha256(fences[0][2]),
      normalization: "CRLF to LF; single fence removed",
    };
  }
  if (normalized.includes("```") || !normalized.trim())
    throw new Error("Leere oder mehrdeutige Antwort.");
  return {
    code: normalized,
    hash: sha256(normalized),
    normalization: "CRLF to LF",
  };
}
