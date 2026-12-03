import type { z } from "zod";
import {
  productUsageSchema,
  tariffSchema,
  type ProductSettings,
} from "@promptwerk/domain/product";
export function calculateCost(
  usage: z.infer<typeof productUsageSchema> | null,
  tariff: z.infer<typeof tariffSchema> | null,
  model: string,
) {
  if (!tariff || tariff.model !== model || !usage)
    return { value: null, note: "Preis nicht verfügbar oder Usage unbekannt." };
  if ((usage.cacheWriteInput ?? 0) > 0)
    return {
      value: null,
      note: "Cache-Schreibkosten nicht gesondert im Tarif konfiguriert.",
    };
  const cached = usage.cachedInput ?? 0;
  const value =
    ((usage.input - cached) * tariff.inputPerMillion +
      cached * (tariff.cachedInputPerMillion ?? tariff.inputPerMillion) +
      usage.output * tariff.outputPerMillion) /
    1e6;
  return {
    value,
    note:
      cached > 0 && tariff.cachedInputPerMillion === null
        ? "Manueller Tarif; Cache-Tokens vorsichtig zum normalen Eingabepreis geschätzt."
        : "Lokale Berechnung aus Provider-Usage und manuell hinterlegtem Tarif; keine bestätigte Abbuchung.",
  };
}
export function requestBudget(prompt: string, settings: ProductSettings) {
  if (settings.provider === "mock")
    return {
      estimatedInputTokens: Math.ceil(Array.from(prompt).length / 4),
      reservedCost: 0,
      priceKnown: true,
    };
  const tariff = settings.tariff,
    applicable =
      tariff &&
      tariff.model === settings.model &&
      tariff.currency === settings.currency;
  // This is a conservative local guard, not a tokenizer or provider billing cap.
  const inputAllowance = Math.max(
    Math.ceil(Array.from(prompt).length / 4) * 2,
    new TextEncoder().encode(prompt).byteLength + 256,
  );
  return {
    estimatedInputTokens: Math.ceil(Array.from(prompt).length / 4),
    reservedCost: applicable
      ? (inputAllowance * tariff.inputPerMillion +
          settings.maxOutputTokens * tariff.outputPerMillion) /
        1e6
      : null,
    priceKnown: !!applicable,
  };
}
