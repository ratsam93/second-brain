import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { beforeEach, test } from "node:test";
import worker from "../src/index.js";
import { saveGraph } from "../src/graph.js";
import { LIMITS, TABLES } from "../src/people.js";
import { check, model } from "../vps/standby.js";
import { TELEGRAM_KEY, bucket, database, initData, receipt, telegram } from "../dev/fakes.js";

const OWNER = 7, GUEST = 8, OTHER = 9, URL_ = "https://s.example";
let env, tg, number, asked;
const sql = (text, ...values) => env.DB.sqlite.prepare(text).all(...values);

beforeEach(() => {
  asked = [];
  env = { DB: database(), TELEGRAM_BOT_TOKEN: "t", WEBHOOK_SECRET: "h", PC_KEY: "pc", MCP_KEY: "mcp", VPS_KEY: "v", OWNER_ID: "7",
    TEST_TELEGRAM_KEY: TELEGRAM_KEY, FILES: bucket(),
    AI: { run: async (name, given) => { asked.push(name); return given.audio ? { text: "which cafe is good?" } : { response: "Good [1]" }; } } };
  tg = telegram();
  globalThis.fetch = tg.fetch;
  number = 100;
  const log = console.log;
  console.log = () => {};
  return () => { console.log = log; };
});

async function update(body, where = env) {
  const later = [], before = tg.calls.length;
  const response = await worker.fetch(new Request(`${URL_}/telegram`, { method: "POST",
    headers: { "x-telegram-bot-api-secret-token": "h" }, body: JSON.stringify(body) }), where, { waitUntil: (p) => later.push(p) });
  await Promise.all(later);
  const text = await response.text();
  return { status: response.status, ...(text.startsWith("{") ? JSON.parse(text) : receipt(where.DB, tg, before) ?? { text }) };
}
const send = (chat, message, type = "message") => update({ [type]: { message_id: ++number, chat: { id: chat },
  ...(typeof message === "string" ? { text: message } : message) } });
const press = (from, data) => update({ callback_query: { id: "c", from: { id: from }, data,
  message: { message_id: 5, chat: { id: from } } } });
const call = async (path, key, body, headers = {}) => worker.fetch(new Request(`${URL_}${path}`, {
  method: body ? "POST" : "GET", headers: { authorization: `Bearer ${key}`, ...headers }, body: body && JSON.stringify(body) }), env, {});
const last = (method = "sendMessage") => tg.calls.filter((c) => c.method === method).at(-1);

const invite = async () => (await send(OWNER, "/invite Ravi")).text.match(/https:\/\/t\.me\/brain_bot\?start=([\w-]{32})$/)[1];
async function join(id = GUEST) {
  await send(id, `/start ${await invite()}`);
  await press(id, "agree");
}
const claudeKey = async () => {
  const key = "c".repeat(43);
  sql("UPDATE people SET mcp_key_hash = ?", createHash("sha256").update(key).digest("hex"));
  return key;
};
const keyFor = async (id, command) => (await send(id, command)).text.match(/^(?:SERVER_KEY=)?([\w-]{43})$/m)[1];
const note = (path, extra) => ({ topics: [{ name: "Cafe" }], notes: [{ path, title: "Cafe", topics: ["Cafe"], ...extra }] });
const now = new Date().toISOString();

