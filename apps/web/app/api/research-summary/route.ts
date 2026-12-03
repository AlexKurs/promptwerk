import { NextResponse } from "next/server";
import { Store } from "@promptwerk/storage";
import { loadPlan, readiness } from "@promptwerk/experiment";
import { analyze } from "@promptwerk/analysis";
import { requireLocalRequest } from "../security";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  let store: Store | undefined;
  try {
    requireLocalRequest(request);
    store = new Store();
    const events = store.events();
    const plans = events
      .filter((e) => e.type === "plan")
      .map((e) => {
        const plan = loadPlan(store!, e.stream),
          rows = store!.events(e.stream);
        return {
          id: e.stream,
          origin: plan.config.origin,
          readiness: readiness(plan, rows),
          completed: rows.filter((r) => r.type === "attempt-end").length,
          evaluations: rows.filter((r) => r.type === "evaluation").length,
          analysis: analyze(plan, rows),
        };
      });
    return NextResponse.json({ plans, mainExecutionEnabled: false });
  } catch {
    return NextResponse.json(
      { error: "Forschungsauswertungen konnten nicht geladen werden." },
      { status: 400 },
    );
  } finally {
    store?.close();
  }
}
