import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import worker from "../src/index.js";
import { cleanUrl, toItem } from "../src/message.js";
import { bucket, database, receipt, telegram } from "../dev/fakes.js";

let env, tg, logged;
const realLog = console.log;

beforeEach(() => {
  env = { DB: database(), TELEGRAM_BOT_TOKEN: "TOKEN", WEBHOOK_SECRET: "hook", PC_KEY: "pc",
          OWNER_ID: "7" };
  tg = telegram();
  globalThis.fetch = tg.fetch;
  logged = [];
  console.log = (text) => logged.push(text);
  return () => { console.log = realLog; };
});

let number = 0;
async function send(message, { secret = "hook", type = "message", chat = 7 } = {}) {
  const later = [], before = tg.calls.length;
  const response = await worker.fetch(new Request("https://s.example/telegram", {
    method: "POST", headers: { "x-telegram-bot-api-secret-token": secret },
    body: JSON.stringify({ update_id: ++number,
      [type]: { message_id: number, chat: { id: chat }, ...message } }),
  }), env, { waitUntil: (p) => later.push(p) });
  await Promise.all(later);
  const text = await response.text();
  return { status: response.status, text: text.startsWith("{") ? JSON.parse(text).text : (env.DB.sqlite && receipt(env.DB, tg, before)?.text) ?? text };
}

async function pc(route, body, key = "pc") {
  const [method, path] = route.split(" ");
  return worker.fetch(new Request(`https://s.example/pc/${path}`, {
    method, headers: { authorization: `Bearer ${key}` }, body: body && JSON.stringify(body),
  }), env, {});
}
const items = async () => (await (await pc("GET items")).json()).items;
const rows = () => env.DB.sqlite.prepare("SELECT * FROM items ORDER BY id").all();
const photo = (extra) => ({ photo: [{ file_id: "small" }, { file_id: "big", file_size: 9 }], ...extra });

test("ten mixed items are all kept, with a receipt, and wait for the PC", async () => {
  const sent = {
    text: { text: "Idea: weekly newsletter" }, link: { text: "try https://a.example/x" },
    question: { text: "? that chasma shop" }, photo: photo({ caption: "nice cafe" }),
    voice: { voice: { file_id: "v" } }, video: { video: { file_id: "m" } },
    file: { document: { file_id: "d", file_name: "a.pdf", mime_type: "application/pdf" } },
    place: { venue: { title: "Shop", address: "Road 1", location: { latitude: 1, longitude: 2 } } },
    other: { sticker: { file_id: "s" } },
  };
  for (const [kind, message] of Object.entries(sent)) {
    assert.match((await send(message)).text, kind === "question" ? /^ok$/ : /Saved/, kind);
    if (kind === "question") assert.match(tg.calls.at(-1).text, /found nothing/);
  }
  await send({ text: "चश्मा वाली दुकान" });
  assert.deepEqual((await items()).map((i) => i.kind), ["text", "link", "question", "place", "other", "text"],
    "you may still say something about the others");
  env.DB.sqlite.exec("UPDATE items SET created_at = '2026-12-01T00:00:00.000Z'");
  assert.deepEqual((await items()).map((i) => i.kind), [...Object.keys(sent), "text"]);
  assert.equal((await items()).at(-1).typed, "चश्मा वाली दुकान");
});

test("if saving fails, Telegram is told to send it again and then it is saved once", async () => {
  const working = env.DB;
  env.DB = { prepare() { throw new Error("private words"); } };
  assert.equal((await send({ message_id: 50, text: "keep me" })).status, 500);
  assert.ok(!logged.join().includes("private words"));
  env.DB = working;
  await send({ message_id: 50, text: "keep me" });
  await send({ message_id: 50, text: "keep me" });
  assert.equal(rows().length, 1);
});

test("a failed lookup after saving still gives a receipt", async () => {
  const working = env.DB;
  env.DB = { ...working, prepare: (sql) => {
    if (sql.includes("url = ? AND id <")) throw new Error();
    return working.prepare(sql);
  } };
  assert.deepEqual(await send({ text: "https://a.example" }), { status: 200, text: "Saved." });
});

