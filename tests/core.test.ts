import { describe, it, expect } from "vitest";
import { emptyContext, emptyRequirement } from "@promptwerk/domain";
import {
  renderStructured,
  makePair,
  inventory,
  sha256,
  estimate,
  lineDiff,
  objectHash,
  canonical,
} from "@promptwerk/prompt-core";
import {
  extract,
  MockAdapter,
  configuredAdapter,
} from "@promptwerk/model-adapter";
const source = {
  context: {
    ...emptyContext,
    stack: "TypeScript 🧪",
    constraints: "Keine Pakete\nKeine Änderungen",
  },
  requirement: {
    ...emptyRequirement,
    original: "Wert < 3 & > 1",
    acceptance: "Randfälle prüfen",
    examples: "0 → Fehler",
    questions: "Unicode?",
  },
  instructions: [
    { name: "Rolle", category: "role" as const, text: "Du bist Entwickler." },
    { name: "Format", category: "format" as const, text: "Nur TypeScript." },
  ],
};
describe("prompt core", () => {
  it("renders deterministically and retains every inventory item verbatim in A and B", () => {
    const p = makePair(source, {
      context: "c",
      requirement: "r",
      instructions: ["i", "j"],
    });
    expect(renderStructured(source)).toBe(p.b);
    for (const i of inventory(source)) {
      expect(p.a).toContain(i.text);
      expect(p.b).toContain(i.text);
    }
    expect(p.aHash).toBe(sha256(p.a));
    expect(p.humanReview).toBe("pending");
    expect(p.system).toBe("");
  });
  it("does not silently insert quality instructions or fill open questions", () => {
    const text = renderStructured({ ...source, instructions: [] });
    expect(text).not.toContain("Du bist Entwickler.");
    expect(text).toContain("Unicode?");
    expect(text).not.toContain("chain of thought");
  });
  it("is independent of object-key order and sensitive to actual text changes", () => {
    expect(canonical({ b: 2, a: 1 })).toBe(canonical({ a: 1, b: 2 }));
    expect(objectHash({ text: "x\n" })).not.toBe(objectHash({ text: "x" }));
  });
  it("keeps unknown cost and provider usage missing rather than zero", () => {
    const e = estimate("12345678");
    expect(e.tokens).toBe(2);
    expect(e.inputCost).toBeNull();
    expect(e.providerUsage).toBeNull();
    expect(e.model).toBeNull();
  });
  it("can calculate with an explicitly supplied tariff without pretending it is current", () => {
    expect(
      estimate("abcd", {
        model: "fixture-model",
        currency: "EUR",
        inputPerMillion: 2,
        source: "synthetic tariff",
        date: "2026-10-26",
      }).inputCost,
    ).toBe(0.000002);
  });
  it("line comparison reconstructs both originals", () => {
    const d = lineDiff("a\nb\nc", "a\nx\nc");
    expect(
      d
        .filter((x) => x.type !== "added")
        .map((x) => x.text)
        .join("\n"),
    ).toBe("a\nb\nc");
    expect(
      d
        .filter((x) => x.type !== "removed")
        .map((x) => x.text)
        .join("\n"),
    ).toBe("a\nx\nc");
  });
});
describe("model boundary", () => {
  it("extracts one exact code block and documents normalization", () => {
    expect(extract("```ts\r\nexport function solve() {}\r\n```").code).toBe(
      "export function solve() {}\n",
    );
  });
  it.each([
    "",
    "```ts\nx\n```\n```ts\ny\n```",
    "Explanation\n```ts\nx\n```",
    "```python\nx\n```",
  ])("rejects ambiguous response %s", (text) =>
    expect(() => extract(text)).toThrow(),
  );
  it("does not activate an unapproved provider", () =>
    expect(() => configuredAdapter("real")).toThrow("not enabled"));
  it("mock has no fabricated provider usage", async () => {
    const result = await new MockAdapter().generate({
      model: "mock-deterministic-v1",
      requestId: "id",
      taskId: "x",
      messages: [],
      parameters: {},
      timeoutMs: 100,
    });
    expect(result.provider).toBe("mock");
    expect(result.usage).toBeNull();
    expect(result.cost).toBe(0);
  });
});
