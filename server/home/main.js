// node home/main.js   The whole server on a computer of your own, without Cloudflare: this PC, or a Linux server.
// It fetches the messages from Telegram itself, so it needs no address that the internet can reach.
// Settings come from the environment: on a PC through `python -m brain serve`, on a server through home/compose.yml.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import worker from "../src/index.js";
import { PROVIDERS } from "../src/providers.js";
import { database } from "../src/sqlite.js";
import { matches } from "../src/people.js";

const NEEDED = ["TELEGRAM_BOT_TOKEN", "OWNER_ID", "PC_KEY"];
const UPDATES = ["message", "edited_message", "callback_query"];
const MAX_BODY = 1_000_000, MAX_OWN = 20_000_000; // from anybody, and from your own PC
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function environment(given, version = "") {
  const missing = NEEDED.filter((name) => !given[name]?.trim());
  if (missing.length) throw Object.assign(new Error(`Fill these in: ${missing.join(", ")}`), { setting: true });
  const taken = [...NEEDED, "MCP_KEY", "PUBLIC_URL", "TIMEZONE", "QUICK_LOOK", "SPOKEN_QUESTIONS", ...PROVIDERS.map((p) => p.key)];
  const env = Object.fromEntries(taken.map((name) => [name, given[name]?.trim() || undefined]));
  return { ...env, PUBLIC_URL: env.PUBLIC_URL?.replace(/\/+$/, ""), HOME: true, VERSION: version,
    WEBHOOK_SECRET: randomBytes(32).toString("hex"), DB: database(given.DB_FILE || "/data/brain.sqlite") };
}

const later = new Set(); // work that goes on after a message was dealt with, such as copying a file
const background = { waitUntil: (work) => {
  const one = Promise.resolve(work).catch((error) => console.log(`later work failed: ${error?.name}`)).finally(() => later.delete(one));
  later.add(one);
} };

async function call(env, method, body, ms = 30000, stop) {
  const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST", signal: AbortSignal.any([AbortSignal.timeout(ms), ...(stop ? [stop] : [])]), headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const said = await response.json();
  if (!said.ok) throw Object.assign(new Error("Telegram refused"), { status: said.error_code });
  return said.result;
}

// Hands one message to the same code that Cloudflare runs. True once it is dealt with.
async function handle(env, update) {
  const response = await worker.fetch(new Request("http://home/telegram", { method: "POST",
    headers: { "x-telegram-bot-api-secret-token": env.WEBHOOK_SECRET }, body: JSON.stringify(update) }), env, background);
  if (!response.ok) return false;
  const text = await response.text();
  if (text.startsWith("{")) {
    // Telegram carries out what it finds in the answer to its own call. Here that is up to us.
    const { method, ...body } = JSON.parse(text);
    if (method) await call(env, method, body).catch((error) => console.log(`an answer was not sent: ${error?.name}`));
  }
  return true;
}

// One chat's messages in their order. What cannot be saved is tried again for about five minutes, and then the person is told.
async function handleAll(env, updates, wait) {
  for (const update of updates) {
    for (let n = 0; !await handle(env, update).catch(() => false); n++) {
      if (n === 8) {
        console.log("a message was given up");
        const chat = (update.message ?? update.edited_message)?.chat?.id;
        if (String(chat) === env.OWNER_ID) {
          await call(env, "sendMessage", { chat_id: chat, text: "I could not save this one. Please send it again.",
            reply_parameters: { message_id: (update.message ?? update.edited_message).message_id, allow_sending_without_reply: true } }).catch(() => {});
        }
        break;
      }
      await wait(Math.min(1000 * 2 ** n, 60_000));
    }
  }
}

// Gets what is waiting at Telegram and deals with it. Returns the number to go on from. Telegram forgets a message
// only when it is asked for the next number, so one that was not finished comes again after a crash.
// `stop`: ends the waiting, but not the work on messages that are here already.
export async function poll(env, offset, { wait = pause, seconds = 50, stop } = {}) {
  const updates = await call(env, "getUpdates", { offset, timeout: seconds, allowed_updates: UPDATES }, (seconds + 15) * 1000, stop);
  const chats = Map.groupBy(updates, (u) => (u.message ?? u.edited_message)?.chat?.id ?? u.callback_query?.from?.id);
  await Promise.all([...chats.values()].map((all) => handleAll(env, all, wait)));
  return updates.length ? updates.at(-1).update_id + 1 : offset;
}

// The two jobs that Cloudflare starts by the clock: hourly at minute 17, and Sunday at 4:30 UTC. A job whose time passed
// while the computer was off is done once, soon after it is on again.
const HOUR = 3600_000, WEEK = 7 * 24 * HOUR;
const JOBS = { "17 * * * *": (now) => Math.floor((now - 17 * 60_000) / HOUR),
  "30 4 * * SUN": (now) => Math.floor((now - 3 * 24 * HOUR - 4.5 * HOUR) / WEEK) }; // 1 January 1970 was a Thursday

