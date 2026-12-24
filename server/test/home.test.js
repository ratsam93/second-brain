// The server without Cloudflare: it fetches from Telegram itself, keeps the time, and never loses or repeats a message.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chat, photo, voice } from "../dev/chat.js";
import { clock, environment, poll, server } from "../home/main.js";
import { PROVIDERS, without } from "../src/providers.js";

const KEYS = { TELEGRAM_BOT_TOKEN: "t", OWNER_ID: "7", PC_KEY: "k", MCP_KEY: "m", DB_FILE: ":memory:" };
const text = (id, words, who = 7) => ({ update_id: id, message: { message_id: id, date: Math.floor(Date.now() / 1000),
  chat: { id: who, type: "private" }, from: { id: who }, text: words } });

// `waiting`: what Telegram holds. `broken(update)`: whether saving it fails.
function home(settings = {}) {
  const h = { env: environment({ ...KEYS, ...settings }), waiting: [], calls: [], waits: [] };
  console.log = () => {};
  globalThis.fetch = async (url, options) => {
    const method = String(url).split("/").pop(), body = JSON.parse(options.body);
    if (h.offline) throw new TypeError("fetch failed");
    if (method === "getUpdates") {
      if (h.refuses) return Response.json({ ok: false, error_code: h.refuses });
      return Response.json({ ok: true, result: h.waiting.filter((u) => u.update_id >= body.offset) });
    }
    h.calls.push({ method, ...body });
    return Response.json({ ok: true, result: { message_id: 500 + h.calls.length, username: "b" } });
  };
  h.poll = (offset = 0) => poll(h.env, offset, { wait: async (ms) => { h.waits.push(ms); await h.waited?.(); } });
  h.saved = () => h.env.DB.sqlite.prepare("SELECT typed FROM items ORDER BY id").all().map((r) => r.typed);
  h.said = () => h.calls.filter((c) => c.method === "sendMessage").map((c) => c.text);
  return h;
}

test("messages are saved and answered in their order, and the next number is asked for", async () => {
  const h = home();
  h.waiting = [text(5, "first"), text(6, "second"), text(7, "from a stranger", 9)];
  assert.equal(await h.poll(), 8);
  assert.deepEqual(h.saved(), ["first", "second"]);
  assert.equal(h.said().length, 2);
  assert.equal(await h.poll(8), 8, "nothing new");
});

test("a message that comes twice, after a crash, is saved once", async () => {
  const h = home();
  h.waiting = [text(5, "once")];
  await h.poll();
  await h.poll();
  assert.deepEqual(h.saved(), ["once"]);
});

test("a message that cannot be saved is tried again, and in the end the owner hears of it", async () => {
  const h = home(), { sqlite } = h.env.DB;
  h.waiting = [text(5, "hard"), text(6, "next")];
  sqlite.exec("ALTER TABLE items RENAME TO gone");
  h.waited = async () => { if (h.waits.length === 3) sqlite.exec("ALTER TABLE gone RENAME TO items"); };
  assert.equal(await h.poll(), 7);
  assert.deepEqual(h.saved(), ["hard", "next"]);
  assert.deepEqual(h.waits, [1000, 2000, 4000]);

  const lost = home();
  lost.env.DB.sqlite.exec("ALTER TABLE items RENAME TO gone");
  lost.waiting = [text(5, "hard")];
  assert.equal(await lost.poll(), 6, "it does not hold up the rest for ever");
  assert.match(lost.said().at(-1), /could not save this one/);
});

test("a refusal of Telegram loses nothing", async () => {
  const h = home();
  h.refuses = 409;
  await assert.rejects(h.poll(), { status: 409 });
});

test("the hourly and the weekly job run once each, also after a pause, and not at the very first start", async () => {
  const h = home(), at = (iso) => clock(h.env, Date.parse(iso));
  let hours = 0, weeks = 0;
  const { DB } = h.env, prepare = DB.prepare;
  DB.prepare = (sql) => {
    if (sql.includes("FROM reports WHERE user_id")) hours++;
    if (sql.includes("status = 'open'")) weeks++;
    return prepare(sql);
  };
  await at("2026-12-24T10:20:00Z");
  assert.equal(hours, 0);
  await at("2026-12-24T11:16:00Z");
  assert.equal(hours, 0);
  await at("2026-12-24T11:17:00Z");
  await at("2026-12-24T11:18:00Z");
  assert.equal(hours, 1);
  const before = weeks;
  await at("2026-12-27T04:29:00Z"); // a Sunday
  assert.equal(weeks, before);
  await at("2026-12-27T04:30:00Z");
  assert.ok(weeks > before);
  assert.equal(hours, 2, "hours that were missed are made up for once");
});

