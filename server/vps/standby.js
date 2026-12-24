// Runs on your own server. It copies the graph, answers questions, and saves messages itself
// while Cloudflare is failing. Everything saved here goes back to Cloudflare afterwards.

import { owner } from "../src/store.js";

const TABLES = ["notes", "topics", "names", "mentions", "edges", "issues"];
export const LIMIT = 3; // checks in a row before switching, in either direction
const REST = 10 * 60_000; // between two copies of the graph, because each one reads all of it

async function primary(env, path, body, timeout = 20000) {
  const response = await fetch(`${env.PRIMARY_URL}/pc/${path}`, {
    method: body ? "POST" : "GET", signal: AbortSignal.timeout(timeout),
    headers: { authorization: `Bearer ${env.VPS_KEY}`, "content-type": "application/json" },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) throw Object.assign(new Error("Cloudflare refused"), { status: response.status });
  return response.json();
}

// The free model, reached through Cloudflare.
export const model = (env) => ({
  run: async (_, { messages }) => ({
    response: (await primary(env, "think", { prompt: messages[0].content }, 35000)).text }),
});

async function telegram(env, method, body) {
  const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST", signal: AbortSignal.timeout(20000),
    headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  if (!(await response.json()).ok) throw new Error(`Telegram refused ${method}`);
}

const tell = (env, text) => telegram(env, "sendMessage", { chat_id: owner(env), text })
  .catch(() => console.log("the notice was not sent"));

const deliverTo = (env, base) => telegram(env, "setWebhook", {
  url: `${base}/telegram`, secret_token: env.WEBHOOK_SECRET,
  allowed_updates: ["message", "edited_message", "callback_query"] });

function memory(sqlite) {
  sqlite.exec("CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  return {
    get: (key) => sqlite.prepare("SELECT value FROM state WHERE key = ?").get(key)?.value ?? "",
    set: (key, value) => sqlite.prepare("INSERT OR REPLACE INTO state VALUES (?, ?)").run(key, String(value)),
  };
}

export async function copyGraph(env, state, stamp) {
  const data = {};
  for (const table of TABLES) {
    data[table] = [];
    let after = "";
    do {
      const { rows, next } = await primary(env, `backup?table=${table}&after=${encodeURIComponent(after)}`);
      data[table].push(...rows);
      after = next;
    } while (after);
  }
  // Changed while it was being read: the next check copies it whole.
  if ((await primary(env, "health")).graph_at !== stamp) return false;
  const { sqlite } = env.DB;
  sqlite.exec("BEGIN");
  try {
    for (const table of TABLES) {
      sqlite.exec(`DELETE FROM ${table}`);
      const own = sqlite.prepare(`SELECT name FROM pragma_table_info('${table}')`).all().map((c) => c.name);
      const insert = sqlite.prepare(`INSERT INTO ${table} (${own}) VALUES (${own.map(() => "?")})`);
      for (const row of data[table]) insert.run(...own.map((c) => row[c] ?? null));
    }
    sqlite.exec(`DELETE FROM notes_fts;
      INSERT INTO notes_fts (rowid, title, summary, body) SELECT id, title, summary, body FROM notes`);
    sqlite.exec("COMMIT");
  } catch (error) {
    sqlite.exec("ROLLBACK");
    throw error;
  }
  state.set("copied", `mark:${stamp}`);
  return true;
}

async function giveBack(env) {
  for (;;) {
    // Cloudflare allows 50 database calls per request, and an item can take two.
    const items = env.DB.sqlite.prepare("SELECT * FROM items WHERE status = 'waiting' ORDER BY id LIMIT 20").all();
    if (!items.length) return;
    await primary(env, "import", { items });
    // Nothing stays behind here, so that what you forget later is not still on this server.
    const gone = env.DB.sqlite.prepare("DELETE FROM items WHERE id = ? AND updated_at = ?");
    for (const i of items) gone.run(i.id, i.updated_at);
  }
}

// A stopped tunnel would leave you without a fallback and nobody would notice.
async function watchOwnAddress(env, state) {
  const works = await fetch(env.PUBLIC_URL, { signal: AbortSignal.timeout(15000) })
    .then(async (r) => r.ok && await r.text() === "running").catch(() => false);
  const misses = works ? 0 : Number(state.get("misses")) + 1;
  state.set("misses", misses);
  if (misses === LIMIT) {
    await tell(env, `Your own server cannot be reached at ${env.PUBLIC_URL}, so there is no fallback right now. `
      + "Its tunnel may have stopped (container second-brain-tunnel). Cloudflare keeps working.");
  }
  return works;
}

export async function check(env) {
  const state = memory(env.DB.sqlite);
  const active = state.get("active") === "1";
  const reachable = await watchOwnAddress(env, state);
  let health = null;
  try {
    health = await primary(env, "health");
  } catch (error) {
    // A wrong key or address here is our mistake, not a Cloudflare failure.
    if ([401, 403, 404, 409].includes(error.status)) {
      return console.log(`check PRIMARY_URL and VPS_KEY: ${error.status}`);
    }
  }
  const run = (state.get("last") === String(Boolean(health)) ? Number(state.get("run")) : 0) + 1;
  state.set("last", Boolean(health));
  state.set("run", run);

  if (!health) {
    if (!active && run >= LIMIT && reachable) {
      await deliverTo(env, env.PUBLIC_URL);
      state.set("active", 1);
      console.log("took over");
      await tell(env, "Cloudflare is not answering, so your own server saves your messages now. Keep sending.");
    }
    return;
  }
  state.set("guests", health.guests ?? "[]");
  if (active) {
    if (run < LIMIT) return;
    await deliverTo(env, env.PRIMARY_URL);
    state.set("active", 0);
    console.log("handed back");
    await tell(env, "Cloudflare works again and saves your messages. Everything sent meanwhile is being copied to it.");
  }
  await giveBack(env);
  // The mark is empty until the graph first changes, which is not the same as "never copied".
  // While it waits, questions about the newest changes are answered by Cloudflare.
  if (`mark:${health.graph_at}` !== state.get("copied") && Date.now() - Number(state.get("copied_at")) > REST
      && await copyGraph(env, state, health.graph_at)) {
    state.set("copied_at", Date.now());
    console.log("graph copied");
  }
}
