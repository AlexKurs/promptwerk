import { describe, it, expect, vi } from "vitest";
import { OpenAIAdapter, ProviderError } from "@promptwerk/model-adapter/openai";
import type { GenerateRequest } from "@promptwerk/model-adapter";
const key = "fixture-openai-secret-do-not-print";
const request: GenerateRequest = {
  requestId: "fixture-request",
  taskId: "product",
  model: "fixture-responses-model",
  messages: [{ role: "user", content: "  Exact prompt\nconst x = 1;\n" }],
  parameters: { max_output_tokens: 128 },
  timeoutMs: 1000,
};
const response = {
  id: "resp_fixture",
  model: "fixture-actual-model",
  status: "completed",
  output: [
    { type: "reasoning" },
    {
      type: "message",
      content: [
        { type: "output_text", text: "one\n" },
        { type: "output_text", text: "two" },
      ],
    },
  ],
  usage: {
    input_tokens: 20,
    output_tokens: 10,
    input_tokens_details: { cached_tokens: 5 },
    output_tokens_details: { reasoning_tokens: 3 },
  },
};
describe("OpenAI HTTP adapter with mocked transport only", () => {
  it("sends exact text/model, store:false, no sampling or tools, and parses usage from all text items", async () => {
    const transport = vi.fn(
      async () =>
        new Response(JSON.stringify(response), {
          status: 200,
          headers: { "x-request-id": "req_fixture" },
        }),
    );
    const result = await new OpenAIAdapter(
      key,
      transport as typeof fetch,
    ).generate(request);
    expect(transport).toHaveBeenCalledTimes(1);
    const [url, options] = transport.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://api.openai.com/v1/responses");
    const body = JSON.parse(String(options.body));
    expect(body).toEqual({
      model: request.model,
      input: request.messages,
      store: false,
      stream: false,
      max_output_tokens: 128,
    });
    expect(body).not.toHaveProperty("temperature");
    expect(body).not.toHaveProperty("tools");
    expect(result.text).toBe("one\ntwo");
    expect(result.actualModel).toBe("fixture-actual-model");
    expect(result.detailedUsage).toMatchObject({
      input: 20,
      output: 10,
      cachedInput: 5,
      reasoningOutput: 3,
    });
    expect(result.cost).toBeNull();
    expect(JSON.stringify(result)).not.toContain(key);
  });
  it("connection discovery checks authentication with GET models without generating", async () => {
    const transport = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            data: [
              { id: "fixture-visible-model" },
              { id: "fixture-visible-model" },
            ],
          }),
        ),
    );
    expect(
      await new OpenAIAdapter(key, transport as typeof fetch).listModels(),
    ).toEqual(["fixture-visible-model"]);
    const [url, options] = transport.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://api.openai.com/v1/models");
    expect(options.method).toBe("GET");
    expect(options.body).toBeUndefined();
  });
  it.each([
    [401, "invalid_api_key", "authentication"],
    [429, "credit_balance_exhausted", "quota"],
    [429, "rate_limit_exceeded", "rate_limit"],
    [404, "model_not_found", "model_unavailable"],
    [400, "unsupported_parameter", "unsupported_parameters"],
    [500, "server_error", "provider"],
  ])(
    "classifies %s without echoing provider error text or retrying",
    async (status, code, expected) => {
      const transport = vi.fn(
        async () =>
          new Response(
            JSON.stringify({ error: { code, message: `Echo ${key}` } }),
            { status: Number(status) },
          ),
      );
      let error: unknown;
      try {
        await new OpenAIAdapter(key, transport as typeof fetch).generate(
          request,
        );
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(ProviderError);
      expect((error as ProviderError).code).toBe(expected);
      expect((error as Error).message).not.toContain(key);
      expect(transport).toHaveBeenCalledTimes(1);
    },
  );
  it("rejects unsupported sampling before sending and preserves incomplete/refused output", async () => {
    const transport = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            ...response,
            status: "incomplete",
            incomplete_details: { reason: "max_output_tokens" },
          }),
        ),
    );
    const adapter = new OpenAIAdapter(key, transport as typeof fetch);
    await expect(
      adapter.generate({ ...request, parameters: { temperature: 1 } }),
    ).rejects.toMatchObject({ code: "unsupported_parameters" });
    expect(transport).not.toHaveBeenCalled();
    expect((await adapter.generate(request)).status).toBe("incomplete");
    const refused = new OpenAIAdapter(
      key,
      async () =>
        new Response(
          JSON.stringify({
            ...response,
            output: [
              {
                type: "message",
                content: [{ type: "refusal", refusal: "Fixture refusal" }],
              },
            ],
          }),
        ),
    );
    expect((await refused.generate(request)).status).toBe("refused");
  });
  it("records timeout/cancellation as uncertain after dispatch, without implicit retries", async () => {
    const transport = vi.fn(
      (_url: unknown, options?: RequestInit) =>
        new Promise<Response>((_r, reject) =>
          options?.signal?.addEventListener(
            "abort",
            () => reject(new Error(`Network ${key}`)),
            { once: true },
          ),
        ),
    );
    await expect(
      new OpenAIAdapter(key, transport as typeof fetch).generate({
        ...request,
        timeoutMs: 20,
      }),
    ).rejects.toMatchObject({ code: "timeout", uncertain: true });
    expect(transport).toHaveBeenCalledTimes(1);
    const controller = new AbortController(),
      pending = new OpenAIAdapter(key, transport as typeof fetch).generate({
        ...request,
        signal: controller.signal,
      });
    controller.abort();
    await expect(pending).rejects.toMatchObject({
      code: "cancelled",
      uncertain: true,
    });
    expect(transport).toHaveBeenCalledTimes(2);
    const notSent = vi.fn();
    await expect(
      new OpenAIAdapter(key, notSent).generate({
        ...request,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: "cancelled", uncertain: false });
    expect(notSent).not.toHaveBeenCalled();
  });
  it("handles malformed responses/network errors and redacts secrets even in response metadata", async () => {
    const malformed = new OpenAIAdapter(
      key,
      async () => new Response("invalid JSON"),
    );
    await expect(malformed.generate(request)).rejects.toMatchObject({
      code: "invalid_response",
      uncertain: true,
    });
    const network = new OpenAIAdapter(key, async () => {
      throw new Error(key);
    });
    await expect(network.generate(request)).rejects.toMatchObject({
      code: "network",
      uncertain: true,
    });
    const echo = new OpenAIAdapter(
      key,
      async () =>
        new Response(
          JSON.stringify({
            ...response,
            model: key,
            output: [
              {
                type: "message",
                content: [{ type: "output_text", text: key }],
              },
            ],
          }),
          { headers: { "x-request-id": key } },
        ),
    );
    const result = await echo.generate(request);
    expect(JSON.stringify(result)).not.toContain(key);
    expect(result.sensitiveContentRedacted).toBe(true);
    expect(result.providerRequestId).toBeNull();
  });
});
