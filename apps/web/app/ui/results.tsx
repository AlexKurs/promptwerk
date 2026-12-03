"use client";
import { useState } from "react";
import type { ProductExecution } from "@promptwerk/domain/product";
import { type Version } from "@promptwerk/domain";
import { ExecutionDetail, money, statuses } from "./shared";
import ExperimentDashboard from "./experiment-dashboard";
export default function Results({
  executions,
  versions,
}: {
  executions: ProductExecution[];
  versions: Version[];
}) {
  const [tab, setTab] = useState<"product" | "research">("product"),
    [selected, setSelected] = useState<string | null>(null);
  const current = executions.find((e) => e.intent.id === selected);
  return (
    <>
      <div className="segmented" role="tablist" aria-label="Ergebnisbereich">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "product"}
          onClick={() => setTab("product")}
        >
          KI-Ausführungen
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "research"}
          onClick={() => setTab("research")}
        >
          Experimentergebnisse
        </button>
      </div>
      {tab === "product" ? (
        <>
          <p>
            Gespeicherte Einzelanfragen aus dem Prompt Studio. Diese Einträge
            sind keine wissenschaftlichen Beobachtungen.
          </p>
          {executions.length ? (
            <div className="panel table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Datum / Projekt</th>
                    <th>Prompt / Modell</th>
                    <th>Status</th>
                    <th>Provider-Tokens</th>
                    <th>Kostenschätzung</th>
                    <th>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {executions.map((e) => {
                    const project = versions.find(
                        (v) =>
                          v.kind === "project" &&
                          v.entityId === e.intent.projectId,
                      ),
                      prompt = versions.find(
                        (v) => v.id === e.intent.promptVersionId,
                      );
                    return (
                      <tr key={e.intent.id}>
                        <td>
                          {new Date(e.intent.createdAt).toLocaleString("de-DE")}
                          <br />
                          {project
                            ? (project.payload as { name: string }).name
                            : "Projekt"}
                        </td>
                        <td>
                          v{prompt?.version} · {e.intent.requestedModel}
                          <br />
                          {e.intent.provider === "mock"
                            ? "Synthetisch · Mock"
                            : "OpenAI · Produktmodus"}
                        </td>
                        <td>
                          {e.outcome ? statuses[e.outcome.status] : "Laufend"}
                        </td>
                        <td>
                          {e.outcome?.usage
                            ? `${e.outcome.usage.input} ein / ${e.outcome.usage.output} aus`
                            : "Nicht gemessen"}
                        </td>
                        <td>
                          {money(
                            e.outcome?.estimatedCost,
                            e.intent.settings.currency,
                          )}
                          <br />
                          {e.outcome?.latencyMs == null
                            ? "Dauer unbekannt"
                            : `${(e.outcome.latencyMs / 1000).toFixed(2)} s`}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="secondary"
                            onClick={() => setSelected(e.intent.id)}
                          >
                            Öffnen
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <section className="panel empty">
              Noch keine KI-Ausführungen. Starte im Prompt Studio eine Mock-
              oder bewusst bestätigte OpenAI-Anfrage.
            </section>
          )}
          {current && (
            <section className="panel">
              <ExecutionDetail execution={current} />
            </section>
          )}
        </>
      ) : (
        <ExperimentDashboard analysisOnly />
      )}
    </>
  );
}
