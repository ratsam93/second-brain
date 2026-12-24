import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import worker from "../src/index.js";
import { saveGraph } from "../src/graph.js";
import { check, model } from "../vps/standby.js";
import { database, telegram } from "../dev/fakes.js";

const CF = "https://cf.example", VPS = "https://vps.example";
let cf, vps, tg, down;
const ctx = { waitUntil: (p) => p?.catch?.(() => {}) };
beforeEach(() => {
  tg = telegram(); down = false;
  const shared = { WEBHOOK_SECRET: "h", OWNER_ID: "7", TELEGRAM_BOT_TOKEN: "t", VPS_KEY: "v" };
  cf = { ...shared, PC_KEY: "k", DB: database(), VPS_URL: VPS, AI: { run: async () => ({ response: "Lens [1]" }) } };
  vps = { ...shared, DB: database(), STANDBY: true, PRIMARY_URL: CF, PUBLIC_URL: VPS };
  vps.AI = model(vps);
  globalThis.fetch = async (url, options) => {
    url = String(url);
    if (url.startsWith(CF)) return down ? new Response("", { status: 503 }) : worker.fetch(new Request(url, options), cf, ctx);
    if (url.startsWith(VPS)) return worker.fetch(new Request(url, options), vps, ctx);
    return tg.fetch(url, options);
  };
});
const note = (path) => ({ notes: [{ path, title: "Lens", topics: ["chasma"], links_complete: true }],
  links: [{ from: "Lens", rel: "sells", to: "chasma", note: path }] });
const count = () => vps.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM notes").get().n;
const send = async (base, message) => (await fetch(`${base}/telegram`, { method: "POST",
  headers: { "x-telegram-bot-api-secret-token": "h" }, body: JSON.stringify({ message: { chat: { id: 7 }, ...message } }) })).text();
const checks = async (n) => { for (let i = 0; i < n; i++) await check(vps); };

test("with its own key the VPS copies, answers, and rests ten minutes between copies", async () => {
  await saveGraph(cf.DB, "7", note("a.md"), "2026-12-01T00:00:00Z");
  await checks(1);
  assert.equal(count(), 1);
  let asked = 0;
  const { run } = vps.AI;
  vps.AI = { run: (...args) => { asked++; return run(...args); } };
  await send(CF, { message_id: 1, text: "chasma?" });
  assert.ok(asked > 0);
  assert.match(tg.calls.at(-1).text, /Lens \[1\]/);
  await saveGraph(cf.DB, "7", note("b.md"), "2026-12-01T00:00:00Z");
  await checks(2);
  assert.equal(count(), 1, "it waits");
  vps.DB.sqlite.exec(`UPDATE state SET value = '${Date.now() - 11 * 60_000}' WHERE key = 'copied_at'`);
  await checks(1);
  assert.equal(count(), 2);
});

test("an answer to a card given while Cloudflare was down corrects the note, and nothing stays on the VPS", async () => {
  await fetch(`${CF}/pc/cards`, { method: "POST", headers: { authorization: "Bearer k" }, body: JSON.stringify({ cards: [{ path: "Cafe.md" }] }) });
  const { message_id } = cf.DB.sqlite.prepare("SELECT message_id FROM cards").get();
  await checks(1);
  down = true;
  await checks(3);
  await send(VPS, { message_id: 5, text: "this is veg", reply_to_message: { message_id } });
  await send(VPS, { message_id: 6, text: "an idea" });
  down = false;
  await checks(3);
  assert.deepEqual(cf.DB.sqlite.prepare("SELECT typed FROM items").all().map((i) => i.typed), ["an idea"]);
  assert.equal(cf.DB.sqlite.prepare("SELECT text FROM commands").get().text, "this is veg");
  assert.equal(vps.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM items").get().n, 0);
});
