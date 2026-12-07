/// <reference types="node" />
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";

/** Just enough of Cloudflare's D1 API, on an in-memory SQLite database, to run the Store's real SQL. */
export function fakeD1(): D1Database {
  const sqlite = new DatabaseSync(":memory:");
  for (const f of readdirSync("migrations").sort()) sqlite.exec(readFileSync(`migrations/${f}`, "utf8"));
  const statement = (sql: string, params: unknown[] = []) => {
    const run = () => ({ success: true, meta: { changes: Number(sqlite.prepare(sql).run(...(params as never[])).changes) } });
    return {
      bind: (...p: unknown[]) => statement(sql, p),
      first: async () => (sqlite.prepare(sql).get(...(params as never[])) as unknown) ?? null,
      all: async () => ({ results: sqlite.prepare(sql).all(...(params as never[])) }),
      run: async () => run(),
      runNow: run,
    };
  };
  return {
    prepare: (sql: string) => statement(sql),
    batch: async (stmts: Array<{ runNow: () => unknown }>) => {
      sqlite.exec("BEGIN");
      try {
        const out = stmts.map((s) => s.runNow());
        sqlite.exec("COMMIT");
        return out;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },
  } as unknown as D1Database;
}
