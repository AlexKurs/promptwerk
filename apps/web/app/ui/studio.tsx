"use client";
import { useMemo, useEffect, useState } from "react";
import {
  emptyContext,
  emptyRequirement,
  payloadSchemas,
  taskTypeLabels,
  type Source,
  type Version,
} from "@promptwerk/domain";
import type {
  ProductExecution,
  ProductSettings,
} from "@promptwerk/domain/product";
import { renderStudio } from "@promptwerk/prompt-core/studio";
import {
  Field,
  productApi,
  download,
  ExecutionDetail,
  money,
  statuses,
} from "./shared";
type PromptPayload = ReturnType<typeof payloadSchemas.prompt.parse>;
const contextLabels = {
  goals: "Projektziele",
  interfaces: "Schnittstellen & Architektur",
  quality: "Qualitätsziele",
  constraints: "Projektgrenzen",
};
const requirementLabels = {
  actor: "Als …",
  action: "möchte ich …",
  benefit: "damit …",
  inputs: "Eingaben & Randfälle",
  outputs: "Ausgaben & Signatur",
  acceptance: "Akzeptanzkriterien",
  questions: "Offene Fragen",
  examples: "Beispiele",
  visibleCode: "Sichtbarer Programmcode",
};
export default function Studio({
  versions,
  settings,
  settingsHash,
  executions,
  loaded,
  onSaved,
  onRefresh,
  onSettings,
}: {
  versions: Version[];
  settings: ProductSettings;
  settingsHash: string;
  executions: ProductExecution[];
  loaded: { version: Version; duplicate: boolean; key: number } | null;
  onSaved: (v: Version) => void;
  onRefresh: () => Promise<void>;
  onSettings: () => void;
}) {
  const [projectId, setProjectId] = useState(""),
    [projectName, setProjectName] = useState("Mein Arbeitsbereich");
  const [source, setSource] = useState<Source>({
    context: { ...emptyContext },
    requirement: { ...emptyRequirement },
    instructions: [],
  });
  const [taskType, setTaskType] = useState<keyof typeof taskTypeLabels>("code"),
    [outputFormat, setOutputFormat] = useState(""),
    [advanced, setAdvanced] = useState(false);
  const [selected, setSelected] = useState<string[]>([]),
    [custom, setCustom] = useState(""),
    [tags, setTags] = useState("");
  const [instructionName, setInstructionName] = useState("Eigene Anweisung"),
    [instructionCategory, setInstructionCategory] = useState<
      "role" | "format" | "constraint" | "quality"
    >("constraint"),
    [instructionEntity, setInstructionEntity] = useState<string>();
  const [contextId, setContextId] = useState<string>(),
    [requirementId, setRequirementId] = useState<string>(),
    [entityId, setEntityId] = useState<string>(),
    [saved, setSaved] = useState<Version | null>(null);
  const [manualText, setManualText] = useState<string | null>(null),
    [notice, setNotice] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [running, setRunning] = useState<string | null>(null);
  const [approvePaid, setApprovePaid] = useState(false),
    [approveUnknown, setApproveUnknown] = useState(false),
    [currentExecution, setCurrentExecution] = useState<ProductExecution | null>(
      null,
    );
  const projects = versions
    .filter((v) => v.kind === "project")
    .filter(
      (v, i, a) =>
        a.findIndex((x) => x.entityId === v.entityId && x.version > v.version) <
        0,
    );
  const instructionVersions = versions.filter(
    (v) => v.kind === "instruction" && v.projectId === projectId,
  );
  const effective = useMemo<Source>(
    () => ({
      ...source,
      instructions: [
        ...(selected
          .map((id) => instructionVersions.find((v) => v.id === id)?.payload)
          .filter(Boolean) as Source["instructions"]),
        ...(custom.trim()
          ? [
              {
                name: instructionName,
                category: instructionCategory,
                text: custom,
              },
            ]
          : []),
      ],
    }),
    [
      source,
      selected,
      versions,
      projectId,
      custom,
      instructionName,
      instructionCategory,
    ],
  );
  const draft = useMemo(() => {
    try {
      return renderStudio(effective, taskType, outputFormat);
    } catch {
      return "";
    }
  }, [effective, taskType, outputFormat]);
  const visible = manualText ?? draft,
    edited = visible !== draft;
  useEffect(() => {
    if (!loaded) return;
    const v = loaded.version,
      p = payloadSchemas.prompt.parse(v.payload);
    setProjectId(v.projectId);
    setSource(p.source);
    setSelected(p.refs.instructions);
    setContextId(p.refs.context);
    setRequirementId(p.refs.requirement);
    setEntityId(loaded.duplicate ? undefined : v.entityId);
    setSaved(loaded.duplicate ? null : v);
    setCustom("");
    setInstructionEntity(undefined);
    setTags(p.tags.join(", "));
    setTaskType(p.studio?.taskType ?? "general");
    setOutputFormat(p.studio?.outputFormat ?? "");
    setManualText(
      p.studio?.manuallyEdited || p.renderer === "sections-v1"
        ? p.resolved
        : null,
    );
    setCurrentExecution(null);
    setNotice(
      loaded.duplicate
        ? "Kopie vorbereitet. Die Quelle bleibt unverändert."
        : `Version ${v.version} geladen. Änderungen werden als neue Version gespeichert.`,
    );
    setError("");
  }, [loaded?.key]);
  useEffect(() => {
    setApprovePaid(false);
    setApproveUnknown(false);
  }, [settingsHash, visible]);
  const updateContext = (key: keyof Source["context"], value: string) =>
    setSource((s) => ({ ...s, context: { ...s.context, [key]: value } }));
  const updateRequirement = (key: keyof Source["requirement"], value: string) =>
    setSource((s) => ({
      ...s,
      requirement: { ...s.requirement, [key]: value },
    }));
  async function save(): Promise<Version> {
    const input = {
      projectId: projectId || undefined,
      projectName: projectId ? undefined : projectName,
      source: effective,
      instructionIds: selected,
      customInstructions: custom.trim()
        ? [
            {
              name: instructionName,
              category: instructionCategory,
              text: custom,
            },
          ]
        : [],
      contextId,
      requirementId,
      entityId,
      taskType,
      outputFormat,
      tags: tags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
      finalText: visible,
    };
    const { result } = await productApi({ action: "save-studio", input });
    const v = result as Version,
      p = payloadSchemas.prompt.parse(v.payload);
    await onRefresh();
    setProjectId(v.projectId);
    setSource(p.source);
    setSelected(p.refs.instructions);
    setCustom("");
    setContextId(p.refs.context);
    setRequirementId(p.refs.requirement);
    setEntityId(v.entityId);
    setSaved(v);
    onSaved(v);
    return v;
  }
  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function execute() {
    await act(async () => {
      const v = await save(),
        id = crypto.randomUUID();
      setRunning(id);
      setCurrentExecution(null);
      try {
        const d = await productApi({
          action: "execute",
          id,
          promptVersionId: v.id,
          approvePaid,
          approveUnknownPrice: approveUnknown,
          settingsHash,
        });
        setCurrentExecution(d.execution);
        setNotice("Ausführung im Verlauf gespeichert.");
      } catch (e) {
        setError(
          `${(e as Error).message} Bei Verbindungsabbruch zuerst den Verlauf prüfen; nicht unbemerkt erneut senden.`,
        );
      } finally {
        setRunning(null);
        setApprovePaid(false);
        setApproveUnknown(false);
        try{await onRefresh();}catch{setNotice('Der Verlauf konnte nicht aktualisiert werden. Bereits gestartete Anfragen vor einer Wiederholung unter Ergebnisse prüfen.');}
      }
    });
  }
  function changeProject(value: string) {
    setProjectId(value);
    setContextId(undefined);
    setRequirementId(undefined);
    setEntityId(undefined);
    setSaved(null);
    setSelected([]);
    setInstructionEntity(undefined);
    setCurrentExecution(null);
    setSource((s) => ({
      ...s,
      requirement: { ...s.requirement, contextVersionId: undefined },
    }));
    setNotice(
      "Projekt geändert. Die eingegebenen Inhalte bleiben im Entwurf; eine neue Prompt-Reihe wird erstellt.",
    );
  }
  const history = executions.filter(
    (e) =>
      e.intent.promptVersionId === saved?.id ||
      versions.some(
        (v) => v.id === e.intent.promptVersionId && v.entityId === entityId,
      ),
  );
  const activeTariff =
    settings.provider === "openai" && settings.tariff?.model === settings.model
      ? settings.tariff
      : null;
  return (
    <div className="studio-grid">
      <section className="panel studio-editor">
        <div className="panel-heading">
          <h2>Was möchtest du entwickeln?</h2>
          <button
            type="button"
            className="text-button"
            disabled={busy}
            onClick={() => {
              setSource((s) => ({
                ...s,
                requirement: { ...emptyRequirement },
              }));
              setRequirementId(undefined);
              setEntityId(undefined);
              setSaved(null);
              setInstructionEntity(undefined);
              setCustom("");
              setManualText(null);
              setCurrentExecution(null);
              setTags("");
              setNotice(
                "Neuer Prompt. Projektkontext und ausgewählte Instruktionen bleiben verfügbar.",
              );
            }}
          >
            Neuer Prompt
          </button>
        </div>
        <fieldset disabled={busy} className="studio-fieldset">
          <p>
            Beschreibe die Aufgabe. Kontext und genaue Vorgaben kannst du bei
            Bedarf ergänzen.
          </p>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div aria-live="polite">
            {notice && <p className="notice">{notice}</p>}
          </div>
          <div className="two-columns">
            <label className="field">
              <span>Projekt</span>
              <select
                value={projectId}
                disabled={busy}
                onChange={(e) => changeProject(e.target.value)}
              >
                <option value="">Neues Projekt</option>
                {projects.map((p) => (
                  <option key={p.entityId} value={p.entityId}>
                    {(p.payload as { name: string }).name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Aufgabentyp</span>
              <select
                value={taskType}
                disabled={busy}
                onChange={(e) => setTaskType(e.target.value as typeof taskType)}
              >
                {Object.entries(taskTypeLabels).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {!projectId && (
            <label className="field">
              <span>Name des neuen Projekts *</span>
              <input
                required
                value={projectName}
                maxLength={160}
                onChange={(e) => setProjectName(e.target.value)}
              />
              <small>
                Wird erst beim Speichern oder Ausführen angelegt. Keine
                Demo-Daten.
              </small>
            </label>
          )}
          <Field
            label="Deine Aufgabe"
            required
            rows={6}
            value={source.requirement.original}
            onChange={(v) => updateRequirement("original", v)}
            help="Was soll die Lösung tun? Nenne auch wichtige Randfälle."
          />
          <label className="field">
            <span>Programmiersprache / Stack</span>
            <input
              value={source.context.stack}
              onChange={(e) => updateContext("stack", e.target.value)}
              placeholder="z. B. TypeScript, React, Node.js"
            />
          </label>
          <Field
            label="Zusätzliche Anforderungen"
            value={source.requirement.constraints}
            onChange={(v) => updateRequirement("constraints", v)}
            help="Optional: erlaubte Bibliotheken, Einschränkungen oder Konventionen."
          />
          <Field
            label="Gewünschtes Ausgabeformat"
            rows={2}
            value={outputFormat}
            onChange={setOutputFormat}
            help="Optional, z. B. ausschließlich Code oder Code mit kurzer Erklärung."
          />
          <button
            type="button"
            className="primary"
            disabled={busy || !draft}
            onClick={() => {
              if (manualText !== null) {
                setNotice(
                  "Der bearbeitete Finaltext bleibt erhalten. Mit „Aus Quelle übernehmen“ kannst du ihn bewusst ersetzen.",
                );
              } else
                setNotice(
                  "Prompt lokal und deterministisch erstellt. Es wurde keine KI-Anfrage gesendet.",
                );
            }}
          >
            Prompt erstellen
          </button>
          <details
            className="advanced"
            open={advanced}
            onToggle={(e) => setAdvanced(e.currentTarget.open)}
          >
            <summary>Erweiterte Einstellungen</summary>
            <p>
              Alle vorhandenen Metadaten bleiben auch im einfachen Modus
              erhalten.
            </p>
            <div className="two-columns">
              <label className="field">
                <span>Kontextversion laden</span>
                <select
                  value={contextId ?? ""}
                  onChange={(e) => {
                    const v = versions.find((v) => v.id === e.target.value);
                    if (v) {
                      setContextId(v.id);
                      setSource((s) => ({
                        ...s,
                        context: v.payload as Source["context"],
                      }));
                    }
                  }}
                >
                  <option value="">Neuer Kontext</option>
                  {versions
                    .filter(
                      (v) => v.kind === "context" && v.projectId === projectId,
                    )
                    .map((v) => (
                      <option key={v.id} value={v.id}>
                        v{v.version} · {v.id.slice(0, 8)}
                      </option>
                    ))}
                </select>
              </label>
              <label className="field">
                <span>Anforderung laden</span>
                <select
                  value={requirementId ?? ""}
                  onChange={(e) => {
                    const v = versions.find((v) => v.id === e.target.value);
                    if (v) {
                      const r = v.payload as Source["requirement"],
                        c = versions.find((v) => v.id === r.contextVersionId);
                      setRequirementId(v.id);
                      if (c) setContextId(c.id);
                      setSource((s) => ({
                        ...s,
                        requirement: r,
                        context: c
                          ? (c.payload as Source["context"])
                          : s.context,
                      }));
                    }
                  }}
                >
                  <option value="">Neue Anforderung</option>
                  {versions
                    .filter(
                      (v) =>
                        v.kind === "requirement" && v.projectId === projectId,
                    )
                    .map((v) => (
                      <option key={v.id} value={v.id}>
                        v{v.version} ·{" "}
                        {(v.payload as Source["requirement"]).original.slice(
                          0,
                          40,
                        )}
                      </option>
                    ))}
                </select>
              </label>
            </div>
            {Object.entries(contextLabels).map(([key, label]) => (
              <Field
                key={key}
                label={label}
                value={source.context[key as keyof typeof contextLabels]}
                onChange={(v) =>
                  updateContext(key as keyof Source["context"], v)
                }
                rows={2}
              />
            ))}
            <label className="field">
              <span>Anforderungsart</span>
              <select
                value={source.requirement.type}
                onChange={(e) => updateRequirement("type", e.target.value)}
              >
                <option value="requirement">Anforderung</option>
                <option value="story">User Story</option>
              </select>
            </label>
            {Object.entries(requirementLabels).map(([key, label]) => (
              <Field
                key={key}
                label={label}
                value={
                  source.requirement[key as keyof typeof requirementLabels]
                }
                onChange={(v) =>
                  updateRequirement(key as keyof Source["requirement"], v)
                }
                code={key === "visibleCode"}
                rows={key === "visibleCode" ? 6 : 2}
              />
            ))}
            <h3>Instruktionsvorlagen & Versionen</h3>
            {!instructionVersions.length && (
              <p>
                Noch keine Instruktionen in diesem Projekt. Eigene Anweisungen
                unten werden beim Speichern als Version angelegt.
              </p>
            )}
            {instructionVersions.map((v) => {
              const i = payloadSchemas.instruction.parse(v.payload);
              return (
                <label className="instruction-card" key={v.id}>
                  <span>
                    <input
                      type="checkbox"
                      checked={selected.includes(v.id)}
                      onChange={(e) =>
                        setSelected((ids) =>
                          e.target.checked
                            ? [...ids, v.id]
                            : ids.filter((id) => id !== v.id),
                        )
                      }
                    />{" "}
                    {i.name} · v{v.version} · {i.category}
                  </span>
                  <pre>{i.text}</pre>
                  <button
                    type="button"
                    className="text-button"
                    onClick={(e) => {
                      e.preventDefault();
                      setInstructionName(i.name);
                      setInstructionCategory(i.category);
                      setInstructionEntity(v.entityId);
                      setSelected((ids) => ids.filter((id) => id !== v.id));
                      setCustom(i.text);
                    }}
                  >
                    Neue Version vorbereiten
                  </button>
                </label>
              );
            })}
            <div className="two-columns">
              <label className="field">
                <span>Name der eigenen Instruktion</span>
                <input
                  value={instructionName}
                  onChange={(e) => setInstructionName(e.target.value)}
                />
              </label>
              <label className="field">
                <span>Kategorie</span>
                <select
                  value={instructionCategory}
                  onChange={(e) =>
                    setInstructionCategory(
                      e.target.value as typeof instructionCategory,
                    )
                  }
                >
                  <option value="role">Rolle</option>
                  <option value="format">Ausgabeformat</option>
                  <option value="constraint">Einschränkung</option>
                  <option value="quality">Qualität</option>
                </select>
              </label>
            </div>
            <Field
              label="Eigene Anweisungen"
              value={custom}
              onChange={setCustom}
            />
            <button
              type="button"
              className="secondary"
              disabled={!projectId || !custom.trim() || busy}
              onClick={() =>
                act(async () => {
                  const response = await fetch("/api/workspace", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      action: "instruction",
                      projectId,
                      entityId: instructionEntity,
                      instruction: {
                        name: instructionName,
                        category: instructionCategory,
                        text: custom,
                      },
                    }),
                  });
                  const data = await response.json();
                  if (!response.ok) throw Error(data.error);
                  await onRefresh();
                  setSelected((ids) => [
                    ...ids.filter(
                      (id) =>
                        !instructionVersions.some(
                          (i) =>
                            i.id === id && i.entityId === data.result.entityId,
                        ),
                    ),
                    data.result.id,
                  ]);
                  setCustom("");
                  setInstructionEntity(undefined);
                  setNotice(
                    "Instruktionsvorlage versioniert gespeichert und ausgewählt.",
                  );
                })
              }
            >
              {instructionEntity
                ? "Neue Instruktionsversion speichern"
                : "Als Instruktionsvorlage speichern"}
            </button>
            {instructionEntity && (
              <p className="helper">
                Bitte die überarbeitete Instruktionsversion zuerst speichern.
                Danach kann der Prompt gespeichert oder ausgeführt werden.
              </p>
            )}
            {!projectId && (
              <p className="helper">
                Eigene Anweisungen werden auch beim ersten Prompt-Speichern
                versioniert angelegt.
              </p>
            )}
            <label className="field">
              <span>Tags (Komma getrennt)</span>
              <input value={tags} onChange={(e) => setTags(e.target.value)} />
            </label>
            {saved && (
              <p className="hash">
                Version {saved.version} · {saved.id}
                <br />
                SHA-256: {(saved.payload as PromptPayload).textHash}
              </p>
            )}
          </details>
        </fieldset>
      </section>
      <div className="studio-output">
        <section className="panel">
          <div className="panel-heading">
            <h2>Dein Prompt</h2>
            <span className="pill">
              {edited ? "Manuell bearbeitet" : "Strukturiert"}
            </span>
          </div>
          <p className="helper">
            Genau dieser Text wird bei „Mit KI ausführen“ gesendet. Die
            strukturierten Quelldaten bleiben separat erhalten.
          </p>
          {manualText !== null ? (
            <Field
              label="Finalen Prompt bearbeiten"
              code
              rows={15}
              value={manualText}
              onChange={setManualText}
            />
          ) : draft ? (
            <pre className="prompt-preview" tabIndex={0}>
              {draft}
            </pre>
          ) : (
            <div className="empty">
              Beschreibe deine Aufgabe. Die Vorschau entsteht ohne API-Aufruf.
            </div>
          )}
          <div className="card-actions">
            <button
              type="button"
              className="secondary"
              disabled={!visible || busy}
              onClick={() => setManualText(visible)}
            >
              Prompt bearbeiten
            </button>
            {manualText !== null && (
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setManualText(null);
                  setNotice("Finaltext wieder aus der Quelle erstellt.");
                }}
              >
                Aus Quelle übernehmen
              </button>
            )}
            <button
              type="button"
              className="text-button"
              disabled={!visible}
              onClick={() =>
                act(async () => {
                  await navigator.clipboard.writeText(visible);
                  setNotice("Prompt kopiert.");
                })
              }
            >
              Kopieren
            </button>
            <button
              type="button"
              className="text-button"
              disabled={!visible}
              onClick={() => download("prompt.txt", visible)}
            >
              TXT exportieren
            </button>
          </div>
          <div className="studio-estimate">
            <span>
              ≈ {Math.ceil(Array.from(visible).length / 4)} Eingabetokens ·
              Zeichen / 4, grobe Schätzung
            </span>
            <span>Modell: {settings.model}</span>
            <span>
              Eingabekosten geschätzt:{" "}
              {activeTariff
                ? money(
                    (Math.ceil(Array.from(visible).length / 4) / 1e6) *
                      activeTariff.inputPerMillion,
                    activeTariff.currency,
                  )
                : settings.provider === "mock"
                  ? "Mock · keine API-Kosten"
                  : "Preis nicht verfügbar"}
            </span>
          </div>
          <label className="field">
            <span>Ausgewähltes Modell</span>
            <input
              readOnly
              value={
                settings.provider === "mock"
                  ? "Mock · offline"
                  : `OpenAI · ${settings.model}`
              }
            />
            <button
              type="button"
              className="text-button align-left"
              onClick={onSettings}
            >
              Anbieter oder Modell in Einstellungen ändern
            </button>
          </label>
          {settings.provider === "openai" && (
            <div className="consent">
              <label>
                <input
                  type="checkbox"
                  checked={approvePaid}
                  disabled={busy}
                  onChange={(e) => setApprovePaid(e.target.checked)}
                />{" "}
                Diesen Prompt an OpenAI senden. Die Anfrage kann API-Kosten
                verursachen; lokale Limits sind keine
                Anbieter-Abrechnungssperre.
              </label>
              {!activeTariff && (
                <label>
                  <input
                    type="checkbox"
                    checked={approveUnknown}
                    disabled={busy}
                    onChange={(e) => setApproveUnknown(e.target.checked)}
                  />{" "}
                  Preis nicht verfügbar: unbekannte Kosten für diese einzelne
                  Anfrage bestätigen. Zusätzlich in Einstellungen freigeben.
                </label>
              )}
            </div>
          )}
          <div className="card-actions">
            <button
              type="button"
              className="primary"
              disabled={
                busy ||
                !!instructionEntity ||
                !visible ||
                !source.requirement.original.trim() ||
                (settings.provider === "openai" &&
                  (!approvePaid || (!activeTariff && !approveUnknown)))
              }
              onClick={execute}
            >
              {running
                ? "Antwort wird generiert …"
                : currentExecution
                  ? "Erneut ausführen"
                  : "Mit KI ausführen"}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy || !draft || !visible || !!instructionEntity}
              onClick={() =>
                act(async () => {
                  const v = await save();
                  setNotice(`Prompt-Version ${v.version} gespeichert.`);
                })
              }
            >
              Prompt speichern
            </button>
            {running && (
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  productApi({ action: "cancel", id: running })
                    .then((d) => setNotice(d.warning))
                    .catch((e) => setError(e.message))
                }
              >
                Abbrechen
              </button>
            )}
          </div>
          <p className="helper">
            {settings.provider === "mock"
              ? "Offline-Mock: Antworten sind synthetisch und keine Forschungsdaten."
              : "Einzelne Produktanfrage. Keine automatische Wiederholung und kein Forschungsversuch."}
          </p>
        </section>
        <section className="panel">
          <h2>Antwort</h2>
          {currentExecution ? (
            <ExecutionDetail execution={currentExecution} />
          ) : (
            <div className="empty">
              Noch keine Antwort. Erstelle einen Prompt und starte eine Anfrage
              ausdrücklich.
            </div>
          )}
        </section>
        {history.length > 0 && (
          <section className="panel">
            <h2>Ausführungsverlauf</h2>
            {history.map((e) => (
              <button
                type="button"
                className="history-row"
                key={e.intent.id}
                onClick={() => setCurrentExecution(e)}
              >
                {new Date(e.intent.createdAt).toLocaleString("de-DE")} ·{" "}
                {e.intent.requestedModel} ·{" "}
                {e.outcome ? statuses[e.outcome.status] : "Laufend"}
              </button>
            ))}
          </section>
        )}
      </div>
    </div>
  );
}