export async function clock(env, now = Date.now()) {
  const { sqlite } = env.DB;
  sqlite.exec("CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  await worker.scheduled({ cron: "* * * * *" }, env).catch((error) => console.log(`reminders failed: ${error?.name}`));
  for (const [cron, turn] of Object.entries(JOBS)) {
    const last = sqlite.prepare("SELECT value FROM state WHERE key = ?").get(cron)?.value;
    if (last === String(turn(now))) continue;
    // Just after a computer wakes up its network is often not back yet. The next minute is another chance.
    if (last !== undefined && !await call(env, "getMe", {}).catch(() => null)) return;
    sqlite.prepare("INSERT OR REPLACE INTO state VALUES (?, ?)").run(cron, String(turn(now)));
    if (last !== undefined) await worker.scheduled({ cron }, env).catch((error) => console.log(`a job failed: ${error?.name}`));
  }
}

const open = (path) => path === "/" || path === "/app" || path === "/mcp" || path.startsWith("/app/api/") || path.startsWith("/pc/");

export const server = (env, base) => createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://home");
    if (!open(url.pathname)) return response.writeHead(404).end("not found");
    const chunks = [], most = await matches(request.headers.authorization?.replace(/^Bearer /, ""), env.PC_KEY) ? MAX_OWN : MAX_BODY;
    let size = 0;
    for await (const chunk of request) {
      if ((size += chunk.length) > most) return response.writeHead(413, { connection: "close" }).end();
      chunks.push(chunk);
    }
    const body = ["GET", "HEAD"].includes(request.method) ? undefined : Buffer.concat(chunks);
    const answer = await worker.fetch(new Request(`${base}${url.pathname}${url.search}`,
      { method: request.method, headers: request.headers, body }), env, background);
    response.writeHead(answer.status, Object.fromEntries(answer.headers));
    response.end(Buffer.from(await answer.arrayBuffer()));
  } catch (error) {
    console.log(`failed: ${error?.name}`);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  }
});

// Told to stop: no new messages, and the answers that are being worded are still sent.
const stopping = new AbortController();
function end() {
  if (stopping.signal.aborted) return;
  stopping.abort();
  setTimeout(() => process.exit(0), 28_000).unref();
}

async function run() {
  const file = new URL("../version", import.meta.url); // written by deploy.mjs
  const env = environment(process.env, existsSync(file) ? readFileSync(file, "utf8").trim() : "");
  env.DB.sqlite.exec("PRAGMA journal_mode = WAL");
  const port = Number(process.env.SERVER_PORT) || 8799, host = process.env.SERVER_HOST || "127.0.0.1";
  const web = server(env, env.PUBLIC_URL || `http://127.0.0.1:${port}`);
  // The port also makes sure that only one of these runs, because Telegram gives each message to one.
  web.on("error", (error) => {
    console.error(error.code === "EADDRINUSE" ? `Port ${port} is taken. Is the server running already?` : `The server cannot start: ${error.code}`);
    process.exit(3);
  });
  await new Promise((resolve) => web.listen(port, host, resolve));
  console.log("ready");
  const tick = () => clock(env).catch((error) => console.log(`the clock failed: ${error?.name}`)).finally(() => setTimeout(tick, 60_000));
  tick();
  web.maxConnections = 100;
  let offset = 0;
  for (let last = ""; !stopping.signal.aborted;) {
    try {
      offset = await poll(env, offset, { stop: stopping.signal });
      last = "";
    } catch (error) {
      if (stopping.signal.aborted) break;
      const why = error.status === 401 ? "Telegram does not accept TELEGRAM_BOT_TOKEN."
        : error.status === 409 ? "Another server receives this bot's messages. To bring them here, run: python -m brain connect"
        : `Telegram cannot be reached: ${error?.name}`;
      if (why !== last) console.log(why);
      last = why;
      await sleep(error.status ? 30_000 : 5000, null, { signal: stopping.signal }).catch(() => {}); // a stop ends it
    }
  }
  await Promise.all(later);
  // Tells Telegram what is dealt with, so that the next start does not get it again.
  if (offset) await call(env, "getUpdates", { offset, limit: 1, timeout: 0 }, 5000).catch(() => {});
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // Started by another program: end with it, also if that one was stopped the hard way.
  if (process.env.END_WITH_PARENT) process.stdin.on("end", end).resume();
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, end);
  await run().then(() => process.exit(0)).catch((error) => { console.error(error.message); process.exit(error.setting ? 2 : 1); });
}