test("a stranger is ignored, and an invitation works once, for the first who opens it, for 24 hours", async () => {
  assert.equal((await send(GUEST, "hello")).text, "ok");
  assert.equal((await send(GUEST, `/start ${"x".repeat(32)}`)).text, "ok");
  await press(GUEST, "agree");
  assert.equal(last("sendMessage"), undefined);
  assert.equal((await send(OWNER, "/invite")).text, "Please add a name, such as: /invite Ravi");

  const code = await invite();
  assert.ok(!JSON.stringify(sql("SELECT * FROM invites")).includes(code), "only its hash is stored");
  assert.equal((await send(-GUEST, `/start ${code}`)).text, "ok", "a group cannot join");
  const notice = await send(GUEST, `/start ${code}`);
  assert.match(notice.text, /^Hello Ravi\.[^]*technically read all of it[^]*Telegram and Cloudflare[^]*speech model[^]*your own Claude/);
  assert.equal(notice.reply_markup.inline_keyboard[0][0].callback_data, "agree");
  assert.equal((await send(OTHER, `/start ${code}`)).text, "ok", "someone else opened it first");
  assert.equal((await send(GUEST, "before agreeing")).text, "ok");
  assert.equal(sql("SELECT * FROM items").length + sql("SELECT * FROM people").length, 0);
  await press(OTHER, "agree");
  assert.equal(sql("SELECT * FROM people").length, 0);
  await press(GUEST, "agree");
  assert.deepEqual(sql("SELECT user_id, name, status FROM people").map((p) => ({ ...p })), [{ user_id: "8", name: "Ravi", status: "active" }]);
  assert.match(last().text, /^Welcome, Ravi\.[^]*\/connect/);
  assert.equal((await send(OTHER, `/start ${code}`)).text, "ok");
  assert.match((await send(GUEST, "an idea")).text, /^Saved/);

  const old = await invite();
  await send(OTHER, `/start ${old}`);
  sql("UPDATE invites SET expires_at = '2020-01-01T00:00:00Z'");
  await press(OTHER, "agree");
  assert.match(last("answerCallbackQuery").text, /no longer valid/);
  assert.equal((await send(OTHER, `/start ${old}`)).text, "ok");
  assert.equal(sql("SELECT * FROM people").length, 1);
});

