import { Store, uid } from "@promptwerk/storage";
import { objectHash, canonical, sha256 } from "@promptwerk/prompt-core";
import { payloadSchemas } from "@promptwerk/domain";
import {
  productSettingsSchema,
  defaultProductSettings,
  executionIntentSchema,
  executionOutcomeSchema,
  type ProductSettings,
  type ProductExecution,
  type ExecutionIntent,
  type ExecutionOutcome,
} from "@promptwerk/domain/product";
export class ProductRepository {
  constructor(readonly store: Store) {}
  private decode(row: { payload: string; hash: string }) {
    const p = JSON.parse(row.payload);
    if (objectHash(p) !== row.hash)
      throw new Error("Produktdaten-Prüfsumme ungültig.");
    return p;
  }
  settings() {
    const row = this.store.sqlite
      .prepare(
        "SELECT payload,hash FROM product_settings ORDER BY rowid DESC LIMIT 1",
      )
      .get() as { payload: string; hash: string } | undefined;
    return row
      ? productSettingsSchema.parse(this.decode(row))
      : structuredClone(defaultProductSettings);
  }
  saveSettings(input: unknown) {
    const settings = productSettingsSchema.parse(input);
    if (
      settings.provider === "mock" &&
      settings.model !== "mock-deterministic-v1"
    )
      throw new Error("Für Mock bitte das Mock-Modell auswählen.");
    if (settings.tariff && settings.tariff.currency !== settings.currency)
      throw new Error("Tarif- und Limitwährung müssen übereinstimmen.");
    this.store.sqlite
      .prepare(
        "INSERT INTO product_settings(id,created_at,payload,hash) VALUES(?,?,?,?)",
      )
      .run(
        uid(),
        new Date().toISOString(),
        canonical(settings),
        objectHash(settings),
      );
    return settings;
  }
  list(): ProductExecution[] {
    const rows = this.store.sqlite
      .prepare(
        "SELECT payload,hash FROM product_executions ORDER BY rowid DESC",
      )
      .all() as { payload: string; hash: string }[];
    return rows.map((row) => {
      const intent = executionIntentSchema.parse(this.decode(row));
      if (sha256(intent.prompt) !== intent.promptHash)
        throw new Error("Prompt-Prüfsumme ungültig.");
      const end = this.store.sqlite
        .prepare(
          "SELECT payload,hash FROM product_outcomes WHERE execution_id=?",
        )
        .get(intent.id) as { payload: string; hash: string } | undefined;
      const outcome = end
        ? executionOutcomeSchema.parse(this.decode(end))
        : null;
      if (outcome && sha256(outcome.response) !== outcome.responseHash)
        throw new Error("Antwort-Prüfsumme ungültig.");
      return { intent, outcome };
    });
  }
  get(id: string) {
    return this.list().find((e) => e.intent.id === id);
  }
  begin(input: ExecutionIntent) {
    const intent = executionIntentSchema.parse(input);
    const p = this.store.get(intent.promptVersionId);
    if (p.kind !== "prompt" || p.projectId !== intent.projectId)
      throw new Error("Ungültige Prompt-Zuordnung.");
    const saved = payloadSchemas.prompt.parse(p.payload);
    if (
      intent.prompt !== saved.resolved ||
      intent.promptHash !== saved.textHash ||
      sha256(intent.prompt) !== intent.promptHash
    )
      throw new Error(
        "Ausführung muss den exakt gespeicherten Prompt verwenden.",
      );
    this.store.sqlite
      .prepare(
        "INSERT INTO product_executions(id,prompt_version_id,created_at,payload,hash) VALUES(?,?,?,?,?)",
      )
      .run(
        intent.id,
        intent.promptVersionId,
        intent.createdAt,
        canonical(intent),
        objectHash(intent),
      );
    return intent;
  }
  finish(input: ExecutionOutcome) {
    const outcome = executionOutcomeSchema.parse(input);
    if (sha256(outcome.response) !== outcome.responseHash)
      throw new Error("Antwort-Prüfsumme ungültig.");
    this.store.sqlite
      .prepare(
        "INSERT INTO product_outcomes(execution_id,created_at,payload,hash) VALUES(?,?,?,?)",
      )
      .run(
        outcome.executionId,
        outcome.completedAt,
        canonical(outcome),
        objectHash(outcome),
      );
    return outcome;
  }
}
