"use client";
import { useEffect, useState } from "react";
import type { ProductSettings } from "@promptwerk/domain/product";
import LegacyWorkspace from "../legacy-workspace";
import { productApi, money } from "./shared";
export type VaultStatus = {
  initialized: boolean;
  configured: boolean;
  unlocked: boolean;
  source: string;
  expiresAt: string | null;
};
export default function Settings({
  settings,
  vault,
  spending,
  environment,
  onRefresh,
}: {
  settings: ProductSettings;
  vault: VaultStatus;
  spending: {
    day: string;
    timezone: string;
    unknown: number;
    currencies: Record<string, number>;
    count: number;
  };
  environment: { node: string; migration: number };
  onRefresh: () => Promise<void>;
}) {
  const [form, setForm] = useState(settings),
    [models, setModels] = useState<string[]>([]),
    [manual, setManual] = useState(true),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(""),
    [error, setError] = useState(""),
    [connection, setConnection] = useState<string | null>(null);
  const [prices, setPrices] = useState({
    enabled: !!settings.tariff,
    input: String(settings.tariff?.inputPerMillion ?? ""),
    output: String(settings.tariff?.outputPerMillion ?? ""),
    cached:
      settings.tariff?.cachedInputPerMillion == null
        ? ""
        : String(settings.tariff.cachedInputPerMillion),
    source: settings.tariff?.source ?? "",
  });
  useEffect(() => {
    setForm(settings);
    setPrices({
      enabled: !!settings.tariff,
      input: String(settings.tariff?.inputPerMillion ?? ""),
      output: String(settings.tariff?.outputPerMillion ?? ""),
      cached:
        settings.tariff?.cachedInputPerMillion == null
          ? ""
          : String(settings.tariff.cachedInputPerMillion),
      source: settings.tariff?.source ?? "",
    });
  }, [JSON.stringify(settings)]);
  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setNotice("");
    setError("");
    try {
      await fn();
      await onRefresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function secretSubmit(
    event: React.FormEvent<HTMLFormElement>,
    action: "vault-create" | "vault-unlock" | "vault-replace",
  ) {
    event.preventDefault();
    const formElement = event.currentTarget,
      data = new FormData(formElement),
      passphrase = String(data.get("passphrase") ?? ""),
      confirmation = String(data.get("confirmation") ?? ""),
      apiKey = String(data.get("apiKey") ?? "");
    formElement.reset();
    if (action === "vault-create" && passphrase !== confirmation) {
      setError("Die Master-Passwörter stimmen nicht überein.");
      return;
    }
    void act(async () => {
      await productApi({
        action,
        ...(action === "vault-create"
          ? { passphrase, apiKey }
          : action === "vault-unlock"
            ? { passphrase }
            : { apiKey }),
      });
      setConnection(null);
      setNotice(
        action === "vault-unlock"
          ? "Schlüsselspeicher entsperrt."
          : action === "vault-create"
            ? "API-Schlüssel verschlüsselt gespeichert. Verbindung noch nicht geprüft."
            : "API-Schlüssel ersetzt. Verbindung erneut prüfen.",
      );
    });
  }
  return (
    <div className="settings-layout">
      <div aria-live="polite">
        {notice && <p className="notice">{notice}</p>}
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <section className="panel">
        <div className="panel-heading">
          <h2>KI-Anbieter</h2>
          <span className="pill">
            {vault.configured
              ? vault.unlocked
                ? "Schlüssel verfügbar"
                : "Schlüssel gespeichert · gesperrt"
              : "Kein API-Schlüssel"}
          </span>
        </div>
        <p>
          Mock funktioniert vollständig offline. OpenAI wird ausschließlich für
          bewusst gestartete Anfragen verwendet.
        </p>
        <div className="two-columns">
          <div>
            <h3>OpenAI sicher verbinden</h3>
            <p className="helper">
              Der API-Schlüssel wird mit AES-256-GCM und einem aus deinem
              Master-Passwort abgeleiteten Schlüssel verschlüsselt. Das
              Master-Passwort wird nicht gespeichert; nur der abgeleitete
              Entschlüsselungsschlüssel bleibt vorübergehend im Arbeitsspeicher.
              Nach Neustart oder 15 Minuten ohne Schlüsselzugriff erneut
              entsperren.
            </p>
            {!vault.initialized && (
              <form onSubmit={(e) => secretSubmit(e, "vault-create")}>
                <label className="field">
                  <span>API-Schlüssel *</span>
                  <input
                    type="password"
                    name="apiKey"
                    autoComplete="off"
                    minLength={12}
                    maxLength={512}
                    required
                  />
                </label>
                <label className="field">
                  <span>Neues Master-Passwort *</span>
                  <input
                    type="password"
                    name="passphrase"
                    autoComplete="off"
                    minLength={12}
                    maxLength={1024}
                    required
                  />
                  <small>
                    Mindestens 12 Zeichen; eine lange, einzigartige Passphrase
                    wählen. Ohne dieses Passwort ist der gespeicherte Schlüssel
                    nicht wiederherstellbar.
                  </small>
                </label>
                <label className="field">
                  <span>Master-Passwort wiederholen *</span>
                  <input
                    type="password"
                    name="confirmation"
                    autoComplete="off"
                    minLength={12}
                    required
                  />
                </label>
                <button type="submit" className="primary" disabled={busy}>
                  Schlüssel verschlüsselt speichern
                </button>
              </form>
            )}
            {vault.initialized && !vault.unlocked && (
              <form onSubmit={(e) => secretSubmit(e, "vault-unlock")}>
                <label className="field">
                  <span>Master-Passwort *</span>
                  <input
                    type="password"
                    name="passphrase"
                    autoComplete="off"
                    minLength={12}
                    maxLength={1024}
                    required
                  />
                </label>
                <button type="submit" className="primary" disabled={busy}>
                  Schlüsselspeicher entsperren
                </button>
              </form>
            )}
            {vault.initialized && vault.unlocked && (
              <>
                <form onSubmit={(e) => secretSubmit(e, "vault-replace")}>
                  <label className="field">
                    <span>API-Schlüssel ersetzen</span>
                    <input
                      type="password"
                      name="apiKey"
                      autoComplete="off"
                      minLength={12}
                      maxLength={512}
                      required
                    />
                    <small>
                      Der gespeicherte Schlüssel wird nie angezeigt oder an den
                      Browser zurückgegeben.
                    </small>
                  </label>
                  <button type="submit" className="secondary" disabled={busy}>
                    Neuen Schlüssel speichern
                  </button>
                </form>
                <button
                  type="button"
                  className="text-button"
                  disabled={busy}
                  onClick={() =>
                    act(async () => {
                      await productApi({ action: "vault-lock" });
                      setNotice(
                        "Schlüsselspeicher gesperrt. Bereits gesendete Anfragen bleiben im Verlauf.",
                      );
                    })
                  }
                >
                  Jetzt sperren
                </button>
              </>
            )}
            {vault.source === "environment" && (
              <p className="warning">
                Erweiterter Fallback: OPENAI_API_KEY aus der Prozessumgebung.
                Zum Entfernen die Variable im Startprozess löschen. Der
                Schlüssel wird nicht angezeigt.
              </p>
            )}
            {vault.initialized && (
              <button
                type="button"
                className="text-button danger"
                disabled={busy}
                onClick={() => {
                  if (
                    window.confirm(
                      "Gespeicherten OpenAI-Schlüssel lokal entfernen? Historische Antworten bleiben erhalten. Der Schlüssel wird bei OpenAI nicht widerrufen.",
                    )
                  )
                    void act(async () => {
                      await productApi({ action: "vault-remove" });
                      setConnection(null);
                      setModels([]);
                      setNotice(
                        "Lokale Verbindung entfernt. Mock ist wieder Standard. Historie bleibt erhalten.",
                      );
                    });
                }}
              >
                Verbindung entfernen
              </button>
            )}
          </div>
          <div className="inset-form">
            <h3>Verbindung prüfen</h3>
            <p>
              Die Prüfung ruft nur die OpenAI-Modellliste ab und erstellt keine
              Modellantwort. Authentifizierung, Responses-Kompatibilität und
              verfügbares Guthaben sind unterschiedliche Prüfungen.
            </p>
            <button
              type="button"
              className="secondary"
              disabled={busy || !vault.configured || !vault.unlocked}
              onClick={() =>
                act(async () => {
                  const result = await productApi({ action: "connection" });
                  setModels(result.models);
                  setConnection(result.message);
                  setNotice(result.message);
                })
              }
            >
              Verbindung testen
            </button>
            <p aria-live="polite" className="helper">
              {connection ?? "Verbindung noch nicht in dieser Sitzung geprüft."}
            </p>
            <p className="helper">
              Ein erfolgreicher Test garantiert keine erfolgreiche Generierung.
              Modell-/Guthabenfehler erscheinen bei der tatsächlichen Anfrage.
              Keine automatischen Wiederholungen.
            </p>
          </div>
        </div>
      </section>
      <form
        className="panel"
        onSubmit={(e) => {
          e.preventDefault();
          void act(async () => {
            const tariff =
              prices.enabled && form.provider === "openai"
                ? {
                    kind: "manual",
                    model: form.model,
                    currency: form.currency,
                    inputPerMillion: Number(prices.input),
                    outputPerMillion: Number(prices.output),
                    cachedInputPerMillion:
                      prices.cached === "" ? null : Number(prices.cached),
                    source: prices.source,
                    recordedAt: new Date().toISOString(),
                  }
                : null;
            await productApi({
              action: "settings",
              settings: { ...form, tariff },
            });
            setNotice(
              "Einstellungen gespeichert. Gilt für neue Produktanfragen; Forschungspläne bleiben unverändert.",
            );
          });
        }}
      >
        <h2>Modell & Ausführungsstandard</h2>
        <div className="two-columns">
          <label className="field">
            <span>Anbieter</span>
            <select
              value={form.provider}
              onChange={(e) => {
                const provider = e.target.value as ProductSettings["provider"];
                setForm({
                  ...form,
                  provider,
                  model:
                    provider === "mock"
                      ? "mock-deterministic-v1"
                      : form.provider === "openai"
                        ? form.model
                        : "",
                });
                setManual(true);
              }}
            >
              <option value="mock">Mock · offline und synthetisch</option>
              <option value="openai">OpenAI · Responses API</option>
            </select>
          </label>
          <label className="field">
            <span>Standardmodell *</span>
            {form.provider === "mock" ? (
              <input readOnly value="mock-deterministic-v1" />
            ) : manual ? (
              <input
                required
                value={form.model}
                maxLength={200}
                onChange={(e) => {
                  setForm({ ...form, model: e.target.value });
                  setPrices((p) => ({ ...p, enabled: false }));
                }}
                placeholder="Exakte Modell-ID eingeben"
              />
            ) : (
              <select
                required
                value={form.model}
                onChange={(e) => {
                  setForm({ ...form, model: e.target.value });
                  setPrices((p) => ({ ...p, enabled: false }));
                }}
              >
                <option value="">Modell auswählen</option>
                {models.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            )}
          </label>
        </div>
        {form.provider === "openai" && (
          <div className="card-actions">
            <button
              type="button"
              className="secondary"
              disabled={busy || !vault.configured || !vault.unlocked}
              onClick={() =>
                act(async () => {
                  const d = await productApi({ action: "models" });
                  setModels(d.models);
                  setManual(false);
                  setConnection(d.message);
                  setNotice(
                    "Modellliste abgerufen. Bitte ein Modell auswählen; es wird keine ID automatisch ersetzt.",
                  );
                })
              }
            >
              Verfügbare Modelle abrufen
            </button>
            <label className="check">
              <input
                type="checkbox"
                checked={manual}
                onChange={(e) => setManual(e.target.checked)}
              />{" "}
              Modell-ID manuell eingeben
            </label>
          </div>
        )}
        <p className="helper">
          Eine ID in der Modellliste bestätigt keine Responses-Kompatibilität.
          Nur die gewählte ID wird gesendet. Modellabhängige Samplingparameter
          wie temperature werden nicht automatisch gesetzt.
        </p>
        <div className="two-columns">
          <label className="field">
            <span>Maximale Ausgabetokens</span>
            <input
              type="number"
              min={16}
              max={32000}
              step={1}
              required
              value={form.maxOutputTokens}
              onChange={(e) =>
                setForm({ ...form, maxOutputTokens: Number(e.target.value) })
              }
            />
            <small>
              Responses-Limit inklusive Reasoning-Tokens; Unterstützung wird bei
              der Anfrage geprüft.
            </small>
          </label>
          <label className="field">
            <span>Zeitlimit in Sekunden</span>
            <input
              type="number"
              min={1}
              max={120}
              step={1}
              required
              value={form.timeoutMs / 1000}
              onChange={(e) =>
                setForm({ ...form, timeoutMs: Number(e.target.value) * 1000 })
              }
            />
          </label>
        </div>
        <h3>Kosten & lokale Schutzgrenzen</h3>
        <p>
          Preis nicht verfügbar, bis ein passender Tarif manuell hinterlegt
          wurde. Alle Beträge hier sind lokale Schätzungen und keine bestätigten
          Abbuchungen.
        </p>
        <div className="two-columns">
          <label className="field">
            <span>Währung für Tarif & Limits</span>
            <select
              value={form.currency}
              onChange={(e) =>
                setForm({ ...form, currency: e.target.value as "USD" | "EUR" })
              }
            >
              <option value="USD">USD</option>
              <option value="EUR">EUR</option>
            </select>
          </label>
          <label className="field">
            <span>Geschätztes Limit pro Anfrage</span>
            <input
              required
              type="number"
              min={0.000001}
              max={10000}
              step="any"
              value={form.perRunLimit}
              onChange={(e) =>
                setForm({ ...form, perRunLimit: Number(e.target.value) })
              }
            />
          </label>
          <label className="field">
            <span>Tägliche lokale Warnschwelle</span>
            <input
              required
              type="number"
              min={0.000001}
              max={100000}
              step="any"
              value={form.dailyWarning}
              onChange={(e) =>
                setForm({ ...form, dailyWarning: Number(e.target.value) })
              }
            />
          </label>
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={prices.enabled}
            onChange={(e) =>
              setPrices({ ...prices, enabled: e.target.checked })
            }
          />{" "}
          Manuell hinterlegten Tarif verwenden
        </label>
        {prices.enabled && (
          <fieldset className="tariff-fields">
            <legend>Manueller Tarif · pro 1 Million Tokens</legend>
            <div className="two-columns">
              <label className="field">
                <span>Eingabe</span>
                <input
                  type="number"
                  min={0}
                  step="any"
                  required
                  value={prices.input}
                  onChange={(e) =>
                    setPrices({ ...prices, input: e.target.value })
                  }
                />
              </label>
              <label className="field">
                <span>Ausgabe</span>
                <input
                  type="number"
                  min={0}
                  step="any"
                  required
                  value={prices.output}
                  onChange={(e) =>
                    setPrices({ ...prices, output: e.target.value })
                  }
                />
              </label>
              <label className="field">
                <span>Cache-Eingabe (optional)</span>
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={prices.cached}
                  onChange={(e) =>
                    setPrices({ ...prices, cached: e.target.value })
                  }
                />
              </label>
              <label className="field">
                <span>Quelle / Preisstand *</span>
                <input
                  required
                  value={prices.source}
                  onChange={(e) =>
                    setPrices({ ...prices, source: e.target.value })
                  }
                  placeholder="Quelle und Gültigkeitsdatum"
                />
              </label>
            </div>
            <p className="helper">
              Wird versioniert gespeichert und pro Anfrage als Snapshot
              erhalten. Kein automatisch bestätigter aktueller OpenAI-Preis.
            </p>
          </fieldset>
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={form.allowUnknownPrice}
            onChange={(e) =>
              setForm({ ...form, allowUnknownPrice: e.target.checked })
            }
          />{" "}
          Anfragen ohne bekannten Preis zulassen – zusätzlich pro Anfrage
          ausdrücklich bestätigen
        </label>
        <p className="warning">
          Ohne Tarif kann das monetäre Limit nicht geprüft werden. Bei
          unbekannten oder unklaren Kosten bleiben Verlauf und Warnzähler
          sichtbar. OpenAI kann unabhängig von diesen lokalen Schätzungen
          abrechnen. Es gibt keine Batch-Ausführung im Produktmodus.
        </p>
        <button type="submit" className="primary" disabled={busy}>
          Einstellungen speichern
        </button>
      </form>
      <section className="panel">
        <h2>Nutzung auf diesem Gerät</h2>
        <p>
          {spending.day} · {spending.timezone}. Tageszähler basiert nur auf
          lokal gespeicherten Anfragen.
        </p>
        <p>
          Geschätzte Beträge / reservierte Beträge:{" "}
          {money(
            spending.currencies[settings.currency] ?? 0,
            settings.currency,
          )}{" "}
          · {spending.unknown} Anfragen mit fehlender oder unklarer
          Kostenmessung.
        </p>
        {(spending.currencies[settings.currency] ?? 0) >=
          settings.dailyWarning && (
          <p role="status" className="warning">
            Tägliche lokale Warnschwelle erreicht. Anbieter-Dashboard und offene
            Anfragen prüfen.
          </p>
        )}
        <details>
          <summary>Technische Umgebung</summary>
          <p>
            Node {environment.node} · Datenbankschema {environment.migration}.
            Einzelbenutzer, Loopback. Docker/Evaluator prüfen: npm run doctor.
            Schlüssel und private Daten werden nicht in
            Reproduzierbarkeits-Exporte aufgenommen.
          </p>
        </details>
      </section>
      <LegacyWorkspace initialView="settings" embedded />
    </div>
  );
}
