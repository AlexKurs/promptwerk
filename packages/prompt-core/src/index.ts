import { inventory, renderStructured, renderProse } from "./render";
import { createHash } from "node:crypto";
import { renderStudio } from "./studio";
import {
  sourceSchema,
  type Source,
  type Pair,
  type Version,
  payloadSchemas,
} from "@promptwerk/domain";

export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  return (
    "{" +
    Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b, "en"))
      .map(([k, v]) => JSON.stringify(k) + ":" + canonical(v))
      .join(",") +
    "}"
  );
}
export function sha256(value: string | Buffer) {
  return createHash("sha256").update(value).digest("hex");
}
export function objectHash(value: unknown) {
  return sha256(canonical(value));
}
export function makePair(
  source: Source,
  refs: Pair["refs"],
  system = "",
): Pair {
  const a = renderProse(source),
    b = renderStructured(source);
  return {
    source,
    refs,
    system,
    a,
    b,
    inventory: inventory(source),
    aHash: sha256(a),
    bHash: sha256(b),
    renderer: "sections-v1",
    humanReview: "pending",
  };
}
export function verifyPayload(record: Version) {
  if (record.hash !== objectHash(record.payload))
    throw new Error("Prüfsumme der Version stimmt nicht.");
  if (record.kind === "prompt") {
    const p = payloadSchemas.prompt.parse(record.payload);
    const draft =
      p.renderer === "studio-v1" && p.studio
        ? renderStudio(p.source, p.studio.taskType, p.studio.outputFormat)
        : renderStructured(p.source);
    if (
      p.textHash !== sha256(p.resolved) ||
      (p.renderer === "sections-v1" &&
        (p.studio !== undefined || p.resolved !== draft)) ||
      (p.renderer === "studio-v1" &&
        (!p.studio ||
          p.studio.draft !== draft ||
          p.studio.manuallyEdited !== (p.resolved !== draft)))
    )
      throw new Error(
        "Prompt stimmt nicht mit eingefrorenen Inhalten überein.",
      );
  }
  if (record.kind === "pair") {
    const p = payloadSchemas.pair.parse(record.payload);
    if (
      p.b !== renderStructured(p.source) ||
      p.aHash !== sha256(p.a) ||
      p.bHash !== sha256(p.b) ||
      canonical(p.inventory) !== canonical(inventory(p.source))
    )
      throw new Error("Prompt-Paar ist inkonsistent.");
  }
}
export function estimate(
  text: string,
  tariff?: {
    model: string;
    currency: string;
    inputPerMillion: number;
    source: string;
    date: string;
  },
) {
  const tokens = Math.ceil(Array.from(text).length / 4);
  return {
    tokens,
    method: "Zeichen / 4 (grobe lokale Heuristik, kein Tokenizer)",
    model: tariff?.model ?? null,
    tariff: tariff ?? null,
    inputCost: tariff ? (tokens / 1e6) * tariff.inputPerMillion : null,
    outputCost: null,
    providerUsage: null,
  };
}
export function lineDiff(a: string, b: string) {
  const left = a.split("\n"),
    right = b.split("\n");
  // Bounded LCS; avoid quadratic memory on large pasted requirements.
  if (left.length * right.length > 250000)
    return [
      { type: "removed", text: a },
      { type: "added", text: b },
    ];
  const dp = Array.from(
    { length: left.length + 1 },
    () => new Uint32Array(right.length + 1),
  );
  for (let i = left.length - 1; i >= 0; i--)
    for (let j = right.length - 1; j >= 0; j--)
      dp[i][j] =
        left[i] === right[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
  let i = 0,
    j = 0;
  const out: { type: string; text: string }[] = [];
  while (i < left.length || j < right.length) {
    if (i < left.length && j < right.length && left[i] === right[j]) {
      out.push({ type: "same", text: left[i++] });
      j++;
    } else if (
      j < right.length &&
      (i === left.length || dp[i][j + 1] >= dp[i + 1][j])
    )
      out.push({ type: "added", text: right[j++] });
    else out.push({ type: "removed", text: left[i++] });
  }
  return out;
}

export { inventory, renderStructured, renderProse } from "./render";
