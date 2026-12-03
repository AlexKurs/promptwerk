"use client";
import { useMemo, useState } from "react";
import {
  payloadSchemas,
  taskTypeLabels,
  type Version,
} from "@promptwerk/domain";
import type { ProductExecution } from "@promptwerk/domain/product";
import { download, ExecutionDetail } from "./shared";
export default function Library({
  versions,
  executions,
  onLoad,
}: {
  versions: Version[];
  executions: ProductExecution[];
  onLoad: (v: Version, duplicate: boolean) => void;
}) {
  const [search, setSearch] = useState(""),
    [project, setProject] = useState(""),
    [task, setTask] = useState(""),
    [allVersions, setAllVersions] = useState(false),
    [selected, setSelected] = useState<Version | null>(null),
    [left, setLeft] = useState(""),
    [diff, setDiff] = useState<{ type: string; text: string }[]>([]),
    [error, setError] = useState("");
  const prompts = versions.filter((v) => v.kind === "prompt"),
    projects = versions.filter((v) => v.kind === "project");
  const filtered = useMemo(
    () =>
      prompts
        .filter((v) => {
          const p = payloadSchemas.prompt.parse(v.payload);
          return (
            (!project || v.projectId === project) &&
            (!task || (p.studio?.taskType ?? "research") === task) &&
            (!search ||
              `${p.resolved} ${p.tags.join(" ")}`
                .toLocaleLowerCase("de")
                .includes(search.toLocaleLowerCase("de"))) &&
            (allVersions ||
              !prompts.some(
                (other) =>
                  other.entityId === v.entityId && other.version > v.version,
              ))
          );
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [versions, search, project, task, allVersions],
  );
  const payload = selected
    ? payloadSchemas.prompt.parse(selected.payload)
    : null;
  const series = selected
    ? prompts
        .filter((v) => v.entityId === selected.entityId)
        .sort((a, b) => b.version - a.version)
    : [];
  const history = selected
    ? executions.filter((e) =>
        series.some((v) => v.id === e.intent.promptVersionId),
      )
    : [];
  async function compare(id: string) {
    setLeft(id);
    setError("");
    if (!selected || !id) {
      setDiff([]);
      return;
    }
    try {
      const a = payloadSchemas.prompt.parse(
          prompts.find((v) => v.id === id)!.payload,
        ),
        b = payloadSchemas.prompt.parse(selected.payload);
      const res = await fetch("/api/workspace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "diff", a: a.resolved, b: b.resolved }),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error);
      setDiff(data.result);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <>
      <div className="library-filters">
        <label className="field">
          <span>Suchen</span>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Prompttext oder Tags"
          />
        </label>
        <label className="field">
          <span>Projekt</span>
          <select value={project} onChange={(e) => setProject(e.target.value)}>
            <option value="">Alle Projekte</option>
            {projects.map((v) => (
              <option key={v.id} value={v.entityId}>
                {(v.payload as { name: string }).name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Aufgabentyp</span>
          <select value={task} onChange={(e) => setTask(e.target.value)}>
            <option value="">Alle Typen</option>
            {Object.entries(taskTypeLabels).map(([key, value]) => (
              <option value={key} key={key}>
                {value}
              </option>
            ))}
            <option value="research">Bisheriger Prompteditor (v0.1)</option>
          </select>
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={allVersions}
            onChange={(e) => setAllVersions(e.target.checked)}
          />{" "}
          Alle Versionen
        </label>
      </div>
      <div className="library-grid">
        {filtered.map((v) => {
          const p = payloadSchemas.prompt.parse(v.payload),
            history = executions.filter(
              (e) => e.intent.promptVersionId === v.id,
            );
          return (
            <article className="panel prompt-card" key={v.id}>
              <div>
                <span className="eyebrow">
                  {p.studio ? taskTypeLabels[p.studio.taskType] : "Prompt"}
                </span>
                <span className="pill">v{v.version}</span>
              </div>
              <h2>{p.source.requirement.original.slice(0, 95)}</h2>
              <p>
                {projects.find((p) => p.entityId === v.projectId)?.payload
                  ? (
                      projects.find((p) => p.entityId === v.projectId)!
                        .payload as { name: string }
                    ).name
                  : "Projekt"}{" "}
                · {new Date(v.createdAt).toLocaleString("de-DE")}
              </p>
              <div className="tags">
                {p.tags.map((t) => (
                  <span key={t}>{t}</span>
                ))}
              </div>
              <p className="helper">
                {history.length
                  ? `${history.length} Ausführungen · ${[...new Set(history.map((h) => h.intent.requestedModel))].join(", ")}`
                  : "Noch nicht ausgeführt"}
              </p>
              <div className="card-actions">
                <button
                  type="button"
                  className="primary"
                  onClick={() => onLoad(v, false)}
                >
                  Im Studio öffnen
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setSelected(v);
                    setDiff([]);
                    setLeft("");
                  }}
                >
                  Text, Versionen & Antworten
                </button>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => onLoad(v, true)}
                >
                  Duplizieren / wiederverwenden
                </button>
                <button
                  type="button"
                  className="text-button"
                  onClick={() =>
                    download(`prompt-v${v.version}.txt`, p.resolved)
                  }
                >
                  TXT exportieren
                </button>
              </div>
            </article>
          );
        })}
      </div>
      {!filtered.length && (
        <section className="panel empty">
          Noch keine passenden Prompts. Im Prompt Studio erstellen oder Filter
          zurücksetzen.
        </section>
      )}
      {selected && payload && (
        <section className="panel">
          <div className="panel-heading">
            <h2>Prompt-Version {selected.version}</h2>
            <button
              className="text-button"
              onClick={() => setSelected(null)}
              type="button"
            >
              Details schließen
            </button>
          </div>
          <pre className="pair-preview" tabIndex={0}>
            {payload.resolved}
          </pre>
          <div className="card-actions">
            {series.map((v) => (
              <button
                className={selected.id === v.id ? "primary" : "secondary"}
                type="button"
                key={v.id}
                onClick={() => {
                  setSelected(v);
                  setDiff([]);
                  setLeft("");
                }}
              >
                v{v.version}
              </button>
            ))}
            <button
              type="button"
              className="text-button"
              onClick={() =>
                navigator.clipboard
                  .writeText(payload.resolved)
                  .catch(() =>
                    setError("Kopieren nicht möglich. TXT-Export verwenden."),
                  )
              }
            >
              Prompt kopieren
            </button>
          </div>
          <label className="field">
            <span>Versionen vergleichen: vorher → ausgewählte Version</span>
            <select value={left} onChange={(e) => void compare(e.target.value)}>
              <option value="">Vergleichsversion auswählen</option>
              {series.map((v) => (
                <option key={v.id} value={v.id}>
                  v{v.version}
                </option>
              ))}
            </select>
          </label>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          {diff.length > 0 && (
            <pre className="diff">
              {diff.map((line, i) => (
                <span key={i} className={line.type}>
                  {line.type === "added"
                    ? "+"
                    : line.type === "removed"
                      ? "-"
                      : " "}{" "}
                  {line.text}
                  {"\n"}
                </span>
              ))}
            </pre>
          )}
          <h3>Ausführungsverlauf dieser Prompt-Reihe</h3>
          {history.length ? (
            history.map((e) => (
              <details key={e.intent.id}>
                <summary>
                  v
                  {
                    versions.find((v) => v.id === e.intent.promptVersionId)
                      ?.version
                  }{" "}
                  · {new Date(e.intent.createdAt).toLocaleString("de-DE")} ·{" "}
                  {e.intent.requestedModel}
                </summary>
                <ExecutionDetail execution={e} />
              </details>
            ))
          ) : (
            <p>Noch keine gespeicherten Antworten.</p>
          )}
          <details>
            <summary>Version-Metadaten</summary>
            <p className="hash">
              SHA-256 {payload.textHash}
              <br />
              Renderer {payload.renderer} ·{" "}
              {payload.studio?.manuallyEdited
                ? "Manuell bearbeitet"
                : "Deterministisch erstellt"}
            </p>
          </details>
        </section>
      )}
    </>
  );
}
