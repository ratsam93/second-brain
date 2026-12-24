// The database calls of Cloudflare D1, on an ordinary SQLite file.
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const FOLDER = new URL("../migrations/", import.meta.url);

// The same numbered files that Wrangler applies at Cloudflare, each one once.
function migrate(sqlite) {
  sqlite.exec("CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY)");
  const done = new Set(sqlite.prepare("SELECT name FROM migrations").all().map((r) => r.name));
  for (const name of readdirSync(FOLDER).filter((f) => f.endsWith(".sql") && !done.has(f)).sort()) {
    sqlite.exec("BEGIN");
    try {
      sqlite.exec(readFileSync(new URL(name, FOLDER), "utf8"));
      sqlite.prepare("INSERT INTO migrations VALUES (?)").run(name);
      sqlite.exec("COMMIT");
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
  }
}

export function database(path = ":memory:") {
  const sqlite = new DatabaseSync(path);
  migrate(sqlite);
  const statement = (sql, values) => ({
    bind: (...given) => statement(sql, given),
    first: async () => sqlite.prepare(sql).get(...values) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
    now: () => ({ results: sqlite.prepare(sql).all(...values) }),
    run: async () => sqlite.prepare(sql).run(...values),
  });
  return { sqlite, prepare: (sql) => statement(sql, []),
    // Without a pause in between, or two requests at once would end up in one transaction.
    batch: async (statements) => {
      sqlite.exec("BEGIN");
      try {
        const done = statements.map((one) => one.now());
        sqlite.exec("COMMIT");
        return done;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    } };
}
