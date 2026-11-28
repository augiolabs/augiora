/**
 * Serves an R2 object, with byte ranges (iOS Safari will not play audio or video without them). `headers` are merged over
 * the defaults; the content type comes from the caller's `content-type` or else the object's stored one.
 */
export async function serveObject(
  req: Request,
  bucket: R2Bucket,
  key: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  const head = await bucket.head(key);
  if (!head) return Response.json({ error: "not_found" }, { status: 404, headers: { "cache-control": "no-store" } });
  const total = head.size;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
  let start = 0;
  let end = total - 1;
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(Number(range[2]), total - 1);
    } else {
      start = Math.max(total - Number(range[2]), 0);
    }
    if (start > end || start >= total)
      return new Response(null, { status: 416, headers: { "content-range": `bytes */${total}` } });
  }
  const partial = start !== 0 || end !== total - 1;
  const obj = await bucket.get(key, partial ? { range: { offset: start, length: end - start + 1 } } : undefined);
  if (!obj) return Response.json({ error: "not_found" }, { status: 404, headers: { "cache-control": "no-store" } });
  const out: Record<string, string> = {
    "content-type": obj.httpMetadata?.contentType ?? "application/octet-stream",
    "accept-ranges": "bytes",
    "content-length": String(end - start + 1),
    "cache-control": "public, max-age=31536000, immutable",
    ...headers,
  };
  if (partial) out["content-range"] = `bytes ${start}-${end}/${total}`;
  return new Response(obj.body, { status: partial ? 206 : 200, headers: out });
}
