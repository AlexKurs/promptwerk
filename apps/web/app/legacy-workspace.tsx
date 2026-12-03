"use client";
import { useEffect, useMemo, useState } from "react";
import {
  emptyContext,
  emptyRequirement,
  type Version,
  type Source,
  type Pair,
} from "@promptwerk/domain";

type View = "builder" | "library" | "experiments" | "settings";
const contextLabels: Record<string, string> = {
  goals: "Projektziele",
  stack: "Sprache & technischer Stack",
  interfaces: "Schnittstellen & Architektur",
  quality: "Qualitätsziele",
  constraints: "Projektgrenzen",
};
const requirementLabels: Record<string, string> = {
  original: "Originalanforderung",
  actor: "Als …",
  action: "möchte ich …",
  benefit: "damit …",
  inputs: "Eingaben & Randfälle",
  outputs: "Ausgaben & Signatur",
  constraints: "Einschränkungen",
  acceptance: "Akzeptanzkriterien",
  questions: "Offene Fragen",
  examples: "Sichtbare Beispiele",
  visibleCode: "Sichtbarer Programmcode",
};
async function api(body: unknown) {
  const res = await fetch("/api/workspace", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? "Anfrage fehlgeschlagen.");
  return data;
}
function download(name: string, value: unknown, text = false) {
  const blob = new Blob(
    [text ? String(value) : JSON.stringify(value, null, 2)],
    { type: text ? "text/plain;charset=utf-8" : "application/json" },
  );
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function latest(rows: Version[]) {
  const map = new Map<string, Version>();
  for (const v of rows)
    if (!map.has(v.entityId) || map.get(v.entityId)!.version < v.version)
      map.set(v.entityId, v);
  return [...map.values()];
}
function Field({
  label,
  value,
  onChange,
  rows = 3,
  required = false,
  code = false,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  rows?: number;
  required?: boolean;
  code?: boolean;
}) {
  return (
    <label className="field">
      <span>
        {label}
        {required && <span className="required"> *</span>}
      </span>
      <textarea
        className={code ? "code" : ""}
        rows={rows}
        value={value}
        required={required}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}
export default function Workspace({
  initialView = "builder",
  embedded = false,
  initialProjectId = "",
}: {
  initialView: View;
  embedded?: boolean;
  initialProjectId?: string;
}) {
  const [versions, setVersions] = useState<Version[]>([]),
    [plans, setPlans] = useState<any[]>([]),
    [projectId, setProjectId] = useState(""),
    [view, setView] = useState<View>(initialView),
    [step, setStep] = useState(0);
  const [context, setContext] = useState({ ...emptyContext }),
    [requirement, setRequirement] = useState<Source["requirement"]>({
      ...emptyRequirement,
    }),
    [instructionIds, setInstructionIds] = useState<string[]>([]);
  const [contextId, setContextId] = useState<string>(),
    [requirementId, setRequirementId] = useState<string>(),
    [promptEntity, setPromptEntity] = useState<string>(),
    [savedId, setSavedId] = useState(""),
    [tags, setTags] = useState("");
  const [previewResult, setPreview] = useState<any>(null),
    [notice, setNotice] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [projectName, setProjectName] = useState(""),
    [projectDescription, setProjectDescription] = useState("");
  const [instruction, setInstruction] = useState({
      name: "",
      category: "role" as "role" | "format" | "constraint" | "quality",
      text: "",
    }),
    [instructionEntity, setInstructionEntity] = useState<string>();
  const [search, setSearch] = useState(""),
    [historyEntity, setHistoryEntity] = useState(""),
    [leftId, setLeftId] = useState(""),
    [rightId, setRightId] = useState(""),
    [diff, setDiff] = useState<{ type: string; text: string }[]>([]);
  const [pairDraft, setPairDraft] = useState<Pair | null>(null),
    [pairPrompt, setPairPrompt] = useState(""),
    [planPreview, setPlanPreview] = useState<any>(null);
  const projects = latest(versions.filter((v) => v.kind === "project")),
    project = projects.find((p) => p.entityId === projectId);
  const local = versions.filter((v) => v.projectId === projectId),
    instructions = local.filter((v) => v.kind === "instruction"),
    prompts = local.filter((v) => v.kind === "prompt"),
    pairs = local.filter((v) => v.kind === "pair");
  const chosen = instructions.filter((i) => instructionIds.includes(i.id));
  const source: Source = useMemo(
    () => ({
      context,
      requirement,
      instructions: instructionIds
        .map((id) => instructions.find((v) => v.id === id)?.payload)
        .filter(Boolean) as Source["instructions"],
    }),
    [context, requirement, instructionIds, versions, projectId],
  );
  const preview =
    previewResult?.sourceSnapshot === JSON.stringify(source)
      ? previewResult
      : null;
  async function refresh() {
    const res = await fetch("/api/workspace", { cache: "no-store" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    setVersions(data.versions);
    setPlans(data.plans);
    return data.versions as Version[];
  }
  useEffect(() => {
    refresh()
      .then((rows) => {
        const p = rows.find((v) => v.kind === "project");
        if (p && !initialProjectId) setProjectId(p.entityId);
      })
      .catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    setContext({ ...emptyContext });
    setRequirement({ ...emptyRequirement });
    setContextId(undefined);
    setRequirementId(undefined);
    setInstructionIds([]);
    setPromptEntity(undefined);
    setSavedId("");
    setTags("");
    setStep(0);
    setPairPrompt("");
    setPairDraft(null);
  }, [projectId]);
  useEffect(() => {
    if (!requirement.original.trim()) {
      setPreview(null);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      api({ action: "preview", source })
        .then((data) => {
          if (active)
            setPreview({ ...data, sourceSnapshot: JSON.stringify(source) });
        })
        .catch(() => {
          if (active) setPreview(null);
        });
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [source]);
  useEffect(() => {
    if (!pairPrompt) {
      setPairDraft(null);
      return;
    }
    let active = true;
    api({ action: "pair-preview", promptId: pairPrompt })
      .then((d) => {
        if (active) setPairDraft(d.result);
      })
      .catch((e) => setError(e.message));
    return () => {
      active = false;
    };
  }, [pairPrompt]);
  useEffect(() => {
    const a = prompts.find((v) => v.id === leftId)?.payload as any,
      b = prompts.find((v) => v.id === rightId)?.payload as any;
    if (!a || !b) {
      setDiff([]);
      return;
    }
    let active = true;
    api({ action: "diff", a: a.resolved, b: b.resolved }).then((d) => {
      if (active) setDiff(d.result);
    });
    return () => {
      active = false;
    };
  }, [leftId, rightId]);
  async function act(fn: () => Promise<void>) {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function loadPrompt(v: Version, duplicate = false) {
    const p = v.payload as any;
    setContext(p.source.context);
    setRequirement(p.source.requirement);
    setInstructionIds(p.refs.instructions);
    setContextId(p.refs.context);
    setRequirementId(p.refs.requirement);
    setPromptEntity(duplicate ? undefined : v.entityId);
    setTags(p.tags.join(", "));
    setSavedId(duplicate ? "" : v.id);
    setStep(3);
    setView("builder");
    setNotice(
      duplicate
        ? "Kopie vorbereitet. Speichern legt eine neue Prompt-Reihe an."
        : `Version ${v.version} geladen. Änderungen werden als neue Version gespeichert.`,
    );
  }
  async function savePrompt() {
    await act(async () => {
      const { result } = await api({
        action: "prompt",
        projectId,
        context,
        requirement,
        instructionIds,
        contextId,
        requirementId,
        entityId: promptEntity,
        tags: tags
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      });
      await refresh();
      setContextId(result.payload.refs.context);
      setRequirementId(result.payload.refs.requirement);
      setPromptEntity(result.entityId);
      setSavedId(result.id);
      setPairPrompt(result.id);
      setNotice(`Prompt-Version ${result.version} unveränderlich gespeichert.`);
    });
  }
  useEffect(() => {
    setView(initialView);
  }, [initialView]);
  useEffect(() => {
    if (initialProjectId) setProjectId(initialProjectId);
  }, [initialProjectId]);
  const pairPrompts = prompts.filter(
    (v) => (v.payload as { renderer?: string }).renderer === "sections-v1",
  );
  const Content = embedded ? "section" : "main";
  const history = prompts
    .filter((p) => p.entityId === historyEntity)
    .sort((a, b) => b.version - a.version);
  return (
    <div className={embedded ? "shell legacy-embedded" : "shell"}>
      <aside className="sidebar">
        <a className="brand" href="/" aria-label="Promptwerk Start">
          <span className="brand-mark">
            p<span>↗</span>
          </span>
          <span>
            promptwerk<small>STRUKTUR MIT SUBSTANZ</small>
          </span>
        </a>
        <div className="workspace-caption">DEIN ARBEITSBEREICH</div>
        <label className="project-select">
          <span>Projekt</span>
          <select
            aria-label="Aktives Projekt"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
          >
            <option value="">Projekt auswählen</option>
            {projects.map((p) => (
              <option key={p.entityId} value={p.entityId}>
                {(p.payload as any).name}
              </option>
            ))}
          </select>
        </label>
        <nav aria-label="Hauptnavigation">
          {(
            [
              ["builder", "◧", "Prompt erstellen"],
              ["library", "▤", "Bibliothek"],
              ["experiments", "⇄", "Experimente"],
              ["settings", "⚙", "Daten & Sicherung"],
            ] as const
          ).map(([id, icon, label]) => (
            <button
              key={id}
              className={view === id ? "nav-item active" : "nav-item"}
              onClick={() => setView(id)}
            >
              <span aria-hidden="true">{icon}</span>
              {label}
              {id === "library" && <b>{latest(prompts).length}</b>}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <span className="status-dot" /> Lokal auf diesem Gerät
          <p>Deine Inhalte bleiben in deiner lokalen Datenbank.</p>
          <span className="version">PROTOTYP · 0.1</span>
        </div>
      </aside>
      <Content>
        <header className="topbar">
          <span>
            {project
              ? (project.payload as any).name
              : "Willkommen im Arbeitsbereich"}{" "}
            <span className="breadcrumb">
              /{" "}
              {view === "builder"
                ? "Prompt Builder"
                : view === "library"
                  ? "Bibliothek"
                  : view === "experiments"
                    ? "Experimente"
                    : "Daten & Sicherung"}
            </span>
          </span>
          <span className="local-badge">
            <span className="status-dot" /> Offline bereit · Mock
          </span>
        </header>
        <div className="page-content">
          <div aria-live="polite">
            {notice && <p className="notice">✓ {notice}</p>}
          </div>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          {!project && (!embedded || view === "builder") && (
            <section className="welcome-card">
              <div>
                <span className="eyebrow">
                  EIN GUTER PROMPT BEGINNT MIT KONTEXT
                </span>
                <h1>Ein Platz für klare Anforderungen.</h1>
                <p>
                  Lege dein erstes Projekt an. Verbinde Kontext, Anforderungen
                  und Instruktionen zu einem nachvollziehbaren Prompt.
                </p>
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  act(async () => {
                    const { result } = await api({
                      action: "project",
                      name: projectName,
                      description: projectDescription,
                    });
                    await refresh();
                    setProjectId(result.entityId);
                    setProjectName("");
                    setProjectDescription("");
                    setNotice("Projekt angelegt.");
                  });
                }}
              >
                <label className="field">
                  <span>Projektname *</span>
                  <input
                    required
                    maxLength={160}
                    value={projectName}
                    onChange={(e) => setProjectName(e.target.value)}
                    placeholder="z. B. Aufgabenverwaltung"
                  />
                </label>
                <Field
                  label="Beschreibung"
                  value={projectDescription}
                  onChange={setProjectDescription}
                />
                <button className="primary" disabled={busy}>
                  Projekt anlegen <span>↗</span>
                </button>
              </form>
            </section>
          )}
          {view === "builder" && project && (
            <>
              <div className="page-heading">
                <div>
                  <span className="eyebrow">PROMPT BUILDER</span>
                  <h1>Von der Anforderung zum Prompt.</h1>
                  <p>
                    Wissen festhalten. Anweisungen verbinden. Präzise
                    formulieren.
                  </p>
                </div>
                <button
                  className="secondary"
                  onClick={() => {
                    setProjectId("");
                    setView("builder");
                  }}
                >
                  + Neues Projekt
                </button>
              </div>
              <div
                className="steps"
                role="tablist"
                aria-label="Prompt-Schritte"
              >
                {[
                  "Projektkontext",
                  "Anforderung",
                  "Instruktionen",
                  "Vorschau",
                ].map((s, i) => (
                  <button
                    role="tab"
                    aria-selected={step === i}
                    key={s}
                    className={step === i ? "step selected" : "step"}
                    onClick={() => setStep(i)}
                  >
                    <span>{i + 1}</span>
                    {s}
                    {i < 3 && <i>→</i>}
                  </button>
                ))}
              </div>
              <div className="builder-grid">
                <section className="panel editor">
                  <div className="panel-heading">
                    <span className="eyebrow">SCHRITT {step + 1} VON 4</span>
                    <span className="subtle">
                      {savedId ? "Gespeicherte Vorlage geladen" : "Entwurf"}
                    </span>
                  </div>
                  {step === 0 && (
                    <>
                      <h2>Den Rahmen festlegen.</h2>
                      <p className="intro">
                        Dieser Kontext wird wortgetreu in deinen Prompt
                        übernommen. Lass Unbekanntes offen.
                      </p>
                      {local.some((v) => v.kind === "context") && (
                        <label className="field">
                          <span>Gespeicherte Kontextversion laden</span>
                          <select
                            value={contextId ?? ""}
                            onChange={(e) => {
                              const v = local.find(
                                (v) => v.id === e.target.value,
                              );
                              if (v) {
                                setContextId(v.id);
                                setContext(v.payload as any);
                              }
                            }}
                          >
                            <option value="">Neuer Kontext</option>
                            {local
                              .filter((v) => v.kind === "context")
                              .map((v) => (
                                <option key={v.id} value={v.id}>
                                  Version {v.version} · {v.id.slice(0, 8)}
                                </option>
                              ))}
                          </select>
                        </label>
                      )}
                      {Object.entries(contextLabels).map(([key, label]) => (
                        <Field
                          key={key}
                          label={label}
                          value={context[key as keyof typeof context]}
                          onChange={(value) =>
                            setContext({ ...context, [key]: value })
                          }
                          rows={key === "stack" ? 3 : 2}
                        />
                      ))}
                    </>
                  )}
                  {step === 1 && (
                    <>
                      <h2>Was soll entstehen?</h2>
                      <p className="intro">
                        Halte die ursprüngliche Aufgabe und ihre überprüfbaren
                        Kriterien fest.
                      </p>
                      {local.some((v) => v.kind === "requirement") && (
                        <label className="field">
                          <span>Gespeicherte Anforderung laden</span>
                          <select
                            value={requirementId ?? ""}
                            onChange={(e) => {
                              const v = local.find(
                                (v) => v.id === e.target.value,
                              );
                              if (v) {
                                const r = v.payload as Source["requirement"];
                                setRequirement(r);
                                setRequirementId(v.id);
                                if (r.contextVersionId) {
                                  const c = local.find(
                                    (v) => v.id === r.contextVersionId,
                                  );
                                  if (c) {
                                    setContext(c.payload as any);
                                    setContextId(c.id);
                                  }
                                }
                              }
                            }}
                          >
                            <option value="">Neue Anforderung</option>
                            {local
                              .filter((v) => v.kind === "requirement")
                              .map((v) => (
                                <option key={v.id} value={v.id}>
                                  v{v.version} ?{" "}
                                  {(v.payload as any).original.slice(0, 65)}
                                </option>
                              ))}
                          </select>
                        </label>
                      )}
                      <label className="field">
                        <span>Art der Anforderung</span>
                        <select
                          value={requirement.type}
                          onChange={(e) =>
                            setRequirement({
                              ...requirement,
                              type: e.target.value as "requirement" | "story",
                              ...(e.target.value === "requirement"
                                ? { actor: "", action: "", benefit: "" }
                                : {}),
                            })
                          }
                        >
                          <option value="requirement">Anforderung</option>
                          <option value="story">User Story</option>
                        </select>
                      </label>
                      {Object.entries(requirementLabels)
                        .filter(
                          ([key]) =>
                            requirement.type === "story" ||
                            !["actor", "action", "benefit"].includes(key),
                        )
                        .map(([key, label]) => (
                          <Field
                            key={key}
                            label={label}
                            value={
                              requirement[key as keyof typeof requirement] ?? ""
                            }
                            onChange={(value) =>
                              setRequirement({ ...requirement, [key]: value })
                            }
                            required={key === "original"}
                            rows={key === "original" ? 5 : 3}
                            code={key === "visibleCode"}
                          />
                        ))}
                    </>
                  )}
                  {step === 2 && (
                    <>
                      <h2>Klare Anweisungen, bewusst gewählt.</h2>
                      <p className="intro">
                        Nur ausgewählte Versionen werden eingefügt. Der genaue
                        Wortlaut steht unter jeder Auswahl.
                      </p>
                      {instructions.length === 0 && (
                        <div className="empty">
                          Noch keine Instruktionen. Lege eine Rolle, ein
                          Ausgabeformat oder eine Qualitätsanforderung an.
                        </div>
                      )}
                      {instructions.map((v) => {
                        const i = v.payload as any;
                        return (
                          <div className="instruction-card" key={v.id}>
                            <label>
                              <input
                                type="checkbox"
                                checked={instructionIds.includes(v.id)}
                                onChange={(e) =>
                                  setInstructionIds(
                                    e.target.checked
                                      ? [...instructionIds, v.id]
                                      : instructionIds.filter(
                                          (id) => id !== v.id,
                                        ),
                                  )
                                }
                              />
                              <strong>{i.name}</strong>{" "}
                              <span className="pill">
                                v{v.version} · {i.category}
                              </span>
                            </label>
                            <pre>{i.text}</pre>
                            <button
                              className="text-button"
                              onClick={() => {
                                setInstruction(i);
                                setInstructionEntity(v.entityId);
                              }}
                            >
                              Neue Version erstellen
                            </button>
                          </div>
                        );
                      })}
                      <form
                        className="inset-form"
                        onSubmit={(e) => {
                          e.preventDefault();
                          act(async () => {
                            const { result } = await api({
                              action: "instruction",
                              projectId,
                              entityId: instructionEntity,
                              instruction,
                            });
                            await refresh();
                            setInstructionIds((ids) => [
                              ...ids.filter(
                                (id) =>
                                  !instructions.some(
                                    (i) =>
                                      i.id === id &&
                                      i.entityId === result.entityId,
                                  ),
                              ),
                              result.id,
                            ]);
                            setInstruction({
                              name: "",
                              category: "role",
                              text: "",
                            });
                            setInstructionEntity(undefined);
                            setNotice(
                              "Instruktionsversion gespeichert und ausgewählt.",
                            );
                          });
                        }}
                      >
                        <h3>
                          {instructionEntity
                            ? "Instruktion versionieren"
                            : "Instruktion hinzufügen"}
                        </h3>
                        <label className="field">
                          <span>Name *</span>
                          <input
                            value={instruction.name}
                            required
                            onChange={(e) =>
                              setInstruction({
                                ...instruction,
                                name: e.target.value,
                              })
                            }
                          />
                        </label>
                        <label className="field">
                          <span>Kategorie</span>
                          <select
                            value={instruction.category}
                            onChange={(e) =>
                              setInstruction({
                                ...instruction,
                                category: e.target.value as any,
                              })
                            }
                          >
                            <option value="role">Rolle</option>
                            <option value="format">Ausgabeformat</option>
                            <option value="constraint">Einschränkung</option>
                            <option value="quality">Qualität</option>
                          </select>
                        </label>
                        <Field
                          label="Genauer Wortlaut"
                          required
                          value={instruction.text}
                          onChange={(text) =>
                            setInstruction({ ...instruction, text })
                          }
                        />
                        <button className="secondary" disabled={busy}>
                          Instruktion speichern
                        </button>
                      </form>
                    </>
                  )}
                  {step === 3 && (
                    <>
                      <h2>Bereit für die nächste Version.</h2>
                      <p className="intro">
                        Beim Speichern werden geänderte Inhalte als neue
                        Versionen abgelegt. Der Prompt hält die konkreten
                        Inhaltsversionen und den vollständigen Text fest.
                      </p>
                      <label className="field">
                        <span>Tags (durch Komma getrennt)</span>
                        <input
                          value={tags}
                          onChange={(e) => setTags(e.target.value)}
                          placeholder="typescript, codegenerierung"
                        />
                      </label>
                      <div className="summary-list">
                        <div>
                          <span>Projekt</span>
                          <strong>{(project.payload as any).name}</strong>
                        </div>
                        <div>
                          <span>Instruktionen</span>
                          <strong>{chosen.length} ausgewählt</strong>
                        </div>
                        <div>
                          <span>Versionierung</span>
                          <strong>
                            {promptEntity
                              ? "Neue Version der geladenen Reihe"
                              : "Neue Prompt-Reihe"}
                          </strong>
                        </div>
                      </div>
                      {savedId && <p className="hash">Version-ID: {savedId}</p>}
                      <button
                        className="primary"
                        disabled={busy || !preview}
                        onClick={savePrompt}
                      >
                        Prompt-Version speichern <span>↗</span>
                      </button>
                    </>
                  )}
                  {step < 2 && (
                    <button
                      className="secondary"
                      disabled={
                        busy || (step === 1 && !requirement.original.trim())
                      }
                      onClick={() =>
                        act(async () => {
                          const d = await api({
                            action: "content",
                            projectId,
                            context,
                            contextId,
                            requirement: step === 1 ? requirement : undefined,
                            requirementId,
                          });
                          await refresh();
                          setContextId(d.result.context.id);
                          if (d.result.requirement)
                            setRequirementId(d.result.requirement.id);
                          setNotice(
                            step === 0
                              ? "Kontextversion gespeichert."
                              : "Anforderung und Kontext versioniert gespeichert.",
                          );
                        })
                      }
                    >
                      {step === 0
                        ? "Kontextversion speichern"
                        : "Anforderung speichern"}
                    </button>
                  )}
                  <div className="editor-footer">
                    <span className="subtle">
                      * Pflichtfeld · keine automatische Ergänzung
                    </span>
                    {step < 3 && (
                      <button
                        className="primary small"
                        onClick={() => setStep(step + 1)}
                      >
                        Weiter →
                      </button>
                    )}
                    {step > 0 && (
                      <button
                        className="text-button"
                        onClick={() => setStep(step - 1)}
                      >
                        Zurück
                      </button>
                    )}
                  </div>
                </section>
                <aside className="panel preview-panel">
                  <div className="preview-heading">
                    <div>
                      <span className="eyebrow">LIVE-VORSCHAU</span>
                      <h2>Dein Prompt</h2>
                    </div>
                    <span className="pill">B · strukturiert</span>
                  </div>
                  {preview ? (
                    <>
                      <pre className="prompt-preview" tabIndex={0}>
                        {preview.text}
                      </pre>
                      <div className="preview-actions">
                        <button
                          className="secondary"
                          onClick={() =>
                            act(async () => {
                              await navigator.clipboard.writeText(preview.text);
                              setNotice("Vorschau kopiert.");
                            })
                          }
                        >
                          Kopieren
                        </button>
                        <button
                          className="text-button"
                          onClick={() =>
                            download("prompt-entwurf.txt", preview.text, true)
                          }
                        >
                          ↓ Text exportieren
                        </button>
                      </div>
                      <div className="token-panel">
                        <div>
                          <span>LOKALE SCHÄTZUNG</span>
                          <strong>
                            ≈ {preview.estimate.tokens.toLocaleString("de-DE")}{" "}
                            <small>Tokens</small>
                          </strong>
                        </div>
                        <div>
                          <span>EINGABEKOSTEN</span>
                          <strong>Unbekannt</strong>
                        </div>
                        <p>
                          {preview.estimate.method}. Modell, Tarif und
                          Ausgabekosten: unbekannt. Provider-Usage: nicht
                          gemessen.
                        </p>
                      </div>
                      {preview.warnings.map((w: string) => (
                        <p key={w} className="warning">
                          {w}
                        </p>
                      ))}
                    </>
                  ) : (
                    <div className="preview-empty">
                      <span>↳</span>
                      <h3>Hier nimmt dein Prompt Form an.</h3>
                      <p>
                        Erfasse eine Originalanforderung. Die Vorschau zeigt
                        anschließend den exakten Text.
                      </p>
                    </div>
                  )}
                </aside>
              </div>
            </>
          )}
          {view === "library" && (
            <>
              <div className="page-heading">
                <div>
                  <span className="eyebrow">BIBLIOTHEK</span>
                  <h1>Gute Arbeit wiederverwenden.</h1>
                  <p>
                    Unveränderliche Versionen. Vollständiger Kontext. Jederzeit
                    nachvollziehbar.
                  </p>
                </div>
              </div>
              <label className="search">
                <span>⌕</span>
                <input
                  aria-label="Prompts durchsuchen"
                  placeholder="Text, Tags oder Versions-ID suchen …"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
              <div className="library-grid">
                {latest(prompts)
                  .filter((v) =>
                    JSON.stringify(v)
                      .toLowerCase()
                      .includes(search.toLowerCase()),
                  )
                  .map((v) => {
                    const p = v.payload as any;
                    return (
                      <article className="panel prompt-card" key={v.id}>
                        <div>
                          <span className="eyebrow">PROMPT</span>
                          <span className="pill">v{v.version}</span>
                        </div>
                        <h2>{p.source.requirement.original.slice(0, 90)}</h2>
                        <p>
                          {p.source.context.stack || "Kein Stack angegeben"}
                        </p>
                        <div className="tags">
                          {p.tags.map((t: string) => (
                            <span key={t}>{t}</span>
                          ))}
                        </div>
                        <small>
                          {new Date(v.createdAt).toLocaleString("de-DE")}
                        </small>
                        <div className="card-actions">
                          <button
                            className="primary small"
                            onClick={() => loadPrompt(v)}
                          >
                            Bearbeiten
                          </button>
                          <button
                            className="text-button"
                            onClick={() => loadPrompt(v, true)}
                          >
                            Duplizieren / verwenden
                          </button>
                          <button
                            className="text-button"
                            onClick={() => {
                              const h = prompts
                                .filter((p) => p.entityId === v.entityId)
                                .sort((a, b) => b.version - a.version);
                              setHistoryEntity(v.entityId);
                              setLeftId(h.at(-1)!.id);
                              setRightId(v.id);
                            }}
                          >
                            Verlauf & Vergleich
                          </button>
                          <button
                            className="text-button"
                            onClick={() =>
                              download(
                                `prompt-v${v.version}.txt`,
                                p.resolved,
                                true,
                              )
                            }
                          >
                            ↓ Text
                          </button>
                        </div>
                        <p className="hash">SHA-256 {p.textHash}</p>
                      </article>
                    );
                  })}
              </div>
              {!prompts.length && (
                <div className="panel empty">
                  Noch keine Prompts. Speichere im Builder deine erste Version.
                </div>
              )}
              {historyEntity && (
                <section className="panel history">
                  <h2>Versionsverlauf & Textvergleich</h2>
                  <div className="two-columns">
                    {[
                      [leftId, setLeftId, "Vorher"],
                      [rightId, setRightId, "Nachher"],
                    ].map(([value, set, label]: any) => (
                      <label className="field" key={label}>
                        <span>{label}</span>
                        <select
                          value={value}
                          onChange={(e) => set(e.target.value)}
                        >
                          {history.map((v) => (
                            <option key={v.id} value={v.id}>
                              v{v.version} ·{" "}
                              {new Date(v.createdAt).toLocaleString("de-DE")}
                            </option>
                          ))}
                        </select>
                      </label>
                    ))}
                  </div>
                  <pre className="diff">
                    {diff.map((d, i) => (
                      <span className={d.type} key={i}>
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
                  <div className="card-actions">
                    {history.map((v) => (
                      <button
                        key={v.id}
                        className="secondary"
                        onClick={() => loadPrompt(v)}
                      >
                        Version {v.version} laden
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
          {view === "experiments" && (
            <>
              <div className="page-heading">
                <div>
                  <span className="eyebrow">KONTROLLIERT VERGLEICHEN</span>
                  <h1>Gleiche Information. Andere Struktur.</h1>
                  <p>
                    Paare vorbereiten, Inventar prüfen und den Versuchsplan
                    festhalten.
                  </p>
                </div>
              </div>
              <div className="metrics-row">
                <div>
                  <span>HAUPTSTUDIE · GEPLANT</span>
                  <strong>
                    20 <small>Aufgaben</small>
                  </strong>
                </div>
                <div>
                  <span>2 BEDINGUNGEN × 3 WIEDERHOLUNGEN</span>
                  <strong>
                    120 <small>Generierungen geplant</small>
                  </strong>
                </div>
                <div>
                  <span>HAUPTSTUDIE · ERHOBEN</span>
                  <strong>
                    0 <small>Ergebnisse</small>
                  </strong>
                </div>
              </div>
              <div className="warning">
                Hauptlauf gesperrt: Modell, Budget, Aufgaben, manuelle
                Paarprüfung, Pilot und Freeze stehen aus. Mock-Daten sind
                ausschließlich synthetisch.
              </div>
              <section className="panel">
                <h2>A/B-Paar aus einem gespeicherten Prompt</h2>
                <label className="field">
                  <span>Prompt-Version</span>
                  <select
                    value={pairPrompt}
                    onChange={(e) => setPairPrompt(e.target.value)}
                  >
                    <option value="">Version auswählen</option>
                    {pairPrompts.map((p) => (
                      <option key={p.id} value={p.id}>
                        v{p.version} ·{" "}
                        {(p.payload as any).source.requirement.original.slice(
                          0,
                          60,
                        )}{" "}
                        · {p.id.slice(0, 6)}
                      </option>
                    ))}
                  </select>
                </label>
                {pairDraft && (
                  <>
                    <Field
                      label="Identische Systemnachricht für A und B"
                      value={pairDraft.system}
                      onChange={(system) =>
                        setPairDraft({ ...pairDraft, system })
                      }
                    />
                    <div className="two-columns">
                      <Field
                        label="A · Freier Text (Entwurf manuell überarbeiten)"
                        value={pairDraft.a}
                        onChange={(a) => setPairDraft({ ...pairDraft, a })}
                        rows={16}
                      />
                      <div>
                        <h3>B · Strukturierter Prompt</h3>
                        <pre className="pair-preview">{pairDraft.b}</pre>
                      </div>
                    </div>
                    <details>
                      <summary>
                        Information Inventory · {pairDraft.inventory.length}{" "}
                        Einträge
                      </summary>
                      {pairDraft.inventory.map((i) => (
                        <div className="inventory" key={i.key}>
                          <strong>{i.label}</strong>
                          <pre>{i.text}</pre>
                        </div>
                      ))}
                    </details>
                    <p className="warning">
                      Menschliche Prüfung: ausstehend. Inventar und Prüfsummen
                      belegen keine semantische Gleichwertigkeit.
                      Baseline-Verfahren vor Freeze bestätigen.
                    </p>
                    <button
                      className="primary"
                      disabled={busy}
                      onClick={() =>
                        act(async () => {
                          await api({
                            action: "pair",
                            promptId: pairPrompt,
                            a: pairDraft.a,
                            system: pairDraft.system,
                          });
                          await refresh();
                          setNotice(
                            "Paar mit Status „Prüfung ausstehend“ gespeichert.",
                          );
                        })
                      }
                    >
                      Paar speichern
                    </button>
                  </>
                )}
              </section>
              {pairs.length > 0 && (
                <section className="panel">
                  <h2>Gespeicherte Paare</h2>
                  {pairs.map((p) => (
                    <div className="row" key={p.id}>
                      <span>{p.id.slice(0, 8)} · Prüfung ausstehend</span>
                      <button
                        className="secondary"
                        onClick={() => download(`pair-${p.id}.json`, p)}
                      >
                        ↓ Paar & Inventar
                      </button>
                    </div>
                  ))}
                </section>
              )}
              <section className="panel">
                <h2>Reproduzierbaren Plan vorbereiten</h2>
                <p className="intro">
                  Die Kandidatenpläne verwenden die mitgelieferten, ungeprüften
                  Aufgaben und deren Paarentwürfe. Eigene Bibliothekspaare
                  werden nicht stillschweigend zu Studienaufgaben.
                </p>
                <div className="card-actions">
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() =>
                      act(async () => {
                        const d = await api({
                          action: "plan",
                          origin: "synthetic",
                        });
                        setPlanPreview(d.result);
                        await refresh();
                        setNotice(
                          "Synthetischer Demo-Plan gespeichert. Ausführung über die CLI.",
                        );
                      })
                    }
                  >
                    Demo-Plan erstellen
                  </button>
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() =>
                      act(async () => {
                        const d = await api({ action: "plan", origin: "main" });
                        setPlanPreview(d.result);
                        await refresh();
                        setNotice(
                          "120 geplante Generierungen gespeichert. Hauptlauf bleibt gesperrt.",
                        );
                      })
                    }
                  >
                    Kandidatenplan · 120 vorbereiten
                  </button>
                </div>
                {planPreview && (
                  <>
                    <p className="hash">Plan-ID: {planPreview.plan.id}</p>
                    <button
                      className="secondary"
                      onClick={() =>
                        download(
                          `plan-${planPreview.plan.id}.json`,
                          planPreview,
                        )
                      }
                    >
                      ↓ Plan & Bereitschaft
                    </button>
                  </>
                )}
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Plan</th>
                        <th>Herkunft</th>
                        <th>Geplant</th>
                        <th>Antworten gespeichert</th>
                      </tr>
                    </thead>
                    <tbody>
                      {plans.map((p) => (
                        <tr key={p.id}>
                          <td className="hash">{p.id}</td>
                          <td>
                            {
                              {
                                synthetic: "Synthetisch",
                                pilot: "Pilot",
                                main: "Hauptstudie",
                              }[p.origin as "synthetic" | "pilot" | "main"]
                            }
                          </td>
                          <td>{p.planned}</td>
                          <td>{p.completed}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="subtle">
                  CLI: npm run experiment -- run --id PLAN-ID · Nur synthetische
                  Mock-Pläne sind ausführbar.
                </p>
              </section>
            </>
          )}
          {view === "settings" && (
            <>
              <div className="page-heading">
                <div>
                  <span className="eyebrow">LOKALE DATEN</span>
                  <h1>Nachvollziehbar aufbewahrt.</h1>
                  <p>
                    Sichere deine Versionen und übertrage sie als validierten
                    Datensatz.
                  </p>
                </div>
              </div>
              <section className="panel">
                <h2>Versionen exportieren & importieren</h2>
                <p className="intro">
                  Der JSON-Export enthält Projekte, Inhalte, Prompts und Paare.
                  Experimentdaten werden separat über die CLI exportiert. Import
                  ist transaktional und überschreibt keine Version.
                </p>
                <div className="card-actions">
                  <button
                    className="primary"
                    onClick={() =>
                      download("promptwerk-versionen.json", {
                        schemaVersion: 1,
                        versions,
                      })
                    }
                  >
                    ↓ JSON exportieren
                  </button>
                  <label className="secondary file-label">
                    JSON importieren
                    <input
                      type="file"
                      accept="application/json,.json"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file)
                          act(async () => {
                            if (file.size > 2000000)
                              throw new Error("Datei zu groß (max. 2 MB).");
                            const d = await api({
                              action: "import",
                              backup: JSON.parse(await file.text()),
                            });
                            await refresh();
                            setNotice(
                              `${d.result.imported} Versionen importiert.`,
                            );
                          });
                        e.target.value = "";
                      }}
                    />
                  </label>
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() =>
                      act(async () => {
                        const d = await api({ action: "backup" });
                        setNotice(
                          `SQLite-Sicherung erstellt. Sicherungs-ID: ${d.result.backupId}`,
                        );
                      })
                    }
                  >
                    SQLite sichern
                  </button>
                </div>
                <p className="subtle">
                  Sicherungen liegen lokal unter artifacts/backups. Sie können
                  private Projekte enthalten.
                </p>
              </section>
              {!embedded && (
                <section className="panel">
                  <h2>Modell & Kosten</h2>
                  <div className="summary-list">
                    <div>
                      <span>Anbieter</span>
                      <strong>Mock · offline</strong>
                    </div>
                    <div>
                      <span>Reales Modell / Tarif</span>
                      <strong>Unbekannt · nicht konfiguriert</strong>
                    </div>
                    <div>
                      <span>Lokale Tokens</span>
                      <strong>Zeichen / 4 · grobe Schätzung</strong>
                    </div>
                    <div>
                      <span>Provider-Usage</span>
                      <strong>Getrennt erfasst · aktuell unbekannt</strong>
                    </div>
                  </div>
                  <p className="intro">
                    Forschungsaufrufe werden in dieser Ansicht nicht automatisch
                    aktiviert. Prüfung der Umgebung: npm run doctor.
                  </p>
                </section>
              )}
            </>
          )}
          <footer className="page-footer">
            <span>promptwerk</span> Ein guter Prompt macht seine Grundlagen
            sichtbar.
          </footer>
        </div>
      </Content>
    </div>
  );
}
