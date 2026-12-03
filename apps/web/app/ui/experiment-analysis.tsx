"use client";
import type { researchDetail } from "@promptwerk/research";
import { money } from "./shared";
type Detail = ReturnType<typeof researchDetail>;
const pct = (x: number | null) =>
  x === null
    ? "NA"
    : new Intl.NumberFormat("de-DE", {
        style: "percent",
        maximumFractionDigits: 1,
      }).format(x);
const mean = (xs: (number | null)[]) => {
  const valid = xs.filter((x): x is number => x !== null);
  return {
    n: valid.length,
    value: valid.length
      ? valid.reduce((s, x) => s + x, 0) / valid.length
      : null,
  };
};
function Bar({
  label,
  value,
  note,
}: {
  label: string;
  value: number | null;
  note: string;
}) {
  return (
    <div className="research-bar">
      <div>
        <strong>{label}</strong>
        <span>{pct(value)}</span>
      </div>
      <div
        className="research-bar-track"
        role="img"
        aria-label={`${label}: ${pct(value)}. ${note}`}
      >
        {value !== null && (
          <span
            style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }}
          />
        )}
      </div>
      <small>{note}</small>
    </div>
  );
}
export function ExperimentAnalysis({ detail }: { detail: Detail }) {
  const { analysis, summary } = detail;
  const measurable = analysis.summaries.some((r) => r.evaluated > 0);
  return (
    <section className="panel experiment-analysis">
      <span className="eyebrow">
        {summary.origin === "synthetic"
          ? "SYNTHETISCH · TECHNISCHE DEMO"
          : "GETRENNTE EXPERIMENTDATEN"}
      </span>
      <h3>Aufgabenweise Auswertung</h3>
      <p>
        Analyseeinheit: Aufgabe. Drei Wiederholungen sind keine drei
        unabhängigen Aufgaben. Nur beschreibende Kennzahlen; keine
        inferentiellen Tests. NA bezeichnet fehlende/ungeeignete Messungen,
        niemals automatisch null Prozent.
      </p>
      {!measurable && (
        <div className="empty-state">
          <h4>Noch keine auswertbaren Bewertungen</h4>
          <p>
            {summary.completed
              ? `${summary.completed} Antworten gespeichert. Zuerst die separate Docker-Bewertung durchführen.`
              : "Noch keine Antworten für diesen Plan. Es werden keine Ergebnisdiagramme erfunden."}
          </p>
        </div>
      )}
      {measurable && (
        <>
          <div className="research-pair-grid">
            {(["code", "test"] as const).map((group) => {
              const rows = analysis.summaries.filter((r) => r.group === group);
              return (
                <div key={group}>
                  <h4>
                    {group === "code"
                      ? "Code-Erfolg"
                      : "Ausführbare / gültige Testsuiten"}
                  </h4>
                  {(["A", "B"] as const).map((condition) => {
                    const c = rows.filter((r) => r.condition === condition),
                      den = c.reduce((s, r) => s + r.planned, 0),
                      success = c.reduce((s, r) => s + r.successes, 0),
                      evaluated = c.reduce((s, r) => s + r.evaluated, 0),
                      received = c.reduce((s, r) => s + r.received, 0);
                    return (
                      <Bar
                        key={condition}
                        label={`Bedingung ${condition}`}
                        value={evaluated && den ? success / den : null}
                        note={`${success} bestätigte Erfolge / ${den} geplant; ${received} erhalten, ${evaluated} bewertet; ${c.length} Aufgaben. Fehlende Werte separat beachten.`}
                      />
                    );
                  })}
                </div>
              );
            })}
          </div>
          <div className="research-pair-grid">
            {(["lineCoverage", "mutationScore"] as const).map((metric) => (
              <div key={metric}>
                <h4>
                  {metric === "lineCoverage"
                    ? "Line Coverage"
                    : "Mutation Score"}
                </h4>
                {(["A", "B"] as const).map((condition) => {
                  const rows = analysis.summaries.filter(
                      (r) => r.group === "test" && r.condition === condition,
                    ),
                    m = mean(rows.map((r) => r[metric].mean));
                  return (
                    <Bar
                      key={condition}
                      label={`Bedingung ${condition}`}
                      value={m.value}
                      note={`${m.n}/${rows.length} Aufgaben mit messbaren gültigen Suiten; Mittel der Aufgabenmittel. Nenner siehe Tabelle.`}
                    />
                  );
                })}
              </div>
            ))}
          </div>
          <h4>B−A pro Aufgabe</h4>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Aufgabe</th>
                  <th>Erfolgsrate B−A</th>
                  <th>Coverage B−A</th>
                  <th>MS B−A</th>
                  <th>Gültige Suiten A/B</th>
                </tr>
              </thead>
              <tbody>
                {analysis.differences.map((d) => (
                  <tr key={d.taskId}>
                    <td>{d.taskId}</td>
                    <td>{pct(d.rateDifference)}</td>
                    <td>{pct(d.coverageDifference)}</td>
                    <td>{pct(d.mutationDifference)}</td>
                    <td>
                      {d.aValid === null ? "NA" : d.aValid} /{" "}
                      {d.bValid === null ? "NA" : d.bValid}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <h4>Vollständigkeit und Nenner</h4>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Aufgabe / Bedingung</th>
              <th>Geplant / erhalten / bewertet</th>
              <th>Fehlende Generierung / Bewertung</th>
              <th>Erfolg geplant / erhalten</th>
              <th>Gültige Suiten / MS-Nenner</th>
              <th>Coverage / MS</th>
            </tr>
          </thead>
          <tbody>
            {analysis.summaries.map((r) => (
              <tr key={`${r.taskId}-${r.condition}`}>
                <td>
                  {r.taskId} · {r.condition}
                </td>
                <td>
                  {r.planned} / {r.received} / {r.evaluated}
                </td>
                <td>
                  {r.missingGeneration} / {r.missingEvaluation}
                </td>
                <td>
                  {pct(r.rateOverPlanned)} / {pct(r.rateOverReceived)}
                </td>
                <td>
                  {r.validSuites === null ? "NA" : r.validSuites} /{" "}
                  {r.mutationDenominators
                    .map((n) => (n === null ? "NA" : n))
                    .join(", ")}
                </td>
                <td>
                  {pct(r.lineCoverage.mean)} (n={r.lineCoverage.n}) /{" "}
                  {pct(r.mutationScore.mean)} (n={r.mutationScore.n})
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h4>Usage, Latenz und geschätzte Kosten</h4>
      <p>
        {summary.completed} erhaltene Antworten; Provider-Usage bei{" "}
        {summary.usage.available}, fehlend bei {summary.usage.missing}.
        Ungeklärte Ausgänge: {summary.uncertain}; laufende Intents:{" "}
        {summary.pending}.
      </p>
      <dl className="experiment-metrics">
        <div>
          <dt>Inputtokens gesamt (bekannt)</dt>
          <dd>{summary.usage.input ?? "NA"}</dd>
        </div>
        <div>
          <dt>Outputtokens gesamt (bekannt)</dt>
          <dd>{summary.usage.output ?? "NA"}</dd>
        </div>
        <div>
          <dt>Latenzmittel (n={analysis.usage.latency.n})</dt>
          <dd>
            {analysis.usage.latency.mean === null
              ? "NA"
              : `${Math.round(analysis.usage.latency.mean)} ms`}
          </dd>
        </div>
        <div>
          <dt>Kostenschätzung (alle Antworten)</dt>
          <dd>
            {summary.estimatedExpenditure === null
              ? "NA"
              : money(summary.estimatedExpenditure, summary.currency)}
          </dd>
        </div>
      </dl>
      <details>
        <summary>Messbare Anzahlen, Ausschlüsse und fehlende Gründe</summary>
        <pre>
          {JSON.stringify(
            {
              groups: analysis.groups,
              usage: analysis.usage,
              missing: analysis.summaries.map((r) => ({
                taskId: r.taskId,
                condition: r.condition,
                reasons: r.missingReasons,
              })),
            },
            null,
            2,
          )}
        </pre>
      </details>
    </section>
  );
}
