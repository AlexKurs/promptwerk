"use client";
import { useEffect, useState } from "react";
import type { Version } from "@promptwerk/domain";
import type {
  ProductExecution,
  ProductSettings,
} from "@promptwerk/domain/product";
import Studio from "./ui/studio";
import Settings, { type VaultStatus } from "./ui/settings";
import Library from "./ui/library";
import Results from "./ui/results";
import LegacyWorkspace from "./legacy-workspace";
import ExperimentDashboard from "./ui/experiment-dashboard";
type View = "studio" | "library" | "experiments" | "results" | "settings";
type ProductState = {
  settingsHash: string;
  settings: ProductSettings;
  vault: VaultStatus;
  executions: ProductExecution[];
  spending: {
    day: string;
    timezone: string;
    unknown: number;
    currencies: Record<string, number>;
    count: number;
  };
  environment: { node: string; migration: number };
};
const navigation = [
  ["studio", "◧", "Prompt Studio"],
  ["library", "▤", "Bibliothek"],
  ["experiments", "⇄", "Experimente"],
  ["results", "▥", "Ergebnisse"],
  ["settings", "⚙", "Einstellungen"],
] as const;
const headings: Record<View, { title: string; description: string }> = {
  studio: {
    title: "Eine gute Aufgabe. Ein klarer Prompt.",
    description: "Beschreiben, verfeinern und bewusst mit KI ausführen.",
  },
  library: {
    title: "Gute Prompts bleiben verfügbar.",
    description: "Finde Texte, Versionen und gespeicherte Antworten.",
  },
  experiments: {
    title: "Kontrolliert vergleichen.",
    description:
      "A/B-Pläne prüfen, kontrolliert ausführen und reproduzierbar auswerten.",
  },
  results: {
    title: "Antworten nachvollziehbar aufbewahrt.",
    description:
      "Produktanfragen und wissenschaftliche Daten bleiben getrennt.",
  },
  settings: {
    title: "Dein Modell. Deine Einstellungen.",
    description:
      "Anbieter sicher verbinden, Kosten begrenzen und lokale Daten sichern.",
  },
};
export default function Workspace() {
  const [view, setView] = useState<View>("studio"),
    [versions, setVersions] = useState<Version[]>([]),
    [product, setProduct] = useState<ProductState | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState<{
      version: Version;
      duplicate: boolean;
      key: number;
    } | null>(null),
    [researchView, setResearchView] = useState<"experiments" | "builder">(
      "experiments",
    ),
    [researchProject, setResearchProject] = useState("");
  async function refresh() {
    const [workspaceResponse, productResponse] = await Promise.all([
      fetch("/api/workspace", { cache: "no-store" }),
      fetch("/api/product", { cache: "no-store" }),
    ]);
    const [workspaceData, productData] = await Promise.all([
      workspaceResponse.json(),
      productResponse.json(),
    ]);
    if (!workspaceResponse.ok || !productResponse.ok)
      throw Error(
        workspaceData.error ??
          productData.error ??
          "Lokale Daten konnten nicht geladen werden.",
      );
    setVersions(workspaceData.versions);
    setProduct(productData);
    setResearchProject(
      (value) =>
        value ||
        workspaceData.versions.find((v: Version) => v.kind === "project")
          ?.entityId ||
        "",
    );
  }
  function navigate(next: View) {
    setView(next);
    window.history.replaceState(null, "", `#${next}`);
  }
  useEffect(() => {
    const readHash = () => {
      const hash = window.location.hash.slice(1);
      if (navigation.some(([key]) => key === hash)) setView(hash as View);
    };
    readHash();
    window.addEventListener("hashchange", readHash);
    refresh()
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
    return () => window.removeEventListener("hashchange", readHash);
  }, []);
  const projects = versions.filter((v) => v.kind === "project");
  return (
    <div className="shell v2">
      <aside className="sidebar">
        <a
          className="brand"
          href="#studio"
          onClick={() => navigate("studio")}
          aria-label="Promptwerk Start"
        >
          <span className="brand-mark">
            p<span>↗</span>
          </span>
          <span>
            promptwerk<small>STRUKTUR MIT SUBSTANZ</small>
          </span>
        </a>
        <div className="workspace-caption">DEIN ARBEITSBEREICH</div>
        <nav aria-label="Hauptnavigation">
          {navigation.map(([key, icon, label]) => (
            <button
              key={key}
              type="button"
              className={view === key ? "nav-item active" : "nav-item"}
              aria-current={view === key ? "page" : undefined}
              onClick={() => navigate(key)}
            >
              <span aria-hidden="true">{icon}</span>
              {label}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <span className="status-dot" /> Lokal gespeichert
          <p>
            KI-Anfragen nur auf bewussten Klick. Forschung in einem eigenen
            Bereich.
          </p>
          <span className="version">PROMPTWERK · 0.3</span>
        </div>
      </aside>
      <main>
        <header className="topbar">
          <span>{navigation.find(([key]) => key === view)?.[2]}</span>
          <span className="local-badge">
            {product?.settings.provider === "openai"
              ? "OpenAI · Produktmodus"
              : "Mock · offline"}
          </span>
        </header>
        <div className="page-content">
          <div className="page-heading">
            <div>
              <span className="eyebrow">
                {view === "experiments" ? "FORSCHUNGSMODUS" : "PROMPTWERK"}
              </span>
              <h1>{headings[view].title}</h1>
              <p>{headings[view].description}</p>
            </div>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setError("");
                refresh().catch((e) => setError(e.message));
              }}
            >
              Aktualisieren
            </button>
          </div>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          {loading && <p role="status">Lokale Daten werden geladen …</p>}
          {product &&
            (product.spending.currencies[product.settings.currency] ?? 0) >=
              product.settings.dailyWarning && (
              <p role="status" className="warning">
                Tägliche lokale Kostenwarnschwelle erreicht. Nutzung und offene
                Anfragen in Einstellungen prüfen.
              </p>
            )}
          {product && (
            <>
              <div hidden={view !== "studio"}>
                <Studio
                  versions={versions}
                  settings={product.settings}
                  settingsHash={product.settingsHash}
                  executions={product.executions}
                  loaded={loaded}
                  onSaved={(v) =>
                    setVersions((rows) =>
                      rows.some((p) => p.id === v.id) ? rows : [...rows, v],
                    )
                  }
                  onRefresh={refresh}
                  onSettings={() => navigate("settings")}
                />
              </div>
              {view === "library" && (
                <Library
                  versions={versions}
                  executions={product.executions}
                  onLoad={(version, duplicate) => {
                    setLoaded({ version, duplicate, key: Date.now() });
                    navigate("studio");
                  }}
                />
              )}
              {view === "settings" && (
                <Settings
                  settings={product.settings}
                  vault={product.vault}
                  spending={product.spending}
                  environment={product.environment}
                  onRefresh={refresh}
                />
              )}
              {view === "results" && (
                <Results executions={product.executions} versions={versions} />
              )}
              {view === "experiments" && (
                <>
                  <ExperimentDashboard />
                  <details className="panel legacy-research">
                    <summary>
                      Erweiterter Prompteditor und ältere Planvorbereitung
                    </summary>
                    <div className="research-controls">
                      <div className="segmented">
                        <button
                          type="button"
                          aria-pressed={researchView === "experiments"}
                          onClick={() => setResearchView("experiments")}
                        >
                          Versuche vorbereiten
                        </button>
                        <button
                          type="button"
                          aria-pressed={researchView === "builder"}
                          onClick={() => setResearchView("builder")}
                        >
                          Forschungs-Prompteditor
                        </button>
                      </div>
                      <label className="field">
                        <span>Forschungsprojekt</span>
                        <select
                          value={researchProject}
                          onChange={(e) => setResearchProject(e.target.value)}
                        >
                          <option value="">Projekt auswählen</option>
                          {projects.map((v) => (
                            <option key={v.id} value={v.entityId}>
                              {(v.payload as { name: string }).name}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <LegacyWorkspace
                      initialView={researchView}
                      embedded
                      initialProjectId={researchProject}
                    />
                  </details>
                </>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