test("without guests the owner costs no more database calls, and nothing new is sent", async () => {
  const seen = [], { prepare } = env.DB;
  env.DB.prepare = (text) => { seen.push(text); return prepare(text); };
  await send(OWNER, "an idea");
  await send(OWNER, "?cafe");
  await call("/pc/items", "pc");
  assert.deepEqual(seen.filter((s) => /\b(people|invites)\b(?!')/.test(s.replace(/--.*/g, ""))), []);
  tg.calls.length = 0;
  await worker.scheduled({ cron: "17 * * * *" }, env);
  assert.deepEqual(tg.calls.filter((c) => c.method === "sendMessage" && c.chat_id !== "7"), []);
});

test("keys are shown once, stored as hashes, replaced by a new one, and open only the guest's own data", async () => {
  await join();
  await send(OWNER, "owner's idea");
  await send(GUEST, "guest's idea");
  const first = await keyFor(GUEST, "/connect"), key = await keyFor(GUEST, "/connect"), mcp = await keyFor(GUEST, "/claude");
  assert.ok(![first, key, mcp].some((k) => JSON.stringify(sql("SELECT * FROM people")).includes(k)));
  const items = async (k) => (await (await call("/pc/items", k)).json()).items.map((i) => i.typed);
  assert.deepEqual([await items("pc"), await items(key)], [["owner's idea"], ["guest's idea"]]);
  for (const wrong of [first, mcp, "mcp", ""]) assert.equal((await call("/pc/items", wrong)).status, 403);
  for (const [path, body] of [["connect", {}], ["health"], ["think", { prompt: "x" }], ["import", { items: [] }],
    ["restore", { table: "items", rows: [] }], ["new-route"]]) {
    const refused = await call(`/pc/${path}`, key, body);
    assert.deepEqual([refused.status, (await refused.json()).error], [403, "Only the owner of this server can do that."], path);
  }
  assert.equal(tg.calls.some((c) => c.method === "setWebhook"), false);

  await call("/pc/graph", key, note("guest.md"));
  await call("/pc/graph", "pc", note("owner.md"));
  const search = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search", arguments: {} } };
  const paths = async (k) => JSON.parse((await (await call("/mcp", k, search)).json()).result.content[0].text).rows.map((r) => r.path);
  assert.deepEqual([await paths("mcp"), await paths(mcp)], [["owner.md"], ["guest.md"]]);
  for (const wrong of [key, "pc", "x"]) assert.equal((await call("/mcp", wrong, search)).status, 401);
  const app = (id) => worker.fetch(new Request(`${URL_}/app/api/search`, { method: "POST", body: "{}",
    headers: { authorization: `tma ${initData({ id })}` } }), env, {});
  assert.deepEqual((await (await app(GUEST)).json()).rows.map((r) => r.path), ["guest.md"]);
  assert.equal((await app(OTHER)).status, 403);
});

test("another person's many notes do not push yours out of an answer", async () => {
  await join();
  await saveGraph(env.DB, "8", { notes: Array.from({ length: 40 }, (_, i) => ({ path: `${i}.md`, title: "zebra zebra", body: "zebra" })) }, now);
  await saveGraph(env.DB, "7", { notes: [{ path: "mine.md", title: "Animals", body: `long ago I saw one zebra ${"and more words ".repeat(50)}` }] }, now);
  await send(OWNER, "?zebra");
  assert.match(last().text, /mine\.md/);
});

test("a guest's question is answered by Cloudflare alone, and the owner's server never sees it", async () => {
  await join();
  await saveGraph(env.DB, "8", note("guest.md"), now);
  const urls = [];
  env.VPS_URL = "https://vps.example";
  env.GROQ_API_KEY = "g";
  env.AI = { run: async () => { throw new Error("down"); } };
  globalThis.fetch = (url, options) => { urls.push(String(url)); return tg.fetch(String(url), options); };
  await send(GUEST, "?cafe");
  assert.match(last().text, /guest\.md/);
  assert.equal(last().chat_id, "8");
  assert.ok(urls.every((u) => u.startsWith("https://api.telegram.org/")));
});

test("the daily limits hold, a message sent twice counts once, and private always works", async () => {
  await join();
  const today = () => sql("UPDATE people SET messages = ?, questions = ?, speech = ?", LIMITS.messages - 1, LIMITS.questions - 1, LIMITS.speech - 5);
  await send(GUEST, "first");
  today();
  const twice = { message_id: 900, text: "the last one" };
  assert.match((await send(GUEST, twice)).text, /^Saved/);
  assert.equal((await send(GUEST, twice)).text, "ok");
  assert.match((await send(GUEST, "one more")).text, /today's limit of 200 messages, so this was not saved/);
  assert.equal(sql("SELECT * FROM items WHERE typed = 'one more'").length, 0);
  assert.equal((await send(GUEST, { message_id: 900, text: "private the last one" }, "edited_message")).text, "Updated.");
  assert.match((await send(OWNER, "the owner has no limit")).text, /^Saved/);

  today();
  sql("UPDATE people SET messages = 0");
  await saveGraph(env.DB, "8", note("guest.md"), now);
  await send(GUEST, "?cafe");
  assert.match(last().text, /Good/);
  const many = asked.length;
  assert.match((await send(GUEST, "which cafe?")).text, /limit of 30 questions/);
  const key = await keyFor(GUEST, "/connect");
  assert.match((await (await call("/pc/ask", key, { question: "cafe" })).json()).answer, /limit of 30 questions/);
  assert.equal(asked.length, many);

  const voice = (duration, file_size = 9) => ({ voice: { file_id: "v", duration, file_size } });
  await send(GUEST, voice(6));
  assert.match(last().text, /^Saved your audio\. Today's 10 minutes of speech are used up/);
  assert.equal(asked.length, many);
  sql("UPDATE people SET day = '2020-01-01'");
  await send(GUEST, voice(6));
  assert.match(last().text, /^I heard: "which cafe is good\?"/);
  assert.deepEqual({ ...sql("SELECT messages, questions, speech FROM people")[0] }, { messages: 1, questions: 1, speech: 6 });

  // The sender says how long a recording is, so its size counts too.
  await send(GUEST, voice(0, 400_000));
  assert.equal(sql("SELECT speech FROM people")[0].speech, 106);
  const heard = asked.length;
  await send(GUEST, voice(5, 900_000));
  await send(GUEST, { voice: { file_id: "v", duration: 5 } });
  assert.equal(asked.length, heard);
});

test("only something that was saved can be made private beyond the limit", async () => {
  await join();
  const key = await keyFor(GUEST, "/connect");
  await call("/pc/cards", key, { cards: [{ path: "a.md", title: "A" }] });
  const card = 1000 + tg.calls.length;
  await send(GUEST, { message_id: 901, text: "it is veg", reply_to_message: { message_id: card } });
  assert.equal(sql("SELECT * FROM commands").length, 1);
  sql("UPDATE people SET messages = ?", LIMITS.messages);
  assert.match((await send(GUEST, "private never saved", "edited_message")).text, /limit of 200 messages/);
  assert.equal(sql("SELECT * FROM items").length, 0);
  await send(GUEST, { message_id: 901, text: "private it is veg", reply_to_message: { message_id: card } }, "edited_message");
  assert.equal(sql("SELECT * FROM commands").length, 0);
});

test("what a guest sends to the model stays small, whatever their PC says", async () => {
  await join();
  const key = await keyFor(GUEST, "/connect"), prompts = [], long = "cafe ".repeat(40_000);
  env.AI = { run: async (_, { messages }) => { prompts.push(messages[0].content); return { response: "Good [1]" }; } };
  const name = (i) => `cafe ${i} ${"x".repeat(5000)}`;
  await saveGraph(env.DB, "8", {
    topics: Array.from({ length: 400 }, (_, i) => ({ name: name(i), names: [`cafe${i}`], about: long.slice(0, 500) })),
    notes: Array.from({ length: 6 }, (_, i) => ({ path: `${i}.md`, title: `Cafe ${long}`, summary: long, body: long, city: `c${i}${long}`, topics: ["cafe0"] })),
    links: Array.from({ length: 100 }, (_, i) => ({ from: name(0), rel: "near", to: name(i + 1), note: "0.md" })) }, now);
  await send(GUEST, "?tell me of cafe0");
  await call("/pc/ask", key, { question: `tell me of cafe0 ${long}`, previous: { question: long, answer: long, notes: ["0.md"] } });
  assert.equal(prompts.length, 4);
  assert.ok(Math.max(...prompts.map((p) => p.length)) < 50_000, String(prompts.map((p) => p.length)));
  assert.ok(prompts.every((p) => /Question: tell me of cafe0/.test(p)));
  // Nothing is cut for the owner.
  await saveGraph(env.DB, "7", note("owner.md", { summary: `cafe ${"y".repeat(3000)} end` }), now);
  await send(OWNER, "?tell me of cafe");
  assert.match(prompts.at(-1), /y end/);
});

test("what a guest's PC may write has a limit for each day and in all, and forgetting always works", async () => {
  await join();
  const key = await keyFor(GUEST, "/connect"), used = () => ({ ...sql("SELECT calls, written FROM people")[0] });
  const many = (n, from = 0) => ({ notes: Array.from({ length: n }, (_, i) => ({ path: `${from + i}.md`, title: "N", body: "b" })) });
  assert.equal((await call("/pc/graph", key, many(3000))).status, 413, "too much at once");
  assert.equal((await call("/pc/graph", key, { notes: [], x: "x".repeat(1_100_000) })).status, 413);
  assert.equal(sql("SELECT COUNT(*) AS n FROM notes")[0].n, 0);
  let stored = 0;
  while ((await call("/pc/graph", key, many(1500, stored))).status === 200) stored += 1500;
  assert.ok(stored >= 4500 && stored <= 6000, String(stored));
  // Refused before Claude is asked anything, and also with nothing in it, so that the PC does not blame the notes.
  for (const [path, body] of [["graph", { notes: [] }], ["graph?for=[]"], ["cards", { cards: [{ path: "1.md" }] }]]) {
    const refused = await call(`/pc/${path}`, key, body);
    assert.deepEqual([refused.status, /tomorrow/.test((await refused.json()).error)], [429, true], path);
  }
  assert.equal((await call("/pc/graph", key, { notes: [{ path: "1.md", title: "Private" }], forget: ["1.md"] })).status, 200);
  assert.equal(sql("SELECT * FROM notes WHERE path = '1.md'").length, 0);
  assert.equal((await call("/pc/items", key)).status, 200);

  sql("UPDATE people SET day = ''");
  sql(`INSERT INTO notes (user_id, path, title, saved) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 6000)
    SELECT '8', 'more' || i, 'x', '' FROM n LIMIT (SELECT 5000 - COUNT(*) FROM notes)`);
  assert.equal((await call("/pc/graph", key, many(1, 90_000))).status, 413);
  assert.equal((await call("/pc/graph", key, many(1, 2))).status, 200, "one that is there already can change");

  sql("UPDATE people SET calls = ?, day = ?", LIMITS.calls, sql("SELECT day FROM people")[0].day);
  const search = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search", arguments: {} } }, mcp = await claudeKey();
  assert.equal((await call("/pc/items", key)).status, 429);
  assert.equal((await call("/mcp", mcp, search)).status, 429);
  const app = await worker.fetch(new Request(`${URL_}/app/api/search`, { method: "POST", body: "{}",
    headers: { authorization: `tma ${initData({ id: GUEST })}` } }), env, {});
  assert.deepEqual([app.status, /midnight/.test((await app.json()).error)], [429, true]);
  tg.calls.length = 0;
  assert.match((await send(GUEST, "/export")).text, /midnight/);
  assert.equal(last("sendDocument"), undefined);
  assert.match((await send(GUEST, "/deleteme")).text, /for good/);
  assert.equal(used().calls, LIMITS.calls);
  assert.equal((await call("/pc/items", "pc")).status, 200, "the owner has no limit");
  assert.equal((await call("/pc/graph", "pc", many(3000))).status, 200);
});

test("a guest's PC sends one message at a time", async () => {
  await join();
  const key = await keyFor(GUEST, "/connect");
  tg.calls.length = 0;
  await call("/pc/message", key, { text: "word ".repeat(80_000) });
  assert.equal(tg.calls.length, 1);
});

test("someone who was removed cannot come back with a link from before", async () => {
  const [lost, other] = [await invite(), (await send(OWNER, "/invite Ravi K")).text.split("start=")[1]];
  await join();
  assert.equal((await send(GUEST + 2, `/start ${lost}`)).text, "ok", "a new link for the same name replaces the older one");
  await press(OWNER, `person:sure:${GUEST}`);
  assert.match(last().text, /links[^]*no longer work/);
  for (const code of [lost, other]) assert.equal((await send(GUEST, `/start ${code}`)).text, "ok");
  await press(GUEST, "agree");
  assert.equal(sql("SELECT * FROM people WHERE status = 'active'").length, 0);
  // Who leaves by themselves does not take away what the owner sent to others.
  await join();
  const kept = (await send(OWNER, "/invite Eve")).text.split("start=")[1];
  await press(GUEST, "me:sure");
  assert.match((await send(OTHER, `/start ${kept}`)).text, /^Hello Eve/);
});

test("the notice says what the owner's own server gets, if there is one, and that private recordings are heard too", async () => {
  const notice = async (id) => (await send(id, `/start ${await invite()}`)).text;
  assert.doesNotMatch(await notice(GUEST), /second server/);
  env.VPS_URL = "https://vps.example";
  const text = await notice(OTHER);
  assert.match(text, /second server[^]*Telegram number[^]*even if you say "private"/);
  assert.ok(text.length < 4096);
});

test("an export holds every table and column of one person, and no key", async () => {
  // Every table with someone's data is known, with all its columns.
  const tables = sql("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'notes_fts%'").map((t) => t.name);
  assert.deepEqual(tables.filter((t) => !["migrations", "people", "invites", "gone_files"].includes(t)).sort(), Object.keys(TABLES).sort());
  for (const [table, [, columns]] of Object.entries(TABLES)) {
    assert.deepEqual(columns.split(" ").sort(),
      sql(`SELECT name FROM pragma_table_info('${table}') WHERE name <> 'user_id'`).map((c) => c.name).sort(), table);
  }
  await join();
  await send(OWNER, "owner's idea");
  await send(GUEST, 'guest\'s "idea" चश्मा');
  await saveGraph(env.DB, "7", note("owner.md"), now);
  await saveGraph(env.DB, "8", { notes: Array.from({ length: 6 }, (_, i) => ({ path: `guest${i}.md`, title: "G", body: "é".repeat(150_000) })) }, now);
  const key = await keyFor(GUEST, "/connect");
  assert.equal((await send(GUEST, "/export")).text, "ok");
  const sent = last("sendDocument");
  assert.deepEqual([sent.chat_id, /^second-brain-.*\.json$/.test(sent.document.name)], ["8", true]);
  const data = JSON.parse(sent.document.text);
  assert.deepEqual(data.items.map((i) => i.typed), ['guest\'s "idea" चश्मा']);
  assert.deepEqual(data.notes.map((n) => [n.path, n.body.length]), Array.from({ length: 6 }, (_, i) => [`guest${i}.md`, 150_000]));
  assert.equal(data.profile[0].name, "Ravi");
  assert.doesNotMatch(sent.document.text, new RegExp(`owner|hash|${key}`));
});

test("a guest's rules, questions, joined words and photos are their own, and no free AI looks at them", async () => {
  await join();
  const key = await keyFor(GUEST, "/connect");
  const as = async (who, path, body) => (await call(path, who, body)).json();
  const of = (id) => sql("SELECT * FROM items WHERE user_id = ? ORDER BY id", String(id));
  const picture = { photo: [{ file_id: "f", file_size: 9 }], message_id: 20 };
  await send(GUEST, picture);
  await send(GUEST, { text: "near the station", reply_to_message: { message_id: 20 } });
  await send(GUEST, "always use blue");
  await send(GUEST, "always use green");
  assert.deepEqual(asked, [], "neither for the photo, nor to join, nor for the rules");
  await send(OWNER, { text: "a thought", message_id: 20 });
  await send(OWNER, { text: "of mine", reply_to_message: { message_id: 20 } });
  await send(OWNER, "remember that I am the owner");
  const [mine, theirs] = [of(OWNER)[0], of(GUEST)[0]];
  assert.deepEqual([of(OWNER)[1].about, of(GUEST)[1].about], [mine.id, theirs.id], "the same message number, each their own");

  const rules = async (who) => (await as(who, "/pc/memory")).rules.map((r) => r.text);
  assert.deepEqual([await rules("pc"), await rules(key)], [["I am the owner"], ["always use green", "always use blue"]]);
  const [owners] = (await as("pc", "/pc/memory")).rules;
  await as(key, "/pc/memory", { remove: [owners.id], edit: [{ id: owners.id, text: "changed" }] });
  await press(GUEST, `memory:forget:${owners.id}`);
  assert.deepEqual(await rules("pc"), ["I am the owner"]);

  assert.deepEqual(await as(key, "/pc/question", { item: mine.id, text: "What is it?" }), { sent: false });
  assert.deepEqual(await as("pc", "/pc/question", { item: mine.id, text: "What is it?" }), { sent: true });
  const { question_message } = of(OWNER)[0];
  await press(GUEST, `question:skip:${mine.id}`);
  await send(GUEST, { text: "my answer", reply_to_message: { message_id: question_message } });
  await press(GUEST, `split:${of(OWNER)[1].id}`);
  assert.deepEqual([of(OWNER)[0].question_status, of(OWNER)[1].about, sql("SELECT * FROM commands").length], ["open", mine.id, 0]);

  sql("UPDATE items SET status = 'done', raw = json_set(raw, '$.date', 1000)");
  assert.deepEqual(await as("pc", "/pc/expired", { ids: [theirs.id] }), { gone: [] });
  assert.ok(of(GUEST)[0].file_id);
  assert.deepEqual(await as(key, "/pc/expired", { ids: [theirs.id] }), { gone: [theirs.id] });
});

test("deleting yourself, or being removed, asks once and leaves nothing behind, and touches nobody else", async () => {
  const fill = async (id) => {
    await send(id, { photo: [{ file_id: "f", file_size: 9 }], caption: "a picture" });
    await send(id, { text: "of the old cafe", reply_to_message: { message_id: number } });
    await send(id, "remember that I like tea");
    await saveGraph(env.DB, String(id), { ...note("same.md", { items: [1], issues: [{ text: "Sure?", ask: true }] }),
      links: [{ from: "Cafe", rel: "in list", to: "Good cafes", note: "same.md" }] }, now);
    await send(id, "?cafe");
  };
  const dump = (id) => JSON.stringify([...Object.entries(TABLES).map(([t, [theirs]]) => sql(`SELECT * FROM ${t} WHERE ${theirs}`, String(id))),
    sql("SELECT f.rowid, f.* FROM notes_fts f JOIN notes n ON n.id = f.rowid WHERE n.user_id = ?", String(id))]);
  await call("/pc/connect", "pc", {});
  await join();
  await join(OTHER);
  for (const id of [OWNER, GUEST, OTHER]) await fill(id);
  const key = await keyFor(GUEST, "/connect");
  const before = [dump(OWNER), dump(OTHER)];

  assert.match((await send(GUEST, "/deleteme")).text, /for good\?/);
  await press(GUEST, "me:keep");
  await press(GUEST, `person:sure:${OTHER}`);
  assert.equal(sql("SELECT * FROM people WHERE status = 'active'").length, 2);
  await press(GUEST, "me:sure");
  assert.match(last().text, /^Everything you saved here is deleted/);
  assert.deepEqual([dump(OWNER), dump(OTHER)], before);
  assert.equal(JSON.stringify(JSON.parse(dump(GUEST)).flat()), "[]");
  assert.equal(sql("SELECT * FROM notes_fts").length, 2);
  assert.equal(env.FILES.files.size, 2);
  assert.equal((await call("/pc/items", key)).status, 403);
  assert.equal((await send(GUEST, "hello")).text, "ok");
  // A request that was still running wrote something after that.
  sql("INSERT INTO seen (user_id, pc_at) VALUES ('8', 'x')");
  await worker.scheduled({ cron: "17 * * * *" }, env);
  assert.equal(sql("SELECT * FROM people WHERE user_id = '8'").length + sql("SELECT * FROM seen WHERE user_id = '8'").length, 0);

  const list = await send(OWNER, "/people");
  assert.match(list.text, /^1\. Ravi, since [\d-]+, no PC yet$/);
  await press(OWNER, list.reply_markup.inline_keyboard[0][0].callback_data);
  assert.match(last().text, /^Remove Ravi\?/);
  assert.equal(sql("SELECT * FROM people WHERE status = 'active'").length, 1);
  await press(OWNER, `person:sure:${OWNER}`);
  assert.equal(dump(OWNER), before[0], "the owner cannot be removed");
  await press(OWNER, last().reply_markup.inline_keyboard[0][0].callback_data);
  assert.equal(JSON.stringify(JSON.parse(dump(OTHER)).flat()), "[]");
  assert.equal(dump(OWNER), before[0]);
  assert.ok(tg.calls.some((c) => c.chat_id === "9" && /has ended your access/.test(c.text)));
  assert.match((await send(OWNER, "/people")).text, /^Nobody else/);
  assert.equal((await send(GUEST, "/people")).text, "ok");
});

test("only the owner may invite, and an invitation can bring back someone who left", async () => {
  await join();
  assert.equal((await send(GUEST, "/invite Eve")).text, "Only the owner of this bot can do that.");
  assert.equal((await send(GUEST, "/people")).text, "Only the owner of this bot can do that.");
  await press(GUEST, "me:sure");
  await send(GUEST, `/start ${await invite()}`);
  await worker.scheduled({ cron: "17 * * * *" }, env);
  await press(GUEST, "agree");
  await worker.scheduled({ cron: "17 * * * *" }, env);
  assert.match((await send(GUEST, "back again")).text, /^Saved/);
  assert.match((await send(GUEST, `/start ${await invite()}`)).text, /^Send me anything[^]*\/deleteme/);
});

test("a guest hears about their own PC once, and the owner hears nothing of it", async () => {
  await join();
  await join(OTHER); // without a PC
  sql("INSERT INTO seen (user_id, pc_at) VALUES ('7', ?)", now);
  const key = await keyFor(GUEST, "/connect");
  await call("/pc/report", key, { claude: "ok", stuck: ["my secret plan"], collected: 1 });
  for (const id of [GUEST, OTHER]) await send(id, "waits");
  sql("UPDATE items SET created_at = '2026-01-01T00:00:00Z'");
  tg.calls.length = 0;
  await call("/pc/connect", "pc", {});
  for (let i = 0; i < 2; i++) await worker.scheduled({ cron: "17 * * * *" }, env);
  const told = tg.calls.filter((c) => c.method === "sendMessage");
  assert.deepEqual(told.map((c) => c.chat_id), ["8", "8"]);
  assert.match(told[0].text, /waiting for your PC: 1/);
  assert.match(told[1].text, /my secret plan/);
  sql("UPDATE items SET status = 'done'");
  await worker.scheduled({ cron: "17 * * * *" }, env);
  assert.equal(last().text, "Your PC is collecting your saved items again.");
  assert.equal(last().chat_id, "8");
});

test("the weekly review goes to each person about their own notes", async () => {
  await join();
  await saveGraph(env.DB, "7", note("a.md", { issues: [{ text: "Owner?", ask: true }] }), now);
  await saveGraph(env.DB, "8", note("a.md", { issues: [{ text: "Guest?", ask: true }] }), now);
  tg.calls.length = 0;
  await worker.scheduled({ cron: "30 4 * * SUN" }, env);
  assert.deepEqual(tg.calls.map((c) => [c.chat_id, c.text]), [["7", "Cafe\nOwner?"], ["8", "Cafe\nGuest?"]]);
  await press(GUEST, `archive:${sql("SELECT id FROM issues WHERE user_id = '7'")[0].id}`);
  assert.equal(sql("SELECT status FROM notes WHERE user_id = '7'")[0].status, "current");
});

test("while the owner's server stands in, a guest's message waits at Telegram and a stranger is ignored", async () => {
  await join();
  const vps = { ...env, DB: database(), STANDBY: true, PRIMARY_URL: URL_, PUBLIC_URL: "https://vps.example", FILES: undefined };
  vps.AI = model(vps);
  globalThis.fetch = (url, options) => (String(url).startsWith(URL_) ? worker.fetch(new Request(url, options), env, {}) : tg.fetch(String(url), options));
  await check(vps);
  const from = (chat, text) => update({ message: { message_id: ++number, chat: { id: chat }, text } }, vps);
  assert.equal((await from(GUEST, "hello")).status, 503);
  assert.equal((await from(OTHER, "hello")).status, 200);
  assert.match((await from(OWNER, "hello")).text, /^Saved/);
  assert.match((await from(OWNER, "/invite Ravi")).text, /Cloudflare is down/);
  assert.equal((await update({ callback_query: { id: "c", from: { id: GUEST }, data: "me:sure" } }, vps)).status, 200);
  assert.match(last("answerCallbackQuery").text, /Cloudflare is down/);
  assert.deepEqual(vps.DB.sqlite.prepare("SELECT user_id FROM items").all().map((i) => i.user_id), ["7"]);
  assert.equal(vps.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM people").get().n, 0);
});