test("strangers and wrong keys get nothing", async () => {
  assert.equal((await send({ text: "hi" }, { secret: "wrong" })).status, 403);
  assert.equal((await send({ text: "hi" }, { chat: 8 })).text, "ok");
  assert.equal((await pc("GET items", undefined, "wrong")).status, 403);
  for (const name of ["WEBHOOK_SECRET", "PC_KEY"]) env[name] = undefined;
  assert.equal((await send({ text: "hi" }, { secret: "undefined" })).status, 403);
  assert.equal((await pc("GET items", undefined, "undefined")).status, 403);
  assert.equal(rows().length, 0);
});

test("before OWNER_ID is set it only tells you your ID", async () => {
  env.OWNER_ID = "";
  assert.match((await send({ text: "hi" })).text, /Your ID is 7/);
  assert.equal(rows().length, 0);
});

test("an edit replaces the words and returns to the PC, even during collection", async () => {
  await send({ message_id: 60, text: "old" });
  const [before] = await items();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal((await send({ message_id: 60, text: "new", edit_date: 1 }, { type: "edited_message" })).text, "Updated.");
  const late = await pc("POST collected", { id: before.id, updated_at: before.updated_at });
  assert.deepEqual(await late.json(), { collected: false });
  const [after] = await items();
  assert.equal(after.typed, "new");
  await pc("POST collected", { id: after.id, updated_at: after.updated_at });
  assert.equal((await items()).length, 0);
  assert.equal(rows().length, 1);
});

test("an album gets one receipt and keeps every picture", async () => {
  assert.match((await send(photo({ media_group_id: "g", caption: "menu" }))).text, /album/);
  assert.equal((await send(photo({ media_group_id: "g" }))).text, "ok");
  assert.equal(rows().length, 2);
});

test("tracking codes go, real parameters stay, and a repeated link is pointed out", async () => {
  assert.equal(cleanUrl("https://i.example/p/1/?igsh=x&utm_source=y"), "https://i.example/p/1/");
  assert.equal(cleanUrl("https://y.example/watch?v=1&si=2"), "https://y.example/watch?v=1");
  assert.equal(cleanUrl("https://x.com/a/status/1?s=46&t=abc"), "https://x.com/a/status/1");
  assert.equal(cleanUrl("https://box.com/a?s=46&t=30"), "https://box.com/a?s=46&t=30");
  assert.equal(cleanUrl("javascript:alert(1)"), "");
  await send({ text: "https://i.example/p/1/?igsh=x" });
  assert.match((await send({ text: "https://i.example/p/1/?igsh=z" })).text, /also saved this link on/);
});

test("private items are marked, and big files are saved with a warning", async () => {
  assert.match((await send({ text: "Private: my PAN" })).text, /privately/);
  assert.deepEqual([rows()[0].private, rows()[0].typed], [1, "my PAN"]);
  assert.equal(toItem({ text: "privately owned" }).private, 0);
  assert.match((await send({ video: { file_id: "m", file_size: 3e7 } })).text, /over 20 MB/);
  assert.equal(rows()[1].kind, "video");
});

test("files reach the PC without file storage, and from it when there is some", async () => {
  await send(photo());
  assert.equal(await (await pc("GET files/1")).text(), "file bytes");
  assert.equal((await pc("GET files/99")).status, 404);

  env.FILES = bucket();
  tg.down = true;
  assert.equal((await send(photo())).status, 200);
  assert.equal(rows()[1].file_key, "");
  tg.down = false;
  await worker.scheduled({}, env);
  assert.deepEqual(rows().map((r) => r.file_key), ["items/1", "items/2"]);
  tg.down = true;
  assert.equal(await (await pc("GET files/2")).text(), "file bytes");
});

test("a failure never shows the bot token", async () => {
  await send(photo());
  tg.down = true;
  const response = await pc("GET files/1");
  assert.equal(response.status, 500);
  assert.ok(!(await response.text() + logged.join()).includes("TOKEN"));
});

test("connect points Telegram at this server, and status counts", async () => {
  await pc("POST connect");
  assert.deepEqual([tg.calls[0].method, tg.calls[0].url, tg.calls[0].secret_token],
    ["setWebhook", "https://s.example/telegram", "hook"]);
  assert.ok(tg.calls[0].allowed_updates.includes("callback_query"));
  await send({ text: "a" });
  assert.match((await send({ text: "/status" })).text, /your PC: 1[^]*never/);
  await items();
  assert.doesNotMatch((await send({ text: "/status" })).text, /never/);
});
