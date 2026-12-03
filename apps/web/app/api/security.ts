export function requireLocalRequest(request: Request, mutation = false) {
  const host = request.headers.get("host") ?? "";
  if (!/^(127\.0\.0\.1|localhost)(:\d{1,5})?$/.test(host))
    throw new Error("Lokaler Zugriff erforderlich.");
  if (mutation && request.headers.get("origin") !== `http://${host}`)
    throw new Error("Ungültiger Ursprung der Anfrage.");
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none")
    throw new Error("Fremder Seitenzugriff abgelehnt.");
}
export async function localJson(request: Request, limit = 2_000_000) {
  requireLocalRequest(request, true);
  if (Number(request.headers.get("content-length") ?? 0) > limit)
    throw new Error("Anfrage zu groß.");
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Leere Anfrage.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    size += chunk.value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new Error("Anfrage zu groß.");
    }
    chunks.push(chunk.value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(body));
}
