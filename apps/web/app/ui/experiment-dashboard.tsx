"use client";
import { useEffect, useState, useRef } from "react";
import type { researchSummary, researchDetail } from "@promptwerk/research";
import type { publicJob } from "@promptwerk/research/jobs";
import type { ProductSettings } from "@promptwerk/domain/product";
import { Field, money } from "./shared";
import { ExperimentAnalysis } from "./experiment-analysis";
type Summary = ReturnType<typeof researchSummary>;
type Detail = ReturnType<typeof researchDetail> & {
  jobs: ReturnType<typeof publicJob>[];
};
type Origin = "synthetic" | "pilot" | "main";
type Dashboard = {
  plans: Summary[];
  jobs: ReturnType<typeof publicJob>[];
  settings: ProductSettings;
  settingsHash: string;
  vault: { configured: boolean; unlocked: boolean };
  evaluator: { image: string; harnessHash: string } | null;
};
const origins: Record<Origin, string> = {
  synthetic: "Synthetic Demo",
  pilot: "Pilotversuch",
  main: "Hauptexperiment",
};
const jobLabels: Record<string, string> = {
  starting: "Wird gestartet",
  running: "Aktiv",
  pausing: "Pause angefordert",
  paused: "Pausiert",
  completed: "Stufe abgeschlossen",
  blocked: "Blockiert / unvollständig",
  interrupted: "Unterbrochen",
  failed: "Technisch fehlgeschlagen",
};
const value = (n: number | null | undefined, suffix = "") =>
  n == null ? "NA" : `${n}${suffix}`;
