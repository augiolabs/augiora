import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";

/** Minimal D1 stand-in over node:sqlite: prepare/bind/run/first/all/batch with meta.changes. */
class Stmt {
  constructor(
    private db: DatabaseSync,
    readonly sql: string,
    private args: unknown[] = [],
  ) {}
  bind(...a: unknown[]) {
    return new Stmt(this.db, this.sql, a);
  }
  async run() {
    const r = this.db.prepare(this.sql).run(...(this.args as never[]));
    return { success: true, meta: { changes: Number(r.changes) }, results: [] };
  }
  async first<T = unknown>(): Promise<T | null> {
    return (this.db.prepare(this.sql).get(...(this.args as never[])) as T | undefined) ?? null;
  }
  async all<T = unknown>() {
    return { results: this.db.prepare(this.sql).all(...(this.args as never[])) as T[], success: true, meta: {} };
  }
}

export function makeD1(): D1Database & { raw: DatabaseSync } {
  const db = new DatabaseSync(":memory:");
  // Every migration in name order, as `wrangler d1 migrations apply` does.
  for (const f of readdirSync("migrations")
    .filter((n) => n.endsWith(".sql"))
    .sort())
    db.exec(readFileSync(`migrations/${f}`, "utf8"));
  const d1 = {
    raw: db,
    prepare: (sql: string) => new Stmt(db, sql),
    async batch(stmts: Stmt[]) {
      db.exec("BEGIN");
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
  return d1 as unknown as D1Database & { raw: DatabaseSync };
}
