import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Store, uid, root } from "@promptwerk/storage";
import {
  contextSchema,
  requirementSchema,
  instructionSchema,
  sourceSchema,
  idSchema,
  payloadSchemas,
  refsSchema,
} from "@promptwerk/domain";
import {
  renderStructured,
  estimate,
  inventory,
  canonical,
  makePair,
  lineDiff,
  sha256,
} from "@promptwerk/prompt-core";
import {
  createPlan,
  defaultConfig,
  savePlan,
  readiness,
} from "@promptwerk/experiment";
import { demoTasks } from "../../../../../benchmarks/catalogue";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { requireLocalRequest, localJson } from "../security";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const mutationSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("project"),
      name: z.string().trim().min(1).max(160),
      description: z.string().max(50000),
    })
    .strict(),
  z
    .object({
      action: z.literal("instruction"),
      projectId: idSchema,
      entityId: idSchema.optional(),
      instruction: instructionSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal("content"),
      projectId: idSchema,
      context: contextSchema,
      contextId: idSchema.optional(),
      requirement: requirementSchema.optional(),
      requirementId: idSchema.optional(),
    })
    .strict(),
  z.object({ action: z.literal("preview"), source: sourceSchema }).strict(),
  z
    .object({
      action: z.literal("prompt"),
      projectId: idSchema,
      context: contextSchema,
      requirement: requirementSchema,
      instructionIds: z.array(idSchema).max(50),
      contextId: idSchema.optional(),
      requirementId: idSchema.optional(),
      entityId: idSchema.optional(),
      tags: z.array(z.string().max(80)).max(20),
    })
    .strict(),
  z
    .object({
      action: z.literal("pair"),
      promptId: idSchema,
      a: z.string().max(50000).optional(),
      system: z.string().max(50000),
    })
    .strict(),
  z.object({ action: z.literal("pair-preview"), promptId: idSchema }).strict(),
  z
    .object({
      action: z.literal("diff"),
      a: z.string().max(50000),
      b: z.string().max(50000),
    })
    .strict(),
  z
    .object({
      action: z.literal("plan"),
      origin: z.enum(["synthetic", "main"]),
    })
    .strict(),
  z.object({ action: z.literal("import"), backup: z.unknown() }).strict(),
  z.object({ action: z.literal("backup") }).strict(),
]);
function safeRequest(req: NextRequest, mutation = false) {
  requireLocalRequest(req, mutation);
}
export async function GET(req: NextRequest) {
  let store: Store | undefined;
  try {
    safeRequest(req);
    store = new Store();
    const events = store.events(),
      plans = events
        .filter((e) => e.type === "plan")
        .map((e) => ({
          id: e.stream,
          origin: e.payload.plan.config.origin,
          planned: e.payload.plan.runs.length,
          completed: events.filter(
            (x) => x.stream === e.stream && x.type === "attempt-end",
          ).length,
        }));
    return NextResponse.json({ versions: store.list(), plans });
  } catch {
    return NextResponse.json(
      {
        error:
          "Lokale Daten konnten nicht geladen werden. Bitte npm run doctor ausführen.",
      },
      { status: 400 },
    );
  } finally {
    store?.close();
  }
}
export async function POST(req: NextRequest) {
  let store: Store | undefined;
  try {
    safeRequest(req, true);
    if (Number(req.headers.get("content-length") ?? 0) > 2000000)
      return NextResponse.json(
        { error: "Datei zu groß (max. 2 MB)." },
        { status: 413 },
      );
    const data = mutationSchema.parse(await localJson(req));
    if (data.action === "diff")
      return NextResponse.json({ result: lineDiff(data.a, data.b) });
    if (data.action === "preview") {
      const text = renderStructured(data.source),
        warnings = [];
      if (!data.source.requirement.acceptance.trim())
        warnings.push("Akzeptanzkriterien sind noch offen.");
      if (data.source.requirement.questions.trim())
        warnings.push("Offene Fragen vor der Verwendung prüfen.");
      const words = data.source.instructions.map((i) => i.text).join(" ");
      if (
        /nur code|ausschließlich.*code/i.test(words) &&
        /erkläre|ausführliche erklärung/i.test(words)
      )
        warnings.push(
          "Möglicher Konflikt: Code-only und Erklärung. Instruktionen manuell prüfen.",
        );
      return NextResponse.json({
        text,
        estimate: estimate(text),
        inventory: inventory(data.source),
        warnings,
      });
    }
    store = new Store();
    let result: unknown;
    switch (data.action) {
      case "project": {
        const id = uid();
        result = store.append(
          "project",
          id,
          { name: data.name, description: data.description },
          id,
        );
        break;
      }
      case "instruction":
        result = store.append(
          "instruction",
          data.projectId,
          data.instruction,
          data.entityId,
        );
        break;
      case "content":
        result = store.transaction(() => {
          const old = data.contextId ? store!.get(data.contextId) : undefined;
          if (
            old &&
            (old.projectId !== data.projectId || old.kind !== "context")
          )
            throw new Error("Ungültiger Kontext.");
          const context =
            old && canonical(old.payload) === canonical(data.context)
              ? old
              : store!.append(
                  "context",
                  data.projectId,
                  data.context,
                  old?.entityId,
                );
          let requirement;
          if (data.requirement) {
            const prev = data.requirementId
                ? store!.get(data.requirementId)
                : undefined,
              payload = { ...data.requirement, contextVersionId: context.id };
            if (
              prev &&
              (prev.projectId !== data.projectId || prev.kind !== "requirement")
            )
              throw new Error("Ungültige Anforderung.");
            requirement =
              prev && canonical(prev.payload) === canonical(payload)
                ? prev
                : store!.append(
                    "requirement",
                    data.projectId,
                    payload,
                    prev?.entityId,
                  );
          }
          return { context, requirement };
        });
        break;
      case "prompt":
        result = store.transaction(() => {
          const saveContent = (
            kind: "context" | "requirement",
            payload: unknown,
            id?: string,
          ) => {
            const old = id ? store!.get(id) : undefined;
            if (old && (old.projectId !== data.projectId || old.kind !== kind))
              throw new Error("Ungültige Versionsreferenz.");
            if (old && canonical(old.payload) === canonical(payload))
              return old;
            return store!.append(kind, data.projectId, payload, old?.entityId);
          };
          const context = saveContent("context", data.context, data.contextId),
            requirement = saveContent(
              "requirement",
              { ...data.requirement, contextVersionId: context.id },
              data.requirementId,
            );
          return store!.savePrompt(
            data.projectId,
            {
              context: context.id,
              requirement: requirement.id,
              instructions: data.instructionIds,
            },
            data.tags,
            data.entityId,
          );
        });
        break;
      case "pair":
        result = store.savePair(data.promptId, data.a, data.system);
        break;
      case "pair-preview": {
        const v = store.get(data.promptId);
        if (v.kind !== "prompt") throw new Error("Prompt erforderlich");
        const p = payloadSchemas.prompt.parse(v.payload);
        if (p.renderer !== "sections-v1")
          throw new Error(
            "Produktprompts brauchen eine eigene wissenschaftliche Paarvorbereitung.",
          );
        result = makePair(p.source, p.refs);
        break;
      }
      case "plan": {
        if (data.origin !== "synthetic")
          throw new Error("Diese Ausgabe enthält nur einen synthetischen Beispieldatensatz.");
        const p = createPlan(
          demoTasks,
          defaultConfig(data.origin),
          {
            node: process.version,
            platform: process.platform,
            commit: "web-preparation-not-frozen",
            lockfileHash: sha256(
              readFileSync(resolve(root, "package-lock.json")),
            ),
          },
        );
        savePlan(store, p);
        result = { plan: p, readiness: readiness(p) };
        break;
      }
      case "import":
        result = { imported: store.import(data.backup) };
        break;
      case "backup":
        result = { backupId: await store.backup() };
        break;
    }
    return NextResponse.json({ result });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof z.ZodError
            ? "Bitte Pflichtfelder und Datenformat prüfen."
            : error instanceof SyntaxError
              ? "Ungültige JSON-Datei."
              : "Speichern fehlgeschlagen. Bitte Eingaben, Referenzen und Datenbank prüfen.",
      },
      { status: 400 },
    );
  } finally {
    store?.close();
  }
}
