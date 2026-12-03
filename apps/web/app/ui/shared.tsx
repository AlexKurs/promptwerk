"use client";
import { useState } from "react";
import type { ProductExecution } from "@promptwerk/domain/product";
export async function productApi(body: unknown, signal?: AbortSignal) {
  let res:Response;try{res = await fetch("/api/product", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });}catch{throw new Error('Keine Verbindung zum lokalen Server. Bereits gestartete Anfragen zuerst im Verlauf prüfen.');}
  let data;try{data=await res.json();}catch{throw new Error('Die lokale Serverantwort konnte nicht gelesen werden. Verlauf prüfen, bevor erneut gesendet wird.');}
  if (!res.ok) throw new Error(data.error ?? "Anfrage fehlgeschlagen.");
  return data;
}
export function download(name: string, text: string) {
  const url = URL.createObjectURL(
    new Blob([text], { type: "text/plain;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function Field({
  label,
  value,
  onChange,
  rows = 3,
  required = false,
  code = false,
  help,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  rows?: number;
  required?: boolean;
  code?: boolean;
  help?: string;
}) {
  return (
    <label className="field">
      <span>
        {label}
        {required ? " *" : ""}
      </span>
      <textarea
        className={code ? "code" : ""}
        rows={rows}
        value={value}
        required={required}
        onChange={(e) => onChange(e.target.value)}
      />
      {help && <small>{help}</small>}
    </label>
  );
}
export function money(value: number | null | undefined, currency = "USD") {
  return value == null
    ? "Preis nicht verfügbar"
    : new Intl.NumberFormat("de-DE", {
        style: "currency",
        currency,
        maximumFractionDigits: 6,
      }).format(value);
}
export const statuses: Record<string, string> = {
  success: "Erfolgreich",
  incomplete: "Unvollständig",
  refused: "Abgelehnt",
  failed: "Fehlgeschlagen",
  uncertain: "Ausgang unbekannt",
  cancelled_uncertain: "Lokal abgebrochen · Ausgang unbekannt",
};
export function ResponseText({ text }: { text: string }) {
  const [copyStatus, setCopyStatus] = useState("");
  const parts = text.split(/(```[^\n]*\n[\s\S]*?```)/g);
  return (
    <div className="response-content">
      {parts.map((part, i) => {
        const code = part.match(/^```([^\n]*)\n([\s\S]*?)```$/);
        return code ? (
          <div className="response-code" key={i}>
            <div>
              <span>{code[1] || "Code"}</span>
              <button
                type="button"
                className="text-button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(code[2]);
                    setCopyStatus("Code kopiert.");
                  } catch {
                    setCopyStatus(
                      "Kopieren nicht möglich. Text markieren oder TXT-Export verwenden.",
                    );
                  }
                }}
              >
                Code kopieren
              </button>
            </div>
            <pre tabIndex={0}>
              <code>{code[2]}</code>
            </pre>
          </div>
        ) : (
          <p className="response-prose" key={i}>
            {part}
          </p>
        );
      })}
      <p aria-live="polite" className="helper">
        {copyStatus}
      </p>
    </div>
  );
}
export function ExecutionDetail({
  execution,
}: {
  execution: ProductExecution;
}) {
  const [copyStatus, setCopyStatus] = useState("");
  const { intent: i, outcome: o } = execution;
  return (
    <article className="execution-detail">
      <div className="row">
        <strong>{o ? statuses[o.status] : "Antwort wird generiert …"}</strong>
        <span className="pill">
          {i.provider === "mock"
            ? "Synthetisch · Mock"
            : "Produktmodus · OpenAI"}
        </span>
      </div>
      <p>
        {new Date(i.createdAt).toLocaleString("de-DE")} · {i.requestedModel}
        {o?.reportedModel && o.reportedModel !== i.requestedModel
          ? ` → ${o.reportedModel}`
          : ""}
      </p>
      {o?.error && (
        <p role="alert" className="error">
          {o.error.message}
        </p>
      )}
      {o?.response && (
        <>
          <ResponseText text={o.response} />
          <div className="card-actions">
            <button
              className="secondary"
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(o.response);
                  setCopyStatus("Antwort kopiert.");
                } catch {
                  setCopyStatus(
                    "Kopieren nicht möglich. TXT-Export verwenden.",
                  );
                }
              }}
            >
              Antwort kopieren
            </button>
            <button
              className="text-button"
              type="button"
              onClick={() => download(`antwort-${i.id}.txt`, o.response)}
            >
              Antwort als TXT
            </button>
          </div>
        </>
      )}
      <dl className="usage-grid">
        <div>
          <dt>Eingabe · Provider</dt>
          <dd>{o?.usage?.input ?? "Nicht gemessen"}</dd>
        </div>
        <div>
          <dt>Ausgabe · Provider</dt>
          <dd>{o?.usage?.output ?? "Nicht gemessen"}</dd>
        </div>
        <div>
          <dt>Cache · Provider</dt>
          <dd>{o?.usage?.cachedInput ?? "Nicht gemessen"}</dd>
        </div>
        <div>
          <dt>Lokale Schätzung</dt>
          <dd>≈ {i.estimatedInputTokens} Eingabetokens</dd>
        </div>
        <div>
          <dt>Lokal geschätzte Kosten</dt>
          <dd>{money(o?.estimatedCost, i.settings.currency)}</dd>
        </div>
        <div>
          <dt>Dauer</dt>
          <dd>
            {o?.latencyMs == null
              ? "Unbekannt"
              : `${(o.latencyMs / 1000).toFixed(2)} s`}
          </dd>
        </div>
      </dl>
      <p aria-live="polite" className="helper">
        {copyStatus}
      </p>
      <p className="helper">
        {o?.costNote ?? "Keine bestätigte Anbieterabrechnung."}
      </p>
      <details>
        <summary>Exakt gesendeter Prompt & technische Details</summary>
        <pre className="pair-preview">{i.prompt}</pre>
        <p className="hash">
          Prompt SHA-256: {i.promptHash}
          <br />
          Antwort SHA-256: {o?.responseHash ?? "Noch keine Antwort"}
          <br />
          Ausführung: {i.id} · Prompt-Version: {i.promptVersionId}
          <br />
          Einstellungen: max. {i.settings.maxOutputTokens} Ausgabetokens ·{" "}
          {i.settings.timeoutMs / 1000}s<br />
          {i.manuallyEdited
            ? "Manuell bearbeiteter Prompt"
            : "Deterministisch erstellter Prompt"}
        </p>
      </details>
      <p className="helper">
        Ausführung und Antwort werden automatisch unveränderlich gespeichert.
        Wiederholungen sind neue Anfragen.
      </p>
    </article>
  );
}
