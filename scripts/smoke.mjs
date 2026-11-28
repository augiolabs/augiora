// `node scripts/smoke.mjs <base url> [--augio <handle>/<slug>] [--sitekey] [--health] [--ask] [--summary <file>]`: the
// smoke after a deploy (ledger q13, q30, q43). Without --ask it spends nothing: no question, no model, no voice.
// - always: /api/config answers, "/" redirects or serves the page, the player shell loads;
// - --augio: the augio API reads that augio, and its first audio file serves a byte range;
// - --sitekey: /api/config carries a real Turnstile site key (prod);
// - --health: GET /api/health with $HEALTH_TOKEN, the free provider key pings;
// - --ask (needs --augio, and $QA_TOKEN on a trusted preview): asks one real question and waits for its outcome (spends money);
// - --summary: appends a Markdown table of the results to that file (the PR comment).
// Exits 1 on the first failure.
const [base, ...rest] = process.argv.slice(2);
if (!base) {
  console.error("usage: node scripts/smoke.mjs <base url> [--augio <handle>/<slug>] [--sitekey]");
  process.exit(2);
}
const flag = (name) => rest.indexOf(name);
const augio = flag("--augio") >= 0 ? rest[flag("--augio") + 1] : undefined;
const wantSitekey = flag("--sitekey") >= 0;
const wantHealth = flag("--health") >= 0;
const wantAsk = flag("--ask") >= 0;
const summary = flag("--summary") >= 0 ? rest[flag("--summary") + 1] : undefined;
const rows = [];
const url = (path) => new URL(path, base).href;

async function retry(fn, tries = 6) {
  if (fn.once) tries = 1;
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries) throw e;
      await new Promise((r) => setTimeout(r, i * 5000)); // a fresh custom domain may need a moment
    }
  }
}

async function check(name, fn) {
  try {
    const detail = await retry(fn);
    console.log(`ok   ${name}${detail ? `: ${detail}` : ""}`);
    rows.push(`| ✅ | ${name} | ${detail ?? ""} |`);
  } catch (e) {
    console.log(`FAIL ${name}: ${e.message}`);
    rows.push(`| ❌ | ${name} | ${e.message} |`);
    process.exitCode = 1;
    throw e;
  }
}

function expect(cond, msg) {
  if (!cond) throw new Error(msg);
}

try {
  await check("GET /api/config", async () => {
    const res = await fetch(url("/api/config"));
    expect(res.status === 200, `status ${res.status}`);
    const body = await res.json();
    expect(typeof body.turnstileSiteKey === "string", "no turnstileSiteKey field");
    if (wantSitekey) expect(body.turnstileSiteKey.startsWith("0x"), "no real Turnstile site key");
    return body.turnstileSiteKey ? "site key set" : "no site key";
  });
  await check("GET /", async () => {
    const res = await fetch(url("/"), { redirect: "manual" });
    expect(res.status === 200 || res.status === 302, `status ${res.status}`);
    return res.status === 302 ? `302 -> ${res.headers.get("location")}` : "200";
  });
  await check("player shell", async () => {
    const res = await fetch(url(augio ? `/${augio}` : "/smoke/check"));
    expect(res.status === 200, `status ${res.status}`);
    expect(
      (res.headers.get("content-type") ?? "").includes("text/html"),
      `content-type ${res.headers.get("content-type")}`,
    );
  });
  if (augio) {
    let audio;
    await check(`augio API ${augio}`, async () => {
      const res = await fetch(url(`/api/a/${augio}`));
      expect(res.status === 200, `status ${res.status}`);
      const body = await res.json();
      expect(Array.isArray(body.parts) && body.parts.length > 0, "no parts");
      audio = body.parts[0].audioUrl;
      expect(typeof audio === "string", "first part has no audioUrl");
      return `${body.parts.length} parts, version ${body.config?.version}`;
    });
    await check("media byte range", async () => {
      const res = await fetch(url(audio), { headers: { range: "bytes=0-1023" } });
      expect(res.status === 206, `status ${res.status}`);
      const n = (await res.arrayBuffer()).byteLength;
      expect(n === 1024, `${n} bytes`);
      return audio;
    });
  }
  if (wantHealth) {
    await check("GET /api/health (provider keys)", async () => {
      const res = await fetch(url("/api/health"), {
        headers: { authorization: `Bearer ${process.env.HEALTH_TOKEN ?? ""}` },
      });
      const body = await res.json().catch(() => ({}));
      const failing = Object.entries(body.checks ?? {})
        .filter(([, c]) => !c.ok)
        .map(([k, c]) => `${k} ${c.status ?? c.error}`);
      expect(res.status === 200, `status ${res.status}${failing.length ? `: ${failing.join(", ")}` : ""}`);
      return Object.keys(body.checks).join(", ");
    });
  }
  if (wantAsk) {
    expect(augio, "--ask needs --augio");
    const ask = async () => {
      // A trusted preview takes the QA pass ($QA_TOKEN, x-agu-qa) instead of Turnstile; without it, only a preview on
      // Turnstile's always-pass test secret (fake mode) accepts the dummy token. Prod has neither, so --ask is preview-only.
      const turnstile = process.env.QA_TOKEN
        ? { "x-agu-qa": process.env.QA_TOKEN }
        : { "x-turnstile-token": "XXXX.DUMMY.TOKEN.XXXX" };
      const s = await fetch(url(`/api/a/${augio}/session`), { method: "POST", headers: turnstile });
      expect(s.status === 200, `session: status ${s.status}`);
      const { token } = await s.json();
      const headers = {
        ...turnstile,
        "x-agu-session": token,
        "x-agu-part": "1",
        "x-agu-second": "5",
        "content-type": "application/json",
      };
      const q = await fetch(url(`/api/a/${augio}/ask`), {
        method: "POST",
        headers,
        body: JSON.stringify({ text: "In one sentence, what is this about?" }),
      });
      expect(q.status === 202 || q.status === 200, `ask: status ${q.status} ${await q.text().catch(() => "")}`);
      const { id } = await q.json();
      const started = Date.now();
      for (;;) {
        await new Promise((r) => setTimeout(r, 5000));
        const st = await (
          await fetch(url(`/api/a/${augio}/ask/${id}`), { headers: { "x-agu-session": token } })
        ).json();
        if (st.status === "done")
          return `answered as part ${st.part} in ${Math.round((Date.now() - started) / 1000)} s`;
        if (st.status === "refused") return `refused (a valid outcome): ${st.message ?? ""}`;
        expect(st.status !== "failed", "the question failed");
        expect(Date.now() - started < 240_000, `no outcome after 240 s (status ${st.status})`);
      }
    };
    ask.once = true; // never retried: each try would spend a question
    await check("one real question", ask);
  }
} catch {
  process.exitCode = 1;
}
if (summary) {
  const { appendFileSync } = await import("node:fs");
  appendFileSync(summary, ["| | check | result |", "|---|---|---|", ...rows, ""].join("\n"));
}
