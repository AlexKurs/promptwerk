import { NextResponse } from "next/server";
import { z } from "zod";
import { Store } from "@promptwerk/storage";
import { idSchema } from "@promptwerk/domain";
import { loadPlan } from "@promptwerk/experiment";
import { ProductRepository } from "@promptwerk/product";
import {
  createResearchPlan,
  recordReview,
  freezeResearchPlan,
  resolveUncertain,
  researchSummary,
  researchDetail,
  planInputSchema,
  reviewInputSchema,
  freezeInputSchema,
} from "@promptwerk/research";
import { startResearchJob } from "@promptwerk/research/controller";
import {
  reconcileJobs,
  jobs,
  publicJob,
  pauseJob,
} from "@promptwerk/research/jobs";
import { evaluatorRecord } from "@promptwerk/research/evaluation";
import { sourceFingerprint } from "@promptwerk/research/source";
import { dockerAvailable } from "@promptwerk/evaluator";
import { ResearchError } from "@promptwerk/research/errors";
import { demoTasks } from "../../../../../benchmarks/catalogue";
import { environment, exportExperiment } from "../../../../../scripts/evidence";
import { requireLocalRequest, localJson } from "../security";
import { productRuntime } from "../product/runtime";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const actions = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("create"),
      input: planInputSchema,
      settingsHash: hash,
    })
    .strict(),
  z
    .object({
      action: z.literal("review"),
      id: idSchema,
      input: reviewInputSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal("freeze"),
      id: idSchema,
      input: freezeInputSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal("start"),
      id: idSchema,
      stage: z.enum(["generation", "evaluation"]),
      expectedPlanHash: hash,
      approveRun: z.boolean(),
      approveCosts: z.boolean(),
      retryDefinite: z.boolean(),
      retryInfrastructure: z.boolean(),
      limit: z.number().int().min(1).max(1000).optional(),
    })
    .strict(),
  z.object({ action: z.literal("pause"), id: idSchema }).strict(),
  z
    .object({
      action: z.literal("resolve"),
      id: idSchema,
      attemptId: idSchema,
      reason: z.string().trim().min(5).max(2000),
      keepMissing: z.literal(true),
    })
    .strict(),
  z.object({ action: z.literal("export"), id: idSchema }).strict(),
  z.object({ action: z.literal("check-docker") }).strict(),
]);
function failure(e: unknown) {
  return NextResponse.json(
    {
      error:
        e instanceof ResearchError
          ? e.message
          : e instanceof z.ZodError
            ? "Pflichtfelder und ausdrückliche Bestätigungen prüfen."
            : "Aktion nicht möglich. Freigaben, Einstellungen, Worker und Evaluator prüfen.",
      code: e instanceof ResearchError ? e.code : "research_request_failed",
    },
    { status: 400 },
  );
}
export async function GET(request: Request) {
  let store: Store | undefined;
  try {
    requireLocalRequest(request);
    store = new Store();
    reconcileJobs(store);
    const id = new URL(request.url).searchParams.get("id");
    if (id) {
      idSchema.parse(id);
      return NextResponse.json({
        ...researchDetail(store, id),
        jobs: jobs(store, id).map(publicJob),
      });
    }
    const repo = new ProductRepository(store),
      settings = repo.settings();
    let evaluator: { image: string; harnessHash: string } | null = null;
    try {
      evaluator = evaluatorRecord();
    } catch {}
    return NextResponse.json({
      plans: store
        .events()
        .filter((e) => e.type === "plan")
        .map((e) => researchSummary(store!, loadPlan(store!, e.stream))),
      jobs: jobs(store).map(publicJob),
      settings,
      settingsHash: (await import("@promptwerk/prompt-core")).objectHash(
        settings,
      ),
      vault: productRuntime.vault.status(),
      evaluator,
      protocol: {
        id: "controlled-ab-v1",
        mainTasks: 20,
        mainGenerations: 120,
        repetitions: 3,
      },
    });
  } catch (e) {
    return failure(e);
  } finally {
    store?.close();
  }
}
export async function POST(request: Request) {
  let store: Store | undefined;
  try {
    const data = actions.parse(await localJson(request));
    store = new Store();
    reconcileJobs(store);
    switch (data.action) {
      case "create": {
        if (data.input.origin !== "synthetic")
          throw new ResearchError("Diese Ausgabe enthält nur einen synthetischen Beispieldatensatz.");
        const settings = new ProductRepository(store).settings();
        const { objectHash } = await import("@promptwerk/prompt-core");
        if (data.settingsHash !== objectHash(settings))
          throw new ResearchError(
            "Anbieterkonfiguration geändert. Einstellungen/Plan neu laden.",
          );
        const plan = createResearchPlan(
          store,
          data.input,
          settings,
            demoTasks,
          environment(),
        );
        return NextResponse.json({ id: plan.id });
      }
      case "review":
        return NextResponse.json({
          review: recordReview(store, data.id, data.input),
        });
      case "freeze":
        if (
          loadPlan(store, data.id).environment.sourceHash !==
          sourceFingerprint()
        )
          throw new ResearchError(
            "Softwarestand geändert. Neue Planversion erstellen.",
          );
        return NextResponse.json({
          freeze: freezeResearchPlan(
            store,
            data.id,
            data.input,
            evaluatorRecord(),
          ),
        });
      case "start":
        return NextResponse.json({
          job: startResearchJob(
            store,
            productRuntime.vault,
            data.id,
            data.stage,
            data,
          ),
        });
      case "pause":
        return NextResponse.json({ job: pauseJob(store, data.id) });
      case "resolve":
        return NextResponse.json({
          decision: resolveUncertain(
            store,
            data.id,
            data.attemptId,
            data.reason,
          ),
        });
      case "export": {
        const path = exportExperiment(store, data.id),
          parts = path.split("/");
        return NextResponse.json({
          url: `/api/experiments/export?origin=${parts.at(-2)}&id=${parts.at(-1)}`,
        });
      }
      case "check-docker":
        return NextResponse.json({ docker: dockerAvailable() });
    }
  } catch (e) {
    return failure(e);
  } finally {
    store?.close();
  }
}