test("a job that is due waits until the network is back", async () => {
  const h = home(), at = (iso) => clock(h.env, Date.parse(iso));
  let weeks = 0;
  const { DB } = h.env, prepare = DB.prepare;
  DB.prepare = (sql) => { if (sql.includes("status = 'open'")) weeks++; return prepare(sql); };
  await at("2026-12-26T10:20:00Z");
  h.offline = true;
  await at("2026-12-27T04:40:00Z");
  assert.equal(weeks, 0);
  h.offline = false;
  await at("2026-12-27T04:41:00Z");
  const once = weeks;
  assert.ok(once > 0);
  await at("2026-12-27T04:42:00Z");
  assert.equal(weeks, once);
});

test("a question that was being answered when the server stopped is answered after the next start, and only once", async () => {
  const h = home();
  await h.poll();
  h.waiting = [text(5, "?where are my frames")];
  await h.poll();
  const answers = h.said().length;
  assert.ok(answers > 0);
  h.env.DB.sqlite.exec("DELETE FROM asked"); // as if it had stopped before the answer was there
  await h.poll();
  assert.equal(h.said().length, answers * 2);
  await h.poll();
  assert.equal(h.said().length, answers * 2);
  assert.equal(h.saved().length, 1);
  // The same for a spoken one, which the server marked as a question before it stopped.
  h.waiting = [{ update_id: 6, message: { ...text(6).message, text: undefined, voice: { file_id: "f", file_unique_id: "u", duration: 3, file_size: 9000 } } }];
  await h.poll();
  h.env.DB.sqlite.exec("UPDATE items SET kind = 'question', typed = 'where are my frames' WHERE kind = 'voice'");
  const before = h.said().length;
  await h.poll();
  assert.equal(h.said().length, before + 1);
  assert.match(h.said().at(-1), /nothing saved/);
});

test("without the key of your PC nobody can send it much", async () => {
  const h = home(), web = server(h.env, "http://127.0.0.1:1");
  await new Promise((r) => web.listen(0, "127.0.0.1", r));
  const real = (await import("node:http")).request;
  const send = (key) => new Promise((resolve) => {
    const q = real({ port: web.address().port, path: "/pc/graph", method: "POST", headers: { authorization: `Bearer ${key}` } },
      (r) => { r.resume(); resolve(r.statusCode); }).on("error", () => resolve("closed"));
    q.end(JSON.stringify({ notes: [], filler: "x".repeat(1_500_000) }));
  });
  assert.ok([413, "closed"].includes(await send("wrong")));
  assert.equal(await send("k"), 200);
  web.closeAllConnections();
  web.close();
});

test("it opens only its own doors, each with its own key", async () => {
  const h = home(), web = server(h.env, "http://127.0.0.1:1"), real = (await import("node:http")).request;
  await new Promise((r) => web.listen(0, "127.0.0.1", r));
  const ask = (path, key, method = "GET", body) => new Promise((resolve, reject) => {
    const q = real({ port: web.address().port, path, method, headers: { authorization: `Bearer ${key}` } }, (r) => {
      let all = "";
      r.on("data", (d) => { all += d; }).on("end", () => resolve([r.statusCode, all]));
    }).on("error", reject);
    q.end(body);
  });
  const ping = '{"jsonrpc":"2.0","id":1,"method":"ping"}';
  assert.deepEqual(await ask("/", ""), [200, "running"]);
  assert.equal((await ask("/pc/items", "k"))[0], 200);
  assert.equal((await ask("/pc/items", "m"))[0], 403);
  assert.equal((await ask("/mcp", "m", "POST", ping))[0], 200);
  assert.equal((await ask("/mcp", "k", "POST", ping))[0], 401);
  assert.equal((await ask("/telegram", "k", "POST", "{}"))[0], 404);
  assert.deepEqual(JSON.parse((await ask("/pc/connect", "k", "POST", "{}"))[1]), { connected: true });
  assert.deepEqual(h.calls.map((c) => c.method), ["deleteWebhook", "setChatMenuButton"]);
  web.close();
});

test("it says what is missing, and nobody can be invited", async () => {
  assert.throws(() => environment({ ...KEYS, OWNER_ID: " " }), /OWNER_ID/);
  const h = home();
  h.waiting = [text(5, "/invite Ravi")];
  await h.poll();
  assert.match(h.said()[0], /only works when the server is at Cloudflare/);
});

/* The free AIs */

