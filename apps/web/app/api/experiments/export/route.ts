import { NextResponse } from "next/server";
import { resolve } from "node:path";
import { idSchema, originSchema } from "@promptwerk/domain";
import { root } from "@promptwerk/storage";
import { evidenceZip } from "@promptwerk/research/archive";
import { analyzeExport } from "../../../../../../scripts/evidence";
import { requireLocalRequest } from "../../security";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try {
    requireLocalRequest(request);
    const params = new URL(request.url).searchParams,
      id = idSchema.parse(params.get("id")),
      origin = originSchema.parse(params.get("origin"));
    analyzeExport(id, origin);
    const bytes = evidenceZip(resolve(root, "artifacts/exports", origin, id));
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="Promptwerk-${origin}-${id}.zip"`,
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return NextResponse.json(
      { error: "Export fehlt oder Integritätsprüfung fehlgeschlagen." },
      { status: 400 },
    );
  }
}
