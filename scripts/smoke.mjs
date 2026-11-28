// `node scripts/smoke.mjs <base url> [--augio <handle>/<slug>] [--sitekey]`: the free smoke after a deploy (ledger q13, q30).
// It spends nothing: no question, no model, no voice. Checks the Worker answers, "/" redirects or serves the page, the
// player shell loads, and, with --augio, that the augio API reads that augio and its first audio file serves a byte range.
// --sitekey also requires a real Turnstile site key in /api/config (prod). Exits 1 on the first failure.
const [base, ...rest] = process.argv.slice(2);
if (!base) {
  console.error("usage: node scripts/smoke.mjs <base url> [--augio <handle>/<slug>] [--sitekey]");
  process.exit(2);
}
const flag = (name) => rest.indexOf(name);
const augio = flag("--augio") >= 0 ? rest[flag("--augio") + 1] : undefined;
const wantSitekey = flag("--sitekey") >= 0;
const url = (path) => new URL(path, base).href;

async function retry(fn, tries = 6) {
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
  } catch (e) {
    console.log(`FAIL ${name}: ${e.message}`);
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
    expect((res.headers.get("content-type") ?? "").includes("text/html"), `content-type ${res.headers.get("content-type")}`);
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
} catch {
  process.exit(1);
}