// `works`: the names of those that answer. What was sent goes into c.sentTo.
function withAis(works, given = {}) {
  const keys = Object.fromEntries(PROVIDERS.map((p) => [p.key, `key of ${p.name}`]));
  const c = chat({ HOME: true, ...keys, ...given }), old = globalThis.fetch;
  c.env.AI = undefined;
  c.sentTo = [];
  globalThis.fetch = async (url, options) => {
    const p = PROVIDERS.find((one) => String(url).startsWith(one.base));
    if (!p) return old(url, options);
    const form = options.body instanceof FormData;
    c.sentTo.push({ name: p.name, key: options.headers.authorization, body: form ? {} : JSON.parse(options.body) });
    if (!works.includes(p.name)) return new Response("no", { status: 429 });
    const seen = !form && Array.isArray(c.sentTo.at(-1).body.messages[0].content);
    return Response.json(form ? { text: "Call Raj about the frames." } : { choices: [{ message: { content: seen ? '{"shows": "a menu"}' : "Lens Corner [1]" } }] });
  };
  c.names = () => [...new Set(c.sentTo.map((s) => s.name))];
  return c;
}
const note = { notes: [{ path: "a.md", title: "Lens Corner", body: "Lens Corner sells frames" }] };

test("without Cloudflare the other free AIs are asked in order, each with its own key and nothing of another", async () => {
  const last = PROVIDERS.at(-1).name, c = withAis([last]);
  await c.pc("POST graph", note);
  assert.match((await c.pc("POST ask", { question: "where are frames" })).answer, /^Lens Corner \[1\]/);
  assert.deepEqual(c.names(), PROVIDERS.map((p) => p.name));
  for (const { name, key } of c.sentTo) assert.equal(key, `Bearer key of ${name}`);
  const pictures = withAis([last]);
  assert.match((await pictures.send(photo())).text, /I see: a menu/);
  assert.deepEqual(pictures.names(), PROVIDERS.filter((p) => p.sees).map((p) => p.name));
  assert.match((await withAis(["Groq"]).send(voice())).text, /I heard: "Call Raj/);
});

test("without any AI everything is still saved, and a question gets the closest notes", async () => {
  const c = withAis([], Object.fromEntries(PROVIDERS.map((p) => [p.key, ""])));
  assert.equal((await c.send(photo())).text, "Saved your photo.");
  assert.match((await c.send(voice({ date: c.now + 999 }))).text, /^Saved your audio/);
  await c.pc("POST graph", note);
  assert.match((await c.pc("POST ask", { question: "where are frames" })).answer, /not answering right now[\s\S]*Lens Corner/);
  assert.equal(c.sentTo.length, 0);
});

test("private things reach none of them, and a guest's reach none either", async () => {
  const c = withAis(PROVIDERS.map((p) => p.name));
  await c.send(photo({ caption: "private my card" }));
  await c.send("private pin 1234");
  assert.equal(c.sentTo.length, 0);
  assert.ok(PROVIDERS.every((p) => without(c.env)[p.key] === ""));
  const guest = withAis(PROVIDERS.map((p) => p.name), { guest: true, HOME: undefined });
  await guest.send(voice());
  await guest.send("?where are my frames");
  await guest.send(photo());
  await guest.pc("POST ask", { question: "where are my frames" });
  assert.equal(guest.sentTo.length, 0);
});

test("with many of them the first one still has most of the time", async () => {
  const { think } = await import("../src/ask.js"), c = withAis(PROVIDERS.map((p) => p.name));
  let limit = 0;
  c.env.AI = { run: () => new Promise((_, no) => { const start = Date.now(); setTimeout(() => { limit = Date.now() - start; no(new Error("slow")); }, 880); }) };
  assert.equal(await think(c.env, "x", Date.now() + 2000), "Lens Corner [1]");
  assert.ok(limit >= 850, "it was not cut off before");
});

test("told to stop, the real program ends at once when it has nothing to finish", async () => {
  const { spawn } = await import("node:child_process"), { fileURLToPath } = await import("node:url");
  // Every call to Telegram is refused, so it is in its long pause.
  const refuses = `data:text/javascript,${encodeURIComponent("globalThis.fetch = async () => Response.json({ ok: false, error_code: 401 })")}`;
  const child = spawn(process.execPath, ["--import", refuses, fileURLToPath(new URL("../home/main.js", import.meta.url))],
    { env: { ...process.env, ...KEYS, SERVER_PORT: "18799", END_WITH_PARENT: "1" } });
  await new Promise((resolve) => child.stdout.on("data", (d) => { if (String(d).includes("does not accept")) resolve(); }));
  const start = Date.now();
  child.stdin.end();
  assert.equal(await new Promise((resolve) => child.on("close", resolve)), 0);
  assert.ok(Date.now() - start < 5000);
});
