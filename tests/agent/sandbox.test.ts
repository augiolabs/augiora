import { describe, expect, it } from "vitest";
import { runScript } from "../../src/agent/sandbox";

describe("runScript", () => {
  it("returns a layout as JSON", async () => {
    const r = await runScript(
      `const n=['a','b','c']; JSON.stringify(n.map((id,i)=>({id,x:100+i*140,y:200,w:120,h:60})))`,
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(JSON.parse(r.value as string)[2]).toEqual({ id: "c", x: 380, y: 200, w: 120, h: 60 });
  });

  it("interrupts an infinite loop", async () => {
    const r = await runScript("while(true){}");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/interrupted/);
  }, 30000);

  it("fails on a large allocation", async () => {
    const r = await runScript("let a=[];while(true)a.push(new Array(100000).fill(1))");
    expect(r.ok).toBe(false);
  }, 30000);

  it("has no network, process or require", async () => {
    const r = await runScript(
      "[typeof fetch, typeof XMLHttpRequest, typeof process, typeof require, typeof WebSocket].join(',')",
    );
    expect(r).toEqual({ ok: true, value: "undefined,undefined,undefined,undefined,undefined" });
  });

  it("returns thrown errors as text", async () => {
    const r = await runScript("throw new Error('boom')");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("boom");
  });

  it("reports syntax errors as text", async () => {
    const r = await runScript("let let let");
    expect(r.ok).toBe(false);
  });
});
