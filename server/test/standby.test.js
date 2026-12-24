import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import worker from "../src/index.js";
import { saveGraph } from "../src/graph.js";
import { check, model } from "../vps/standby.js";
import { database, telegram } from "../dev/fakes.js";

const CF = "https://cf.example", VPS = "https://vps.example";
let cf, vps, tg, down, vpsDown, status, n;
const ctx = { waitUntil: (p) => p?.catch?.(() => {}) };

beforeEach(() => {
  tg = telegram(); down = vpsDown = false; status = 503; n = 0;
  const shared = { WEBHOOK_SECRET: "h", VPS_KEY: "v", OWNER_ID: "7", TELEGRAM_BOT_TOKEN: "t" };
  cf = { ...shared, PC_KEY: "k", DB: database(), VPS_URL: VPS, AI: { run: async () => ({ response: "Lens Corner [1]" }) } };
  vps = { ...shared, DB: database(), STANDBY: true, PRIMARY_URL: CF, PUBLIC_URL: VPS };
  vps.AI = model(vps);
  globalThis.fetch = async (url, options) => {
    url = String(url);
    if (url.startsWith(CF)) return down ? new Response("1027", { status }) : worker.fetch(new Request(url, options), cf, ctx);
    if (url.startsWith(VPS)) {
      if (vpsDown) throw new TypeError("no connection");
      return worker.fetch(new Request(url, options), vps, ctx);
    }
    return tg.fetch(url, options);
  };
});
const checks = async (times) => { for (let i = 0; i < times; i++) await check(vps); };
const hooks = () => tg.calls.filter((c) => c.method === "setWebhook").map((c) => c.url);
const send = async (base, text, extra = {}) => (await fetch(`${base}/telegram`, { method: "POST",
  headers: { "x-telegram-bot-api-secret-token": "h" },
  body: JSON.stringify({ [extra.edit ? "edited_message" : "message"]:
    { message_id: extra.id ?? ++n, chat: { id: 7 }, text } }) })).text();
const saved = (env) => env.DB.sqlite.prepare("SELECT typed, status FROM items ORDER BY message_id").all()
  .map((r) => `${r.typed}:${r.status}`);
const shop = { topics: [{ name: "Spectacles", names: ["chasma", "चश्मा"] }],
  notes: [{ path: "a.md", title: "Lens Corner", topics: ["Spectacles"] }],
  links: [{ from: "Lens Corner", rel: "sells", to: "Spectacles", note: "a.md" }] };
const now = "2026-12-01T00:00:00Z";

test("Cloudflare fails: the VPS takes over, then everything goes back", async () => {
  await checks(1);
  await send(CF, "one");
  down = true;
  await checks(2);
  assert.deepEqual(hooks(), [], "two failures are not enough");
  await checks(3);
  assert.deepEqual(hooks(), [`${VPS}/telegram`]);
  assert.match(await send(VPS, "two"), /Saved/);
  await send(VPS, "one, corrected", { id: 1, edit: true });
  down = false;
  await checks(2);
  assert.equal(hooks().length, 1);
  await checks(2);
  assert.deepEqual(hooks(), [`${VPS}/telegram`, `${CF}/telegram`]);
  assert.deepEqual(saved(cf), ["one, corrected:waiting", "two:waiting"]);
  assert.ok(saved(vps).every((s) => s.endsWith(":collected")));
  assert.equal(tg.calls.filter((c) => c.method === "sendMessage").length, 3, "a receipt, and one message for each change");
});

test("the graph is copied only after a change, and questions are answered by the VPS", async () => {
  await saveGraph(cf.DB, "7", shop, now);
  await checks(2);
  assert.equal(vps.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM edges").get().n, 1);
  cf.DB.sqlite.exec("DELETE FROM notes"); // proves who answered
  await send(CF, "चश्मा?");
  assert.match(tg.calls.at(-1).text, /Lens Corner \[1\]\n\n\[1\] Note: a.md/);
});

test("a graph saved before marks existed is copied too, and only once", async () => {
  await saveGraph(cf.DB, "7", shop, now);
  cf.DB.sqlite.exec("DELETE FROM stamps");
  await checks(1);
  const edges = () => vps.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM edges").get().n;
  assert.equal(edges(), 1);
  vps.DB.sqlite.exec("DELETE FROM edges");
  await checks(2);
  assert.equal(edges(), 0, "unchanged, so not copied again");
});

test("the VPS fails: Cloudflare answers, and you are told once", async () => {
  await saveGraph(cf.DB, "7", shop, now);
  vpsDown = true;
  await send(CF, "chasma?");
  assert.match(tg.calls.at(-1).text, /Lens Corner/);
  await checks(6);
  assert.equal(tg.calls.filter((c) => /cannot be reached/.test(c.text)).length, 1);
  down = true;
  await checks(6);
  assert.deepEqual(hooks(), [], "it must not take messages it cannot receive");
});

test("Cloudflare is down: questions still get the closest notes", async () => {
  await saveGraph(cf.DB, "7", shop, now);
  await checks(1);
  down = true;
  await send(VPS, "chasma?");
  assert.match(tg.calls.at(-1).text, /not answering right now[^]*Lens Corner/);
});

test("a wrong key is not mistaken for a Cloudflare failure", async () => {
  vps.VPS_KEY = "wrong";
  await checks(6);
  assert.deepEqual(hooks(), []);
});

test("strangers get nothing from the VPS", async () => {
  assert.equal((await fetch(`${VPS}/pc/ask`, { method: "POST", body: "{}" })).status, 403);
  assert.equal((await fetch(`${VPS}/telegram`, { method: "POST", body: "{}" })).status, 403);
});

test("the VPS does not answer from a copy that is out of date", async () => {
  const ask = async () => (await (await fetch(`${CF}/pc/ask`, { method: "POST",
    headers: { authorization: "Bearer k" }, body: JSON.stringify({ question: "chasma?" }) })).json()).answer;
  let asked = 0;
  const run = vps.AI.run;
  vps.AI = { run: (...args) => { asked++; return run(...args); } };
  await saveGraph(cf.DB, "7", shop, now);
  assert.match(await ask(), /Lens Corner/);
  assert.equal(asked, 0, "nothing was copied yet, so Cloudflare answers itself");
  await checks(1);
  assert.match(await ask(), /Lens Corner/);
  assert.ok(asked > 0, "the copy is up to date, so the VPS answers");
  asked = 0;
  await saveGraph(cf.DB, "7", { notes: [{ path: "b.md", title: "Other" }] }, now);
  await ask();
  assert.equal(asked, 0, "the graph changed after the copy");
});