async function api(body: unknown) {
  let response: Response;
  try {
    response = await fetch("/api/experiments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error(
      "Lokaler Server nicht erreichbar. Job-Verlauf prüfen, bevor erneut gestartet wird.",
    );
  }
  const result = await response.json();
  if (!response.ok)
    throw new Error(result.error ?? "Experimentaktion fehlgeschlagen.");
  return result;
}
function Check({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <label className="research-check">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>{children}</span>
    </label>
  );
}
export default function ExperimentDashboard({
  analysisOnly = false,
}: {
  analysisOnly?: boolean;
}) {
  const [dashboard, setDashboard] = useState<Dashboard | null>(null),
    [detail, setDetail] = useState<Detail | null>(null),
    [selected, setSelected] = useState(""),
    [origin, setOrigin] = useState<Origin>("synthetic");
  const [tab, setTab] = useState(analysisOnly ? "analysis" : "overview"),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [offline, setOffline] = useState(false);
  const [creating, setCreating] = useState(false),
    [seed, setSeed] = useState("20261028"),
    [budget, setBudget] = useState("1"),
    [attempts, setAttempts] = useState("200"),
    [interval, setIntervalMs] = useState("1500"),
    [system, setSystem] = useState("");
  const [revisionOf, setRevisionOf] = useState<string | undefined>(),
    [deviation, setDeviation] = useState(""),
    [overrides, setOverrides] = useState<Record<string, string>>({});
  const [taskId, setTaskId] = useState(""),
    [editedA, setEditedA] = useState(""),
    [reviewKind, setReviewKind] = useState<"task" | "pair">("task"),
    [alias, setAlias] = useState(""),
    [reviewNote, setReviewNote] = useState(""),
    [checks, setChecks] = useState([false, false, false, false]);
  const [freezeFlags, setFreezeFlags] = useState([
      false,
      false,
      false,
      false,
      false,
    ]),
    [pilotId, setPilotId] = useState(""),
    [approveCosts, setApproveCosts] = useState(false),
    [approveRun, setApproveRun] = useState(false),
    [retryDefinite, setRetryDefinite] = useState(false),
    [retryInfrastructure, setRetryInfrastructure] = useState(false),
    [limit, setLimit] = useState("");
  const [resolutionNotes, setResolutionNotes] = useState<
      Record<string, string>
    >({}),
    [docker, setDocker] = useState<string | null>(null);
  const generation = useRef(0);
  async function refresh(id = selected) {
    const serial = ++generation.current;
    const responses = await Promise.all([
      fetch("/api/experiments", { cache: "no-store" }),
      ...(id
        ? [
            fetch(`/api/experiments?id=${encodeURIComponent(id)}`, {
              cache: "no-store",
            }),
          ]
        : []),
    ]);
    const data = await Promise.all(responses.map((r) => r.json()));
    if (responses.some((r) => !r.ok))
      throw new Error(
        data.find((x) => x.error)?.error ?? "Experimente nicht verfügbar.",
      );
    if (serial !== generation.current) return;
    setDashboard(data[0]);
    setDetail(id ? data[1] : null);
    setOffline(false);
  }
  useEffect(() => {
    let active = true;
    const poll = () => {
      void refresh().catch((e) => {
        if (active) {
          setOffline(true);
          setError(e.message);
        }
      });
    };
    poll();
    const timer = setInterval(poll, 2500);
    return () => {
      active = false;
      clearInterval(timer);
      generation.current++;
    };
  }, [selected]);
  useEffect(() => {
    setTaskId("");
    setEditedA("");
    setChecks([false, false, false, false]);
    setFreezeFlags([false, false, false, false, false]);
    setApproveRun(false);
    setApproveCosts(false);
    setOverrides({});
    setResolutionNotes({});
  }, [selected]);
  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function choose(s: Summary) {
    setOrigin(s.origin);
    setSelected(s.id);
    setCreating(false);
  }
  const current =
      detail?.summary.id === selected && detail.summary.origin === origin
        ? detail.summary
        : undefined,
    task = detail?.tasks.find((t) => t.id === taskId),
    activeJob = dashboard?.jobs.find((j) =>
      ["starting", "running", "pausing"].includes(j.status),
    ),
    ownActive = activeJob?.plan_id === selected ? activeJob : null;
  const real = current?.provider === "openai";
  function newPlan(revision = false) {
    setCreating(true);
    setRevisionOf(revision ? selected : undefined);
    setOverrides({});
    setDeviation("");
    if (revision && detail) {
      setSeed(String(detail.config.seed));
      setBudget(String(detail.config.maxCost));
      setAttempts(String(detail.config.maxAttempts));
      setIntervalMs(String(detail.config.minIntervalMs ?? 1500));
      setSystem(detail.tasks[0]?.pair.system ?? "");
    } else {
      setSeed("20261028");
      setBudget("1");
      setAttempts("200");
      setSystem("");
    }
  }
  function stage(body: unknown) {
    void act(async () => {
      await api(body);
      setApproveCosts(false);
      setApproveRun(false);
      setNotice(
        "Server-Worker gestartet. Diese Seite kann geschlossen werden; der lokale Server muss weiterlaufen.",
      );
    });
  }
  if (!dashboard)
    return (
      <section className="panel">
        <p role="status">Experimentübersicht wird geladen…</p>
        {error && <p role="alert">{error}</p>}
      </section>
    );
  return (
    <div className="experiment-workspace">
      {error && (
        <p className="warning" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {offline && (
        <p className="warning" role="status">
          Server nicht erreichbar. Angezeigte Werte sind der letzte geladene
          Stand; eine laufende Ausführung wird nicht zugesichert.
        </p>
      )}
      <div
        className="experiment-origins"
        aria-label="Getrennte Experimentbereiche"
      >
        {(Object.keys(origins) as Origin[]).map((key) => {
          const rows = dashboard.plans.filter((p) => p.origin === key),
            received = rows.reduce((s, p) => s + p.completed, 0),
            planned = rows.reduce((s, p) => s + p.planned, 0);
          return (
            <button
              type="button"
              key={key}
              className={`origin-card ${origin === key ? "selected" : ""}`}
              aria-pressed={origin === key}
              onClick={() => {
                setOrigin(key);
                setSelected("");
                setCreating(false);
              }}
            >
              <span className="eyebrow">
                {key === "synthetic"
                  ? "OFFLINE · MOCK"
                  : "GETRENNTE FORSCHUNGSDATEN"}
              </span>
              <strong>{origins[key]}</strong>
              <span>
                {rows.length} gespeicherte Pläne · {received}/{planned}{" "}
                Antworten
              </span>
            </button>
          );
        })}
      </div>
      <div className="research-toolbar">
        <div>
          <h2>{origins[origin]}</h2>
          <p>
            {origin === "synthetic"
              ? "Technische Demonstration mit Referenz-Fixtures. Kein Nachweis eines Prompt-Effekts."
              : "Diese Ausgabe enthält nur Beispieldaten für die Offline-Demo."}
          </p>
        </div>
        {!analysisOnly && origin === "synthetic" && (
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => newPlan()}
          >
            Neuen Plan erstellen
          </button>
        )}
      </div>
      {creating && (
        <form
          className="panel"
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              const result = await api({
                action: "create",
                settingsHash: dashboard.settingsHash,
                input: {
                  origin,
                  seed: Number(seed),
                  maxCost: Number(budget),
                  maxAttempts: Number(attempts),
                  minIntervalMs: Number(interval),
                  system,
                  ...(revisionOf
                    ? { revisionOf, deviationReason: deviation }
                    : {}),
                  pairOverrides: Object.entries(overrides).map(
                    ([taskId, a]) => ({ taskId, a }),
                  ),
                },
              });
              setCreating(false);
              setSelected(result.id);
              setNotice(
                "Neue unveränderliche Planversion gespeichert. Frühere Versionen und Freigaben bleiben erhalten.",
              );
            });
          }}
        >
          <h3>
            {revisionOf
              ? "Neue Planversion mit Abweichung"
              : "Kontrollierten A/B-Plan vorbereiten"}
          </h3>
          <p>
            Protokoll controlled-ab-v1:{" "}
            {origin === "main"
              ? "10 Code- und 10 Testaufgaben · 120 geplante Generierungen"
              : "2 getrennte Aufgaben · 12 geplante Generierungen"}
            , jeweils A/B × drei Wiederholungen. Die Reihenfolge wird aus dem
            Seed gespeichert.
          </p>
          {origin !== "synthetic" && (
            <p className="warning">
              Konfiguration aus Einstellungen: {dashboard.settings.provider} ·{" "}
              {dashboard.settings.model}. Outputlimit{" "}
              {dashboard.settings.maxOutputTokens}; Timeout{" "}
              {dashboard.settings.timeoutMs} ms. Ein gespeicherter Tarif ist
              erforderlich. Dies ist noch keine Versandfreigabe.
            </p>
          )}
          <fieldset disabled={busy} className="studio-fieldset">
            <div className="research-form-grid">
              <label className="field">
                Seed
                <input
                  type="number"
                  required
                  min="1"
                  max="4294967295"
                  value={seed}
                  onChange={(e) => setSeed(e.target.value)}
                />
              </label>
              <label className="field">
                Maximale Attempts
                <input
                  type="number"
                  required
                  min="1"
                  max="1000"
                  value={attempts}
                  onChange={(e) => setAttempts(e.target.value)}
                />
              </label>
              {origin !== "synthetic" && (
                <>
                  <label className="field">
                    Gesamtbudget ({dashboard.settings.currency})
                    <input
                      type="number"
                      required
                      min="0"
                      step="0.001"
                      max="10000"
                      value={budget}
                      onChange={(e) => setBudget(e.target.value)}
                    />
                  </label>
                  <label className="field">
                    Mindestabstand (ms)
                    <input
                      type="number"
                      required
                      min="1000"
                      max="60000"
                      value={interval}
                      onChange={(e) => setIntervalMs(e.target.value)}
                    />
                  </label>
                </>
              )}
            </div>
            <Field
              label="Gemeinsame Systeminstruktion für A und B"
              value={system}
              onChange={setSystem}
              rows={3}
              help="Leer ist zulässig. Der exakte Text wird für beide Bedingungen gespeichert."
            />
            {revisionOf && (
              <Field
                label="Grund der neuen Version / Abweichung"
                value={deviation}
                onChange={setDeviation}
                required
                rows={2}
                help="Alte Pläne werden nicht verändert. Keine persönlichen Daten oder Geheimnisse eintragen."
              />
            )}
            {Object.keys(overrides).length > 0 && (
              <p>
                {Object.keys(overrides).length} bewusst überarbeitete
                A-Fassung(en) werden in die neue Version übernommen.
              </p>
            )}
            <div className="actions">
              <button className="primary" type="submit">
                Plan speichern · noch nicht starten
              </button>
              <button
                className="secondary"
                type="button"
                onClick={() => setCreating(false)}
              >
                Abbrechen
              </button>
            </div>
          </fieldset>
        </form>
      )}
      <label className="field">
        <span>Gespeicherten Plan auswählen</span>
        <select
          value={selected}
          onChange={(e) => {
            setSelected(e.target.value);
            setCreating(false);
          }}
        >
          <option value="">Plan auswählen</option>
          {dashboard.plans
            .filter((p) => p.origin === origin)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.id.slice(0, 8)} ·{" "}
                {new Date(p.createdAt).toLocaleString("de-DE")} · {p.completed}/
                {p.planned} · {p.model}
              </option>
            ))}
        </select>
      </label>
      {!dashboard.plans.some((p) => p.origin === origin) && (
        <section className="panel empty-state">
          <h3>Noch kein Plan in diesem Bereich</h3>
          <p>
            Ein gespeicherter Plan zeigt reale lokale Fortschritte. Fehlende
            Antworten werden nicht durch Demo-Werte ersetzt.
          </p>
        </section>
      )}
      {!current && dashboard.plans.some((p) => p.origin === origin) && (
        <div className="plan-list">
          {dashboard.plans
            .filter((p) => p.origin === origin)
            .map((p) => (
              <button
                type="button"
                className="plan-list-item"
                key={p.id}
                onClick={() => choose(p)}
              >
                <strong>
                  {p.id.slice(0, 8)} · {p.model}
                </strong>
                <span>
                  {p.tasks} Aufgaben · {p.completed}/{p.planned} Antworten ·{" "}
                  {p.evaluationUsable} auswertbare Bewertungen
                </span>
                <span>
                  {p.frozen
                    ? "Freigegeben"
                    : p.origin === "synthetic"
                      ? "Synthetic Demo"
                      : "Prüfung/Freigabe offen"}
                </span>
              </button>
            ))}
        </div>
      )}
      {current && detail && (
        <>
          <section className="panel">
            <div className="research-toolbar">
              <div>
                <span className="eyebrow">
                  {origins[current.origin]} · {current.protocol}
                </span>
                <h3>Plan {current.id.slice(0, 8)}</h3>
                <p className="hash">SHA-256 {current.planHash}</p>
              </div>
              {!analysisOnly && (
                <button
                  className="secondary"
                  type="button"
                  disabled={busy}
                  onClick={() => newPlan(true)}
                >
                  Neue Planversion
                </button>
              )}
            </div>
            <dl className="experiment-metrics">
              <div>
                <dt>Aufgaben</dt>
                <dd>{current.tasks}</dd>
              </div>
              <div>
                <dt>Antworten</dt>
                <dd>
                  {current.completed}/{current.planned}
                </dd>
              </div>
              <div>
                <dt>Fehlende Antworten</dt>
                <dd>{current.missing}</dd>
              </div>
              <div>
                <dt>Auswertbare Bewertungen</dt>
                <dd>
                  {current.evaluationUsable}/{current.planned}
                </dd>
              </div>
              <div>
                <dt>Ungeklärt / Fehler</dt>
                <dd>
                  {current.uncertain} / {current.errors}
                </dd>
              </div>
              <div>
                <dt>Provider-Usage</dt>
                <dd>
                  {value(current.usage.input)} / {value(current.usage.output)}
                  <small>
                    Input / Output · {current.usage.available} Antworten mit
                    Usage
                  </small>
                </dd>
              </div>
            </dl>
            <p>
              <strong>
                {current.provider} · {current.model}
              </strong>{" "}
              · Budget {money(current.budget, current.currency)} · bekannte
              Schätzung{" "}
              {current.estimatedExpenditure === null
                ? "NA"
                : money(current.estimatedExpenditure, current.currency)}{" "}
              · einschließlich Reserven{" "}
              {money(current.reservedOrEstimated, current.currency)}
            </p>
            <p className="helper">
              Kosten sind lokale Schätzungen, keine bestätigten Abbuchungen.
              Fehlende Usage bleibt NA; laufende/ungeklärte Attempts behalten
              ihre Reserve. Produktanfragen sind hier nicht enthalten.
            </p>
            {ownActive && (
              <p role="status" className="notice">
                {jobLabels[ownActive.status]} ·{" "}
                {ownActive.stage === "generation"
                  ? "Generierung"
                  : "Docker-Bewertung"}{" "}
                · {ownActive.message}
              </p>
            )}
          </section>
          {!analysisOnly && (
            <div
              className="segmented research-tabs"
              role="tablist"
              aria-label="Experimentdetails"
            >
              {[
                ["overview", "Übersicht"],
                ["review", "Datensatz & A/B-Prüfung"],
                ["run", "Ausführung"],
                ["analysis", "Auswertung"],
                ["export", "Ergebnisexport"],
              ].map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={tab === key}
                  onClick={() => setTab(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {!analysisOnly && tab === "overview" && (
            <section className="panel">
              <h3>Experimentfreigabe</h3>
              {current.readiness.ready ? (
                <p className="notice">
                  {current.origin === "synthetic"
                    ? "Mock-Demo ist technisch startbereit."
                    : "Review und Freeze sind gespeichert. Jeder reale Start benötigt trotzdem eine neue Versand-/Kostenbestätigung."}
                </p>
              ) : (
                <ul>
                  {current.readiness.blockers.map((b, i) => (
                    <li key={i}>{b}</li>
                  ))}
                </ul>
              )}
              <p>
                Geschlossener Tab stoppt den Server-Worker nicht. Ein beendeter
                Server wird als Unterbrechung abgeglichen; neue Anfragen starten
                erst nach bewusster Fortsetzung. Unklare Ausgänge werden nicht
                erneut gesendet.
              </p>
              <details>
                <summary>Exakte Konfiguration und Softwarestand</summary>
                <pre>
                  {JSON.stringify(
                    { config: detail.config, environment: detail.environment },
                    null,
                    2,
                  )}
                </pre>
              </details>
              <p>
                {current.revisionOf
                  ? `Separate Version von ${current.revisionOf}.`
                  : "Erste Planversion."}{" "}
                Freigaben werden niemals automatisch als menschliche Prüfung
                eingetragen.
              </p>
            </section>
          )}
          {!analysisOnly && tab === "review" && (
            <section className="panel">
              <h3>Aufgaben und A/B-Paare einzeln prüfen</h3>
              <p>
                Automatische Hash-/Schema-Prüfung ersetzt keine menschliche
                Prüfung. Referenzmaterial lokal in benchmarks prüfen; hier
                werden nur Metadaten angezeigt. Modellnachrichten enthalten
                keine verdeckten Tests, Mutanten oder Witnesses.
              </p>
              <label className="field">
                <span>Aufgabe</span>
                <select
                  value={taskId}
                  onChange={(e) => {
                    const t = detail.tasks.find((t) => t.id === e.target.value);
                    setTaskId(e.target.value);
                    setEditedA(t?.pair.a ?? "");
                    setChecks([false, false, false, false]);
                    setReviewNote("");
                  }}
                >
                  <option value="">Aufgabe auswählen</option>
                  {detail.tasks.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.id} · {t.group === "code" ? "Code" : "Tests"} ·{" "}
                      {t.reviews.some((r) => r.payload.kind === "task")
                        ? "Aufgabe geprüft"
                        : "Aufgabe offen"}{" "}
                      /{" "}
                      {t.reviews.some((r) => r.payload.kind === "pair")
                        ? "A/B geprüft"
                        : "A/B offen"}
                    </option>
                  ))}
                </select>
              </label>
              {task && (
                <>
                  <h4>
                    {task.title} ·{" "}
                    {task.group === "code"
                      ? "Codegenerierung"
                      : "Unit-Test-Generierung"}
                  </h4>
                  <pre>{task.specification}</pre>
                  <p>
                    Signatur: <code>{task.signature}</code>
                  </p>
                  {task.visibleCode && (
                    <details>
                      <summary>Sichtbarer Zielcode (identisch für A/B)</summary>
                      <pre>{task.visibleCode}</pre>
                    </details>
                  )}
                  <p>
                    Herkunft: {task.provenance}; Lizenzstatus: {task.license}.{" "}
                    {task.selectionReason} {task.difficulty}
                  </p>
                  <details>
                    <summary>Referenztest-/Mutantenmetadaten</summary>
                    <pre>{JSON.stringify(task.referenceMetadata, null, 2)}</pre>
                  </details>
                  <details>
                    <summary>
                      Gemeinsame Systeminstruktion und Information Inventory
                    </summary>
                    <pre>{task.pair.system || "(leer)"}</pre>
                    {task.pair.inventory.map((i) => (
                      <div key={i.key}>
                        <strong>{i.label}</strong>
                        <pre>{i.text}</pre>
                      </div>
                    ))}
                  </details>
                  <div className="research-pair-grid">
                    <div>
                      <h4>A · freie Formulierung</h4>
                      <pre>{task.pair.a}</pre>
                    </div>
                    <div>
                      <h4>B · strukturierte Formulierung</h4>
                      <pre>{task.pair.b}</pre>
                    </div>
                  </div>
                  <details>
                    <summary>Textunterschiede A → B</summary>
                    <pre>
                      {task.diff.map((d, i) => (
                        <span className={`diff-${d.type}`} key={i}>
                          {d.type === "added"
                            ? "+ "
                            : d.type === "removed"
                              ? "- "
                              : "  "}
                          {d.text}
                          {"\n"}
                        </span>
                      ))}
                    </pre>
                  </details>
                  <details>
                    <summary>
                      A-Fassung in neuer Planversion überarbeiten
                    </summary>
                    <Field
                      label="Überarbeitete freie A-Fassung"
                      value={editedA}
                      onChange={setEditedA}
                      rows={8}
                    />
                    <Field
                      label="Abweichungsgrund"
                      value={deviation}
                      onChange={setDeviation}
                      rows={2}
                    />
                    <button
                      type="button"
                      className="secondary"
                      disabled={
                        busy ||
                        editedA === task.pair.a ||
                        deviation.trim().length < 5
                      }
                      onClick={() => {
                        newPlan(true);
                        setOverrides({ [task.id]: editedA });
                        setDeviation(deviation);
                      }}
                    >
                      Als neue Version vorbereiten
                    </button>
                    <p>
                      Keine Änderung am aktuellen Plan; jede neue Version
                      benötigt eigene Prüfungen.
                    </p>
                  </details>
                  <h4>Explizite menschliche Prüfung</h4>
                  <fieldset
                    className="studio-fieldset"
                    disabled={busy || current.frozen || current.attempts > 0}
                  >
                    <label className="field">
                      <span>Prüfbereich</span>
                      <select
                        value={reviewKind}
                        onChange={(e) => {
                          setReviewKind(e.target.value as "task" | "pair");
                          setChecks([false, false, false, false]);
                        }}
                      >
                        <option value="task">
                          Aufgabe / Referenzen / Lizenz
                        </option>
                        <option value="pair">Semantische A/B-Äquivalenz</option>
                      </select>
                    </label>
                    <label className="field">
                      <span>Prüfer-Kürzel (keine persönlichen Angaben)</span>
                      <input
                        value={alias}
                        onChange={(e) => setAlias(e.target.value)}
                        maxLength={80}
                      />
                    </label>
                    <Field
                      label="Prüfnotiz / Begründung"
                      value={reviewNote}
                      onChange={setReviewNote}
                      rows={2}
                    />
                    {(reviewKind === "task"
                      ? [
                          "Spezifikation und sichtbare Anforderungen vollständig geprüft.",
                          "Korrektheit der Referenz und unterscheidende Witnesses unabhängig geprüft.",
                          "Herkunft, Lizenz und Nutzungsrecht für diesen Versuch geprüft.",
                          "Verdecktes Bewertungsmaterial von Modellnachrichten getrennt.",
                        ]
                      : [
                          "A und B vollständig gelesen.",
                          "A und B enthalten semantisch dieselben Informationen.",
                          "Gemeinsame Instruktionen und sichtbarer Code sind gleich; nur Struktur variiert.",
                          "Keine verdeckten Tests, Mutanten oder Bewertungskriterien in A/B.",
                        ]
                    ).map((label, i) => (
                      <Check
                        key={i}
                        checked={checks[i]}
                        onChange={(v) =>
                          setChecks((rows) =>
                            rows.map((x, n) => (n === i ? v : x)),
                          )
                        }
                      >
                        {label}
                      </Check>
                    ))}
                    <button
                      className="primary"
                      type="button"
                      disabled={
                        !checks.every(Boolean) ||
                        alias.trim().length < 2 ||
                        reviewNote.trim().length < 5
                      }
                      onClick={() =>
                        void act(async () => {
                          await api({
                            action: "review",
                            id: selected,
                            input: {
                              kind: reviewKind,
                              taskId: task.id,
                              expectedPlanHash: current.planHash,
                              reviewerAlias: alias,
                              note: reviewNote,
                              approved: true,
                              explicitHumanReview: true,
                              checks: {
                                content: true,
                                equivalenceOrCorrectness: true,
                                licenseOrSharedInstructions: true,
                                hiddenMaterial: true,
                              },
                            },
                          });
                          setChecks([false, false, false, false]);
                          setReviewNote("");
                          setNotice(
                            "Ihre ausdrückliche Prüfung wurde mit Plan-/Aufgaben-/Paarhash gespeichert.",
                          );
                        })
                      }
                    >
                      Eigene Prüfung verbindlich speichern
                    </button>
                  </fieldset>
                  {(current.frozen || current.attempts > 0) && (
                    <p className="warning">
                      Diese Version wurde freigegeben oder ausgeführt. Für
                      Änderungen eine getrennte Version erstellen.
                    </p>
                  )}
                  <details>
                    <summary>
                      Gespeicherte Prüfungen ({task.reviews.length})
                    </summary>
                    {task.reviews.map((r) => (
                      <p key={r.id}>
                        {r.payload.kind} · {r.payload.reviewerAlias} ·{" "}
                        {new Date(r.createdAt).toLocaleString("de-DE")} ·{" "}
                        {r.payload.note}
                      </p>
                    ))}
                  </details>
                </>
              )}
              {real && !current.frozen && (
                <div className="freeze-panel">
                  <h3>Plan einfrieren und Experiment freigeben</h3>
                  <p>
                    Alle Aufgaben und A/B-Paare müssen vorher einzeln geprüft
                    sein. Ein Freeze startet keine Anfrage und ändert keine
                    gespeicherten Inhalte.
                  </p>
                  <label className="field">
                    <span>Prüfer-Kürzel</span>
                    <input
                      value={alias}
                      onChange={(e) => setAlias(e.target.value)}
                      maxLength={80}
                    />
                  </label>
                  {[
                    "Exaktes Modell, Outputlimit, Timeout, Tarif und Gesamtbudget bewusst freigegeben.",
                    "Extraktion, NA-Regeln, aufgabenweise deskriptive Analyse und Wiederholungsregel geprüft.",
                    "Unveränderliches Docker-Image und Bewertungsverfahren geprüft.",
                    "Diese exakte Planversion einfrieren; spätere Änderungen benötigen eine neue Version.",
                  ].map((label, i) => (
                    <Check
                      key={i}
                      checked={freezeFlags[i]}
                      onChange={(v) =>
                        setFreezeFlags((rows) =>
                          rows.map((x, n) => (n === i ? v : x)),
                        )
                      }
                    >
                      {label}
                    </Check>
                  ))}
                  {current.origin === "main" && (
                    <>
                      <label className="field">
                        <span>Abgeschlossener kompatibler Pilotversuch</span>
                        <select
                          value={pilotId}
                          onChange={(e) => setPilotId(e.target.value)}
                        >
                          <option value="">Pilotversuch auswählen</option>
                          {dashboard.plans
                            .filter((p) => p.origin === "pilot")
                            .map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.id.slice(0, 8)} · {p.model} · {p.completed}/
                                {p.planned} · {p.evaluationUsable} bewertet
                              </option>
                            ))}
                        </select>
                      </label>
                      <Check
                        checked={freezeFlags[4]}
                        onChange={(v) =>
                          setFreezeFlags((r) =>
                            r.map((x, i) => (i === 4 ? v : x)),
                          )
                        }
                      >
                        Pilotbericht und Änderungen geprüft; Hauptexperiment
                        fachlich freigeben.
                      </Check>
                    </>
                  )}
                  <p>
                    Evaluator:{" "}
                    {dashboard.evaluator?.image ??
                      "Nicht vorbereitet. Docker-Image über CLI kontrolliert erstellen."}
                  </p>
                  <button
                    className="primary"
                    type="button"
                    disabled={
                      busy ||
                      !dashboard.evaluator ||
                      alias.trim().length < 2 ||
                      !freezeFlags.slice(0, 4).every(Boolean) ||
                      (current.origin === "main" &&
                        (!pilotId || !freezeFlags[4]))
                    }
                    onClick={() =>
                      void act(async () => {
                        await api({
                          action: "freeze",
                          id: selected,
                          input: {
                            expectedPlanHash: current.planHash,
                            reviewerAlias: alias,
                            attestations: {
                              modelBudget: true,
                              analysis: true,
                              evaluation: true,
                              freeze: true,
                              pilot: freezeFlags[4],
                            },
                            ...(pilotId ? { pilotPlanId: pilotId } : {}),
                          },
                        });
                        setFreezeFlags([false, false, false, false, false]);
                        setNotice(
                          "Experimentfreigabe gespeichert. Versand weiterhin nur nach eigener Startbestätigung.",
                        );
                      })
                    }
                  >
                    Exakte Planversion einfrieren
                  </button>
                </div>
              )}
            </section>
          )}
          {!analysisOnly && tab === "run" && (
            <>
              <section className="panel">
                <h3>1 · Antworten generieren</h3>
                {!current.readiness.ready && (
                  <ul>
                    {current.readiness.blockers.map((b, i) => (
                      <li key={i}>{b}</li>
                    ))}
                  </ul>
                )}
                <p>
                  Einzelne Anfrage reserviert bis zu{" "}
                  {money(detail.config.reservePerAttempt, current.currency)}{" "}
                  nach lokalem Schätzverfahren. Maximal{" "}
                  {detail.config.maxAttempts} Attempts; keine automatischen
                  Retries. Unterschiedliche/fehlende Antworten werden nicht
                  ersetzt.
                </p>
                <label className="field">
                  <span>
                    Optional: neue Anfragen für diesen Start begrenzen
                  </span>
                  <input
                    type="number"
                    min="1"
                    max="1000"
                    value={limit}
                    onChange={(e) => setLimit(e.target.value)}
                    placeholder="Alle verbleibenden zulässigen Anfragen"
                  />
                </label>
                <Check checked={retryDefinite} onChange={setRetryDefinite}>
                  Eindeutig fehlgeschlagene Transportversuche ausdrücklich
                  wiederholen (maximal drei Attempts je Run, Budget zählt alle).
                  Ungeklärte oder erhaltene Antworten bleiben ausgeschlossen.
                </Check>
                {real && (
                  <>
                    <Check checked={approveRun} onChange={setApproveRun}>
                      Diesen {origins[current.origin]} mit exakt {current.model}{" "}
                      und gespeicherter Konfiguration jetzt starten/fortsetzen.
                    </Check>
                    <Check checked={approveCosts} onChange={setApproveCosts}>
                      Versand an OpenAI und mögliche Kosten bis zum lokalen
                      Budget {money(current.budget, current.currency)} bewusst
                      erlauben. Dies ist kein garantiertes
                      Anbieter-Abrechnungslimit.
                    </Check>
                    <p>
                      Vault:{" "}
                      {dashboard.vault.configured
                        ? dashboard.vault.unlocked
                          ? "entsperrt"
                          : "gesperrt; in Einstellungen entsperren"
                        : "nicht konfiguriert"}
                      .
                    </p>
                  </>
                )}
                <div className="actions">
                  <button
                    type="button"
                    className="primary"
                    disabled={
                      busy ||
                      offline ||
                      !!activeJob ||
                      !current.readiness.ready ||
                      current.unresolved > 0 ||
                      (!!real &&
                        (!approveCosts ||
                          !approveRun ||
                          !dashboard.vault.unlocked))
                    }
                    onClick={() =>
                      stage({
                        action: "start",
                        id: selected,
                        stage: "generation",
                        expectedPlanHash: current.planHash,
                        approveRun,
                        approveCosts,
                        retryDefinite,
                        retryInfrastructure: false,
                        ...(limit ? { limit: Number(limit) } : {}),
                      })
                    }
                  >
                    {real
                      ? "Bewusst starten / fortsetzen"
                      : "Mock-Demo starten / fortsetzen"}
                  </button>
                  {ownActive && (
                    <button
                      className="secondary"
                      type="button"
                      disabled={busy || ownActive.status === "pausing"}
                      onClick={() =>
                        void act(async () => {
                          await api({ action: "pause", id: selected });
                          setNotice(
                            "Pause angefordert. Die aktuelle Anfrage/Bewertung wird noch gespeichert; danach kein neuer Versand.",
                          );
                        })
                      }
                    >
                      Neue Dispatches pausieren
                    </button>
                  )}
                </div>
                {activeJob && !ownActive && (
                  <p className="warning">
                    Ein anderer Plan wird bearbeitet. Keine parallelen Worker.
                  </p>
                )}
              </section>
              {current.unresolved > 0 && (
                <section className="panel">
                  <h3>Ungeklärte Ausgänge bewusst behandeln</h3>
                  <p>
                    Mögliche Kosten bleiben unbekannt. Diese Runs werden niemals
                    automatisch erneut gesendet. Als fehlend bestätigen, um mit
                    anderen Runs fortzufahren.
                  </p>
                  {detail.history
                    .filter(
                      (e) =>
                        e.type === "attempt-uncertain" &&
                        !detail.history.some(
                          (r) =>
                            r.type === "uncertain-resolution" &&
                            r.payload.attemptId === e.payload.attemptId,
                        ),
                    )
                    .map((u) => (
                      <div className="uncertain-item" key={u.id}>
                        <p>
                          Run {u.payload.runId} · Attempt {u.payload.attemptId}
                        </p>
                        <Field
                          label="Begründung: als fehlend belassen"
                          value={resolutionNotes[u.id] ?? ""}
                          onChange={(v) =>
                            setResolutionNotes((n) => ({ ...n, [u.id]: v }))
                          }
                          rows={2}
                        />
                        <button
                          type="button"
                          className="secondary"
                          disabled={
                            busy ||
                            (resolutionNotes[u.id] ?? "").trim().length < 5
                          }
                          onClick={() =>
                            void act(async () => {
                              await api({
                                action: "resolve",
                                id: selected,
                                attemptId: u.payload.attemptId,
                                reason: resolutionNotes[u.id],
                                keepMissing: true,
                              });
                              setNotice(
                                "Als fehlend dokumentiert; keine erneute Übermittlung dieses Runs.",
                              );
                            })
                          }
                        >
                          Als fehlend belassen · niemals erneut senden
                        </button>
                      </div>
                    ))}
                </section>
              )}
              <section className="panel">
                <h3>2 · Gespeicherte Antworten mit Docker bewerten</h3>
                <p>
                  Generierung und Bewertung sind getrennte Stufen. Generierter
                  Code läuft ausschließlich im eingeschränkten Container. Ohne
                  Docker bleibt die Bewertung blockiert.
                </p>
                <Check
                  checked={retryInfrastructure}
                  onChange={setRetryInfrastructure}
                >
                  Nur blockierte/technisch fehlgeschlagene Bewertungen erneut
                  versuchen; fachliche Ergebnisse bleiben erhalten.
                </Check>
                <div className="actions">
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() =>
                      void act(async () => {
                        const r = await api({ action: "check-docker" });
                        setDocker(
                          r.docker.available
                            ? `Docker verfügbar (${r.docker.version}).`
                            : "Docker nicht verfügbar. Kein Host-Fallback.",
                        );
                      })
                    }
                  >
                    Docker prüfen
                  </button>
                  <button
                    type="button"
                    className="primary"
                    disabled={
                      busy || offline || !!activeJob || current.completed === 0
                    }
                    onClick={() =>
                      stage({
                        action: "start",
                        id: selected,
                        stage: "evaluation",
                        expectedPlanHash: current.planHash,
                        approveRun: false,
                        approveCosts: false,
                        retryDefinite: false,
                        retryInfrastructure,
                      })
                    }
                  >
                    Docker-Bewertung starten
                  </button>
                </div>
                {docker && <p role="status">{docker}</p>}
              </section>
              <section className="panel table-wrap">
                <h3>Runs und Attempts in gespeicherter Reihenfolge</h3>
                <table>
                  <thead>
                    <tr>
                      <th>Reihenfolge / Aufgabe</th>
                      <th>Bedingung / Wiederholung</th>
                      <th>Status / Bewertung</th>
                      <th>Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.runs.map((run) => {
                      const end = run.events.find(
                          (e) => e.type === "attempt-end",
                        ),
                        evaluationEvent = run.events
                          .filter((e) => e.type === "evaluation")
                          .at(-1),
                        ev = evaluationEvent?.payload.evaluation,
                        uncertain = run.events.some(
                          (e) => e.type === "attempt-uncertain",
                        ),
                        failed = run.events.some(
                          (e) => e.type === "attempt-error",
                        );
                      return (
                        <tr key={run.id}>
                          <td>
                            {run.order} · {run.taskId}
                          </td>
                          <td>
                            {run.condition} · {run.repetition}
                          </td>
                          <td>
                            {end
                              ? (end.payload.result.status ??
                                "Antwort gespeichert")
                              : uncertain
                                ? "Ausgang unbekannt"
                                : failed
                                  ? "Transportfehler"
                                  : run.events.some(
                                        (e) => e.type === "attempt-start",
                                      )
                                    ? "Intent / in Bearbeitung"
                                    : "Noch nicht gesendet"}
                            <br />
                            Extraktion:{" "}
                            {end
                              ? end.payload.extracted
                                ? "gespeichert"
                                : (end.payload.extractionError ??
                                  "fehlgeschlagen")
                              : "NA"}
                            <br />
                            Syntax:{" "}
                            {evaluationEvent?.payload.syntaxStatus === "valid"
                              ? "gültig"
                              : evaluationEvent?.payload.syntaxStatus ===
                                  "invalid"
                                ? "ungültig"
                                : "NA"}
                            <br />
                            {ev
                              ? `${ev.status} · Referenz ${value(ev.passed)}/${value(ev.total)} · Suite ${ev.suiteValid === null ? "NA" : ev.suiteValid ? "gültig" : "ungültig"}`
                              : "Bewertung: NA"}
                          </td>
                          <td>
                            <details>
                              <summary>
                                Nachrichten, Antwort und Metriken
                              </summary>
                              <p className="hash">
                                Prompt SHA-256 {run.promptHash}
                              </p>
                              {run.events.map((e) => (
                                <div key={e.id}>
                                  <strong>
                                    {e.type} ·{" "}
                                    {new Date(e.createdAt).toLocaleString(
                                      "de-DE",
                                    )}
                                  </strong>
                                  <pre>
                                    {JSON.stringify(e.payload, null, 2)}
                                  </pre>
                                </div>
                              ))}
                            </details>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </section>
              <section className="panel">
                <h3>Ausführungshistorie</h3>
                {detail.jobs.length ? (
                  detail.jobs.map((j) => (
                    <p key={j.id}>
                      {new Date(j.created_at).toLocaleString("de-DE")} ·{" "}
                      {j.stage === "generation" ? "Generierung" : "Bewertung"} ·{" "}
                      {jobLabels[j.status]} · {j.message}
                    </p>
                  ))
                ) : (
                  <p>Noch kein Server-Worker für diesen Plan gestartet.</p>
                )}
                <details>
                  <summary>Freigaben, Abweichungen und Fehler</summary>
                  <pre>{JSON.stringify(detail.history, null, 2)}</pre>
                </details>
              </section>
            </>
          )}
          {(analysisOnly || tab === "analysis") && (
            <ExperimentAnalysis detail={detail} />
          )}
          {!analysisOnly && tab === "export" && (
            <section className="panel">
              <h3>Ergebnisexport und Reproduzierbarkeit</h3>
              <p>
                Verfügbare Daten als ZIP: exakter Plan/Hash, Aufgaben,
                Prompttexte, Reihenfolge, Konfiguration,
                Attempts/Rohantworten/Extraktion, Bewertungen, Analyse,
                Softwarestand, Abweichungen und Manifest. Fehlende Daten bleiben
                fehlend. Keine Credentials oder fremden Produktanfragen.
              </p>
              <p>
                Prüfer-Kürzel und private Review-Notizen werden aus der
                öffentlichen Evidenzprojektion ausgeschlossen;
                Hash-/Freigabereferenzen bleiben erhalten. Alte lokale Evidenz
                wird nicht verändert.
              </p>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    const r = await api({ action: "export", id: selected });
                    const a = document.createElement("a");
                    a.href = r.url;
                    a.download = "";
                    a.click();
                    setNotice(
                      "Ergebnisexport erstellt. Das ZIP kann offline mit Manifest geprüft und analysiert werden.",
                    );
                  })
                }
              >
                Ergebnisexport herunterladen
              </button>
              <p>
                Nach Entpacken:{" "}
                <code>
                  npm run experiment -- analyze-export --origin {current.origin}{" "}
                  --id EXPORT_ID
                </code>{" "}
                für den unter artifacts/exports abgelegten Export. Dabei wird
                kein Modell aufgerufen.
              </p>
            </section>
          )}
        </>
      )}
    </div>
  );
}
