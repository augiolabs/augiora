export type AskInput = { kind: "text"; text: string } | { kind: "audio"; blob: Blob };
export type AskContext = { part: number; second: number; token: string; base?: string; session?: string };
export type AskResult = "sent" | "limited" | "error";
export type AskOutcome = { result: AskResult; id?: string };
export type AskStatus = { status: "pending" | "done" | "refused" | "failed"; message?: string };

/** POST /api/ask (or <base>/ask for one augio) with the question as JSON `{text}` or as raw audio bytes. Context travels in headers; a missing or invalid session answers 401, which lands here as an error like any other failure. */
export async function sendAsk(fetchFn: typeof fetch, input: AskInput, ctx: AskContext): Promise<AskOutcome> {
  const headers: Record<string, string> = {
    "Content-Type": input.kind === "text" ? "application/json" : input.blob.type || "application/octet-stream",
    "X-Agu-Part": String(ctx.part),
    "X-Agu-Second": ctx.second.toFixed(1),
    "X-Turnstile-Token": ctx.token,
  };
  if (ctx.session) headers["X-Agu-Session"] = ctx.session;
  try {
    const res = await fetchFn(ctx.base ? `${ctx.base}/ask` : "/api/ask", {
      method: "POST",
      headers,
      body: input.kind === "text" ? JSON.stringify({ text: input.text }) : input.blob,
    });
    if (res.status === 429) return { result: "limited" };
    if (!res.ok) return { result: "error" };
    const body = (await res.json().catch(() => ({}))) as { id?: unknown };
    return typeof body.id === "string" ? { result: "sent", id: body.id } : { result: "sent" };
  } catch {
    return { result: "error" };
  }
}

/** GET /api/ask/:id (or <base>/ask/:id for one augio, its session in a header); null while the status cannot be read. */
export async function askStatus(
  fetchFn: typeof fetch,
  id: string,
  o?: { base?: string; session?: string },
): Promise<AskStatus | null> {
  const url = o?.base ? `${o.base}/ask/${encodeURIComponent(id)}` : `/api/ask/${encodeURIComponent(id)}`;
  try {
    const res = await fetchFn(url, o?.session ? { headers: { "X-Agu-Session": o.session } } : undefined);
    if (!res.ok) return null;
    const body = (await res.json()) as { status?: unknown; message?: unknown };
    if (body.status !== "pending" && body.status !== "done" && body.status !== "refused" && body.status !== "failed")
      return null;
    return typeof body.message === "string" ? { status: body.status, message: body.message } : { status: body.status };
  } catch {
    return null;
  }
}
