import type { Plan } from "./index";
import type { Event } from "@promptwerk/storage";
import { objectHash } from "@promptwerk/prompt-core";

export function scientificReadiness(plan: Plan, events: Event[] = []) {
  const blockers: string[] = [];
  if (plan.config.origin === "synthetic") {
    if (plan.config.provider !== "mock")
      blockers.push("Synthetische Daten dürfen nur Mock verwenden.");
  } else if (
    plan.protocol !== "controlled-ab-v1" ||
    plan.config.provider !== "openai"
  ) {
    blockers.push(
      "Realer Anbieter und kontrollierter Prüf-/Freigabeplan fehlen.",
    );
  } else {
    if (!/^[a-f0-9]{64}$/.test(plan.environment.sourceHash ?? ""))
      blockers.push(
        "Exakter Software-Snapshot fehlt. Neue Planversion erstellen.",
      );
    const frozen = events.find(
      (e) =>
        e.type === "research-freeze" && e.payload.planHash === objectHash(plan),
    );
    if (!frozen)
      blockers.push("Datensatz-/A/B-Prüfung und Experimentfreigabe fehlen.");
    else {
      const f = frozen.payload;
      for (const item of plan.pairs) {
        const refs = Array.isArray(f.reviews)
          ? f.reviews.find((r: { taskId: string }) => r.taskId === item.taskId)
          : null;
        for (const kind of ["task", "pair"] as const) {
          const review = events.find(
            (e) =>
              e.id === refs?.[`${kind}ReviewId`] &&
              e.type === "research-review",
          );
          if (
            !review ||
            review.payload.kind !== kind ||
            review.payload.planHash !== objectHash(plan) ||
            review.payload.taskId !== item.taskId ||
            review.payload.taskHash !== item.taskHash ||
            review.payload.pairHash !== item.pairHash ||
            review.payload.approved !== true ||
            review.payload.explicitHumanReview !== true
          )
            blockers.push(`Menschliche ${kind}-Prüfung fehlt: ${item.taskId}`);
        }
      }
      if (
        !f.attestations?.modelBudget ||
        !f.attestations?.analysis ||
        !f.attestations?.evaluation ||
        !f.attestations?.freeze
      )
        blockers.push(
          "Konfiguration, Budget, Analyse oder Evaluator nicht freigegeben.",
        );
      if (
        !/^sha256:[a-f0-9]{64}$/.test(f.evaluator?.image ?? "") ||
        !/^[a-f0-9]{64}$/.test(f.evaluator?.harnessHash ?? "")
      )
        blockers.push("Unveränderlicher Evaluator-Nachweis fehlt.");
      if (
        plan.config.origin === "main" &&
        (!f.pilotEvidence?.planHash || !f.attestations?.pilot)
      )
        blockers.push("Abgeschlossener kompatibler Pilotversuch fehlt.");
    }
  }
  return {
    origin: plan.config.origin,
    planned: plan.runs.length,
    ready: blockers.length === 0,
    blockers,
  };
}
