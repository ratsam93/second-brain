// Nobody sees or changes what belongs to somebody else.
//
// Three people hold look-alike data: the same titles, paths, message numbers, topics and links. Every route,
// command, button, app call and tool is used by one of them, in a world with the others' data and in one
// without it. Both must give the same, word for word, and the rows of the others must not change by a letter.
// The first test reads the source: a new route, command, button, call, tool, job or table has to be added here.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mock, test } from "node:test";
import { TELEGRAM_KEY, bucket, database, initData } from "../dev/fakes.js";
import { saveGraph } from "../src/graph.js";
import { saveItem } from "../src/store.js";
import { toItem } from "../src/message.js";
import worker from "../src/index.js";

// mark: in everything of a person that nobody else may get. word: what only they wrote about, to ask for it.
// Bina has the lowest number and never acts, because the row with the lowest number often comes first.
const OWNER = { id: 7000002, mark: "ownermark", word: "zebra", name: "Olga" };
const ANNA = { id: 7000003, mark: "annamark", word: "giraffe", name: "Anna" };
const BINA = { id: 7000001, mark: "binamark", word: "walrus", name: "Bina" };
const PEOPLE = [OWNER, ANNA, BINA];
const guests = existsSync(new URL("../migrations/0006_people.sql", import.meta.url));
const later = { skip: !guests && "needs the server's side of other people (0006_people.sql)" };

const NOW = Date.parse("2026-12-20T10:00:00Z"), EARLIER = "2026-12-20T09:00:00.000Z";
mock.timers.enable({ apis: ["Date"], now: NOW });
// The same "random" values in both worlds.
let drawn = 0;
mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++drawn).padStart(12, "0")}`);
mock.method(globalThis.crypto, "getRandomValues", (array) => {
  const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
  bytes.forEach((_, i) => { bytes[i] = (++drawn * 37 + i) % 251; });
  return array;
});
console.log = () => {};

/* What each person has */

// The numbers of no two tables meet, so an id of somebody else is never also one of your own.
const FIRST = { items: 1000, issues: 2000, asked: 3000, commands: 4000, notes: 5000, topics: 6000, edges: 7000, memory: 8000, reminders: 9000 };
// Tables without a column user_id: how the rows of one person are found. "": they belong to nobody.
const NOTES = "SELECT id FROM notes WHERE user_id = ?";
const OWNED = { mentions: `note_id IN (${NOTES})`, claims: `note_id IN (${NOTES})`, notes_fts: `rowid IN (${NOTES})`,
  gone_files: "", invites: "", migrations: "", sqlite_sequence: "", state: "" };

const CARD = 500, DIGEST = 501, OWN_CARD = 700, ANSWER = 600, QUESTION = 800, RULE = 810, REMINDER = 820; // numbers of messages in the chat
const ago = (minutes) => new Date(NOW - minutes * 60_000).toISOString();
const markOf = (said) => createHash("sha256").update(said).digest("hex"); // as cards.js marks what a card says
const sql = (db, text, ...values) => db.sqlite.prepare(text).all(...values).map((row) => ({ ...row }));
const only = (who) => `Places/Only ${who.word}.md`;

const messages = ({ id, mark, word }) => [
  { text: `a thought about lenses ${mark}` },
  { text: `https://same.example/shop ${mark}` },
  { photo: [{ file_id: `photo-${mark}`, file_size: 10 }], caption: `album ${mark}`, media_group_id: "same-album" },
  { voice: { file_id: `voice-${mark}`, duration: 5, file_size: 10 } },
  { text: `private ${mark} password` },
  { text: `? where are my lenses ${mark}` },
  { document: { file_id: `file-${mark}`, file_name: `${mark}.pdf`, mime_type: "application/pdf", file_size: 10 } },
  { text: `https://only.example/${word} ${mark}` },
  { photo: [{ file_id: `old-${mark}`, file_size: 10 }], caption: `an old photo ${mark}`, date: Date.parse("2026-12-01T10:00:00Z") / 1000 },
  { text: `it is near the station ${mark}`, reply_to_message: { message_id: 9 } },
].map((m, i) => ({ message_id: i + 1, date: Date.parse(EARLIER) / 1000, chat: { id }, from: { id }, ...m }));

async function fill(env, who, more, theirs) {
  const { DB: db } = env, user = String(who.id), { mark, word } = who, nth = PEOPLE.indexOf(who);
  const ids = [];
  drawn = 1000 * PEOPLE.indexOf(who);
  for (const message of messages(who)) ids.push(await saveItem(db, user, toItem(message), EARLIER));
  db.sqlite.prepare("UPDATE items SET status = 'done' WHERE id = ?").run(ids[1]);
  db.sqlite.prepare("UPDATE items SET status = 'collected', file_key = ? WHERE id = ?").run(`items/${ids[6]}`, ids[6]);
  // A question about the thought, and an old photo with something said about it.
  db.sqlite.prepare("UPDATE items SET question = ?, question_status = 'open', question_message = ?, asked_in = json_array(?) WHERE id = ?")
    .run(`What is it for? ${mark}`, QUESTION, QUESTION + 1, ids[0]);
  db.sqlite.prepare("UPDATE items SET status = 'done', quick = ?, file_key = ? WHERE id = ?").run(`a menu ${mark}`, `items/${ids[8]}`, ids[8]);
  db.sqlite.prepare("UPDATE items SET status = 'done', about = ? WHERE id = ?").run(ids[8], ids[9]);
  await env.FILES.put(`items/${ids[8]}`, `an old file of ${mark}`);
  await env.FILES.put(`items/${ids[6]}`, `the file of ${mark}`);

  const listed = (from, note) => ({ from, rel: "in list", to: "Marketing websites", note, since: "2026-09-01" });
  await saveGraph(db, user, {
    topics: [{ name: "Marketing websites", kind: "list", names: ["marketing sites"], about: `sites of ${mark}` },
      { name: "Spectacles", names: ["chasma", "lenses", word], about: `glasses of ${mark}` }, { name: `Topic ${word}`, about: mark },
      { name: `List ${word}`, kind: "list", about: mark }],
    notes: [
      { path: "Places/a.md", title: "Lens Corner", type: "place", city: "Jaipur", summary: `lenses ${mark}`, body: `frames ${mark}`,
        url: "https://same.example/shop", saved: "2026-11-20", topics: ["Spectacles"], items: [ids[1]],
        issues: [{ text: `an advert ${mark}` }, { text: `still open? ${mark}`, ask: true }] },
      { path: "Places/b.md", title: "Niros", type: "place", city: "Jaipur", diet: "non-veg", body: `laal maas ${mark}`, saved: "2026-10-02" },
      { path: "Learning/c.md", title: "Growth Memo", type: "learning", body: `growth ${mark}`, saved: "2026-09-01", items: [ids[0]] },
      { path: "Inbox/d.md", title: "Unread thing", type: "unread", body: mark, issue: `cannot be read ${mark}`, saved: "2026-12-01" },
      { path: only(who), title: `Only ${word}`, type: "place", city: `Town ${word}`, summary: mark, topics: [`Topic ${word}`], saved: "2026-12-02",
        body: `about ${word} ${mark}`, issues: [{ text: `only ${mark}`, ask: true }] },
      // Enough of them to fill every "the best 30" that does not ask whose they are.
      ...Array.from({ length: more }, (_, i) => ({ path: `Many/${i}.md`, title: `Lenses ${i}`, body: `lenses lenses ${mark}`, saved: "2026-08-01" }))],
    links: [listed("Growth Memo", "Learning/c.md"), listed("Neil Patel", "Learning/c.md"), listed(`Topic ${word}`, only(who))],
  }, EARLIER);
  await saveGraph(db, user, { ends: [{ from: "Neil Patel", rel: "in list", to: "Marketing websites", on: "2026-11-05",
    reason: `too basic ${mark}`, replaced_by: `Topic ${word}` }] }, ago(60 + nth)); // no two people have the same times

  const add = (table, row) => db.sqlite.prepare(`INSERT INTO ${table} (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => "?")})`)
    .run(...Object.values(row));
  const card = (message_id, pos, path, item, mark = "same", sent_at = EARLIER) => add("cards", { user_id: user, message_id, pos, path,
    items: JSON.stringify([item]), mark, sent_at });
  card(CARD, 0, "Places/a.md", ids[1]);
  card(DIGEST, 1, "Places/a.md", ids[1]);
  card(DIGEST, 2, "Learning/c.md", ids[0]);
  card(OWN_CARD + nth, 0, only(who), ids[2]);
  card(OWN_CARD + 50, 0, "Learning/c.md", ids[0], markOf("Growth Memo\nsame"), ago(10));
  add("commands", { user_id: user, kind: "correct", path: "Places/a.md", text: `it is veg ${mark}`, sent: "2026-12-20", created_at: EARLIER, message_id: 90 });
  const learnt = (text, more) => add("memory", { user_id: user, kind: "instruction", text: `${text} ${mark}`, day: "2026-12-20", created_at: EARLIER,
    updated_at: EARLIER, ...more });
  learnt("file cafes under food", { message_id: 95, shown_message: RULE });
  learnt("an older rule", { status: "gone", replaced_by: sql(db, "SELECT MAX(id) AS id FROM memory")[0].id });
  learnt("I am vegetarian", { kind: "about" });
  const remind = (text, more) => add("reminders", { user_id: user, text: `${text} ${mark}`, due: EARLIER, try_at: EARLIER, created_at: ago(2), asked_at: EARLIER, updated_at: EARLIER, ...more });
  remind("pay rent", { message_id: 96, said: "remind me to pay rent", shown_message: REMINDER, messages: ` ${REMINDER} ` });
  remind("water the plants", { repeat: '{"days":[0,1,2,3,4,5,6],"clock":"09:00"}', due: ago(-60 * 24), try_at: ago(-60 * 24) });
  remind("over", { status: "sent", messages: ` ${REMINDER + 1} ` });
  if (theirs) remind("when?", { guessed: 1, due: ago(-60 * 24), try_at: ago(-60 * 24), created_at: ago(1) });
  const filter = { list: "", name: "", type: "place", city: "", diet: "", from: "", to: "", words: theirs ? ["lenses"] : [] };
  add("asked", { user_id: user, item_id: ids[5], message_id: ANSWER, question: "all places", answer: `the answer for ${mark}`,
    notes: '["Places/a.md"]', found: '["Places/a.md"]', filter: JSON.stringify(filter), wrong: 0, created_at: new Date(NOW - 60_000).toISOString() });
  add("asked", { user_id: user, item_id: null, message_id: 0, question: "wrong one", answer: `a wrong answer for ${mark}`,
    notes: "[]", found: '["Places/a.md"]', filter: "", wrong: 1, created_at: EARLIER });
  add("seen", { user_id: user, pc_at: ago(60 + nth + (theirs ? 9000 : 0)), address: "https://s.example" });
  add("reports", { user_id: user, at: ago(60 + nth), claude: "logged_out", bad_since: ago(90 + nth), backup_at: ago(60 + nth + (theirs ? 9000 : 0)), data: JSON.stringify({ read: 1, failed: 0,
    collected: 1, connected: 1, claude: "ok", backup_error: "", downloads_failed_in_a_row: 3, claude_calls: 1, claude_seconds: 1,
    stuck: [`stuck ${mark}`], errors: [] }) });
  add("alerts", { user_id: user, problem: "backup", since: EARLIER });
  db.sqlite.prepare("UPDATE stamps SET checked_at = ?, graph_at = ? WHERE user_id = ?").run(ago(theirs ? 1 : 100), ago(60 + nth), user);
  if (theirs) only_theirs(env, who, ids, add, card, more);
}

// What the person who acts does not have. Each of these would change what happens to them, if it counted for them.
function only_theirs({ DB: db }, { id, mark, word }, ids, add, card, more) {
  const user = String(id), set = (text, ...values) => db.sqlite.prepare(text).run(...values, user);
  const item = (message_id, extra, created_at = EARLIER) => add("items", { user_id: user, ...toItem({ message_id, date: 1, chat: { id }, from: { id },
    text: mark, ...extra }), created_at, updated_at: created_at });
  item(950, {}, "2026-12-20T11:00:00.000Z");
  item(951, { text: undefined, photo: [{ file_id: `a-${mark}`, file_size: 10 }], caption: mark, media_group_id: "their-album" });
  item(952, { text: undefined, photo: [{ file_id: `b-${mark}`, file_size: 10 }], caption: `private ${mark}`, media_group_id: "same-album" });
  const command = (kind, path, text = "") => add("commands", { user_id: user, kind, path, text, sent: "2026-12-20", created_at: ago(1) });
  add("alerts", { user_id: user, problem: "downloads", since: EARLIER });
  command("forget", "Learning/c.md");
  command("retry", "Inbox/d.md");
  command("correct", "Places/a.md", "it is veg");
  card(OWN_CARD + 60, 0, "Places/b.md", ids[1], markOf("Niros\nsame"), ago(10));
  card(OWN_CARD + 61, 0, "Many/1.md", ids[4]); // both are about something private
  set("UPDATE notes SET items = ? WHERE path = 'Many/0.md' AND user_id = ?", JSON.stringify([ids[4]]));
  set("UPDATE notes SET status = 'archived', archived_at = ? WHERE path = 'Places/b.md' AND user_id = ?", EARLIER);
  set("UPDATE issues SET status = 'archived' WHERE text = ? AND user_id = ?", `only ${mark}`);
  const topic = sql(db, "SELECT topic_id AS id FROM names WHERE user_id = ? AND key = 'lenses'", user)[0].id;
  add("topics", { user_id: user, key: "jaipur", name: "Jaipur", kind: "topic", about: mark });
  add("names", { user_id: user, key: "pinkcity", name: "Pinkcity", topic_id: sql(db, "SELECT MAX(id) AS id FROM topics")[0].id });
  add("names", { user_id: user, key: `also ${word}`, name: `Also ${word}`, topic_id: topic });
  // Answers from a note that is gone, and more of them than are kept.
  for (let i = 0; i < (more > 3 ? 201 : 1); i++) {
    add("asked", { user_id: user, item_id: null, message_id: 0, question: "old", answer: mark, notes: "[]",
      found: more > 3 ? "[]" : '["Gone.md"]', filter: "", wrong: 0, created_at: EARLIER });
  }
}

/* The world around the server */

const buttonsOf = (message) => (message?.reply_markup?.inline_keyboard ?? []).flat();

// `me` acts. `others` have data too, or, in the world to compare with, have none.
async function world(me, others, { full = true, more = 3, from = FIRST, ...settings } = {}) {
  drawn = 0;
  const env = { DB: database(), FILES: bucket(), TELEGRAM_BOT_TOKEN: "t", WEBHOOK_SECRET: "h", PC_KEY: "owner-pc", MCP_KEY: "owner-mcp",
    OWNER_ID: String(OWNER.id), TEST_TELEGRAM_KEY: TELEGRAM_KEY, CHAT_MODEL: "chat", ...settings };
  const w = { env, me, sent: [], prompts: [], fetched: [], log: [], shown: [], number: 1000 };
  env.AI ??= { run: async (_, { messages: asked, audio }) => {
    if (audio) return { text: "where are my lenses?" };
    const prompt = asked[0].content;
    w.prompts.push(prompt);
    return { response: prompt.startsWith("Answer") ? "Here they are [1] [2]." : '{"topics": ["Spectacles"], "words": ["lenses"]}' };
  } };
  w.telegram = async (url, { body } = {}) => {
    w.fetched.push(String(url));
    if (!String(url).startsWith("https://api.telegram.org/")) throw new Error("nothing else can be reached");
    if (String(url).includes("/file/")) return new Response(`content of ${url}`);
    const method = String(url).split("/").pop(), call = { method };
    if (body instanceof FormData) {
      for (const [name, value] of body) call[name] = typeof value === "string" ? value : await value.text();
    } else {
      Object.assign(call, JSON.parse(body || "{}"));
    }
    w.sent.push(call);
    const message_id = ++w.number;
    w.shown.push({ message_id: call.message_id ?? message_id, chat: { id: call.chat_id }, reply_markup: call.reply_markup });
    return Response.json({ ok: true, result: { getMe: { id: 1, is_bot: true, username: "same_bot" }, getFile: { file_path: call.file_id },
      getWebhookInfo: { url: "https://s.example/telegram" }, sendMessage: { message_id }, sendDocument: { message_id } }[method] ?? {} });
  };

  globalThis.fetch = w.telegram;

  const { sqlite } = env.DB;
  for (const [table, first] of Object.entries(from)) sqlite.prepare("INSERT INTO sqlite_sequence VALUES (?, ?)").run(table, first);
  if (guests) {
    for (const p of [ANNA, BINA]) {
      sqlite.prepare("INSERT INTO people (user_id, name, status, created_at, agreed_at) VALUES (?, ?, 'active', ?, ?)")
        .run(String(p.id), p.name, EARLIER, EARLIER);
    }
  }
  // One of the others comes before, one after, because the first row that fits often wins.
  const [first, ...rest] = others;
  if (full && first) await fill(env, first, more, true);
  w.before = Object.fromEntries(sql(env.DB, "SELECT name, seq FROM sqlite_sequence").map((s) => [s.name, s.seq]));
  await fill(env, me, 3);
  if (full) for (const p of rest) await fill(env, p, more, true);

  w.fetch = async (path, { method = "GET", headers, body } = {}) => {
    const waiting = [];
    const response = await worker.fetch(new Request(`https://s.example${path}`, { method, headers,
      body: body === undefined ? undefined : JSON.stringify(body) }), env, { waitUntil: (work) => waiting.push(work) });
    const text = await response.text();
    await Promise.allSettled(waiting);
    w.log.push({ status: response.status, text });
    return { status: response.status, text, data: /^[[{]/.test(text) ? JSON.parse(text) : null };
  };
  w.pc = (route, body, key = w.pcKey) => {
    const [method, path] = route.split(" ");
    return w.fetch(path, { method, body, headers: { authorization: `Bearer ${key}` } });
  };
  w.app = (name, body = {}) => w.fetch(`/app/api/${name}`, { method: "POST", body,
    headers: { authorization: `tma ${initData({ id: me.id })}` } });
  w.mcp = (name, args = {}, method = "tools/call") => w.fetch("/mcp", { method: "POST", headers: { authorization: `Bearer ${w.mcpKey}` },
    body: { jsonrpc: "2.0", id: 1, method, params: { name, arguments: args } } });
  w.post = async (update) => {
    const done = await w.fetch("/telegram", { method: "POST", headers: { "x-telegram-bot-api-secret-token": "h" }, body: update });
    if (done.data?.method) w.shown.push({ message_id: ++w.number, chat: { id: done.data.chat_id }, reply_markup: done.data.reply_markup });
    return done;
  };
  w.say = (message, type = "message") => w.post({ [type]: { message_id: ++w.number, date: NOW / 1000, chat: { id: me.id }, from: { id: me.id },
    ...(typeof message === "string" ? { text: message } : message) } });
  w.press = (data, message = { message_id: CARD, chat: { id: me.id } }) => w.post({ callback_query: { id: "1", from: { id: me.id }, data, message } });

  // From here on both worlds draw the same values.
  drawn = 100_000;
  w.pcKey = "owner-pc";
  w.mcpKey = "owner-mcp";
  if (me !== OWNER) {
    // The keys are hashed in a way only the server knows, so they are asked for as a person would.
    const keyFrom = async (command) => {
      const before = w.sent.length;
      const { data } = await w.say(command);
      const key = [data, ...w.sent.slice(before)].map((said) => said?.text ?? "").join("\n").match(/(?<![\w-])[\w-]{43,}(?![\w-])/)?.[0];
      assert.ok(key, `${command} shows a key of at least 32 random bytes`);
      return key;
    };
    w.pcKey = await keyFrom("/connect");
    w.mcpKey = await keyFrom("/claude");
  }
  for (const name of ["sent", "prompts", "fetched", "log", "shown"]) w[name].length = 0;
  return w;
}

const tablesOf = (db) => sql(db, `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'notes_fts_*'`).map((t) => t.name);

function rowsOf(db, who) {
  return Object.fromEntries(tablesOf(db).flatMap((table) => {
    const where = sql(db, "SELECT name FROM pragma_table_info(?)", table).some((c) => c.name === "user_id") ? "user_id = ?" : OWNED[table];
    assert.notEqual(where, undefined, `say in OWNED whose the rows of the new table ${table} are`);
    return where ? [[table, JSON.stringify(sql(db, `SELECT ${table === "notes_fts" ? "rowid, " : ""}* FROM ${table} WHERE ${where} ORDER BY 1, 2`, String(who.id)))]] : [];
  }));
}
const filesOf = (w, who) => JSON.stringify([...w.env.FILES.files].filter(([, text]) => text.includes(who.mark)));

/* Everything there is to call. The names are those the source uses, see the first test. */

// `theirs`: what the others have, so that it can be asked for by name and number.
const ROUTES = {
  "GET /pc/items": (w) => w.pc("GET /pc/items?after=0"),
  "POST /pc/collected": async (w, theirs) => {
    const [mine] = sql(w.env.DB, "SELECT id, updated_at FROM items WHERE user_id = ? AND status = 'waiting'", String(w.me.id));
    await w.pc("POST /pc/collected", mine);
    for (const id of theirs.items) await w.pc("POST /pc/collected", { id, updated_at: EARLIER });
  },
  "POST /pc/done": (w, theirs) => w.pc("POST /pc/done", { ids: [...theirs.items, ...theirs.mine.items] }),
  "POST /pc/report": async (w) => {
    await w.pc("POST /pc/report", { read: 2, claude: "logged_out", stuck: [w.me.mark] });
    await w.say("/status");
  },
  "POST /pc/message": (w, theirs) => w.pc("POST /pc/message", { text: `hello ${w.me.mark}`, chat_id: theirs.people[0], user_id: theirs.people[0] }),
  "GET /pc/commands": (w) => w.pc("GET /pc/commands"),
  "POST /pc/commands": async (w, theirs) => {
    const done = (ids) => ids.map((id) => ({ id, ok: false, result: "no", items: theirs.items }));
    await w.pc("POST /pc/commands", { done: done(theirs.commands) });
    await w.app("forget", { path: "Places/b.md" });
    const { data } = await w.pc("GET /pc/commands");
    await w.pc("POST /pc/commands", { done: data.commands.map(({ id }) => ({ id, ok: true, result: "", items: theirs.items })) });
  },
  "POST /pc/cards": async (w, theirs) => {
    await w.pc("POST /pc/cards", { cards: ["Places/a.md", "Learning/c.md", ...theirs.paths].map((path) => (
    { path, title: "Lens Corner", summary: w.me.mark, items: theirs.items, warnings: [] })) });
    await w.pc("POST /pc/cards", { cards: [{ path: "Learning/c.md", title: "Growth Memo", summary: "same" }, { path: "Places/b.md", title: "Niros", summary: "same" }] });
    await w.say({ message_id: 1, text: "private after all" }, "edited_message"); // looks through all cards for private things
  },
  "GET /pc/graph": async (w) => {
    await w.pc("GET /pc/graph");
    await w.pc(`GET /pc/graph?for=${encodeURIComponent('["marketing", "websites", "chasma"]')}&own=${encodeURIComponent('["neil"]')}`);
  },
  "POST /pc/graph": async (w, theirs) => {
    await w.app("archive", { path: "Places/a.md", archived: true });
    await w.pc("POST /pc/graph", { notes: [{ path: "Places/a.md", title: "Lens Corner", items: theirs.items }, { path: "Learning/c.md", title: "Growth Memo" }] });
    await w.pc("GET /pc/graph");
    await w.app("archive", { path: "Places/a.md", archived: false });
    await w.pc("POST /pc/graph", { notes: [{ path: "Places/a.md", title: "Lens Corner", topics: ["Spectacles"], items: theirs.items, links_complete: true }],
      topics: [{ name: "Spectacles", names: ["frames"], about: `new ${w.me.mark}` }],
      links: [{ from: "Spectacles", rel: "in list", to: "Marketing websites", note: "Places/a.md" }],
      ends: [{ from: "Growth Memo", rel: "in list", to: "Marketing websites", reason: w.me.mark, on: "2026-12-20" }] });
    await w.pc("POST /pc/graph", { forget: ["Learning/c.md", ...theirs.paths], notes: [{ path: "Places/b.md", private: true }] });
    await w.pc("POST /pc/graph", { notes: [], paths: ["Places/a.md", "Many/0.md", only(w.me)] });
  },
  "POST /pc/ask": async (w, theirs) => {
    for (const question of ["where are my lenses", "show all places in Jaipur", "how many places did I save", "show all my lists",
      "all marketing websites", "what did I note about frames", "all places in pinkcity",
      ...theirs.words, ...theirs.words.map((word) => `all places in Town ${word}`)]) await w.pc("POST /pc/ask", { question });
    await w.pc("POST /pc/ask", { question: "what about it", previous: { question: "lenses", answer: "", notes: ["Places/a.md", ...theirs.paths] } });
  },
  "POST /pc/question": async (w, theirs) => {
    for (const item of [...theirs.mine.items, ...theirs.items]) await w.pc("POST /pc/question", { item, text: "Which list?", guess: "a note" });
  },
  "GET /pc/memory": (w) => w.pc("GET /pc/memory"),
  "POST /pc/memory": async (w, theirs) => {
    await w.pc("POST /pc/memory", { edit: [...theirs.memory, theirs.mine.memory[0]].map((id) => ({ id, text: `changed ${w.me.mark}` })) });
    await w.pc("POST /pc/memory", { remove: theirs.memory, add: [{ text: `new ${w.me.mark}`, kind: "about" }] });
    await w.say({ text: "for my office", reply_to_message: { message_id: QUESTION } });
    for (const item of [...theirs.items, theirs.mine.items[0]]) {
      await w.pc("POST /pc/memory", { learned: { item, text: `learned ${w.me.mark}`, replaces: [...theirs.memory, theirs.mine.memory[0]] } });
    }
  },
  "POST /pc/private": (w, theirs) => w.pc("POST /pc/private", { ids: [...theirs.items] }),
  "POST /pc/expired": (w, theirs) => w.pc("POST /pc/expired", { ids: [...theirs.items, ...theirs.mine.items] }),
  "GET /pc/asked": (w) => w.pc("GET /pc/asked"),
  "GET /pc/backup": async (w) => {
    for (const table of tablesOf(w.env.DB)) await w.pc(`GET /pc/backup?table=${table}&offset=0`);
  },
  "GET /pc/files": async (w, theirs) => {
    for (const id of [...theirs.mine.items, ...theirs.items]) await w.pc(`GET /pc/files/${id}`);
  },
  // Only for the owner.
  "POST /pc/connect": (w) => w.pc("POST /pc/connect", {}),
  "GET /pc/health": (w) => w.pc("GET /pc/health"),
  "POST /pc/think": (w) => w.pc("POST /pc/think", { prompt: "Answer" }),
  "POST /pc/import": (w, theirs) => w.pc("POST /pc/import", { items: [1, 2, 3, 77].map((message_id) => ({ ...toItem({ message_id, date: NOW / 1000,
    text: `private ${w.me.mark}`, chat: { id: w.me.id }, reply_to_message: { message_id: OWN_CARD + theirs.cards } }), created_at: EARLIER })) }),
  "POST /pc/restore": (w) => w.pc("POST /pc/restore", { table: "notes", rows: [{ id: 900000, user_id: "7000009", path: "New.md", title: "New" }] }),
};
const OWNERS = ["POST /pc/connect", "GET /pc/health", "POST /pc/think", "POST /pc/import", "POST /pc/restore"];

const PLACES = { // the other addresses of the server
  "/": (w) => w.fetch("/"),
  "/app": (w) => w.fetch("/app"),
  "/telegram": async (w, theirs) => {
    await w.say("only veg ones?");
    await w.say("a new thought");
    await w.say({ message_id: 950, text: "the number of somebody else's message" });
    await w.say({ photo: [{ file_id: `more-${w.me.mark}`, file_size: 10 }], media_group_id: "their-album" });
    await w.say({ message_id: 90, text: "it is non-veg", reply_to_message: { message_id: CARD } }, "edited_message");
    await w.say({ message_id: 1, text: "said again" });
    await w.say({ message_id: 1, text: "changed" }, "edited_message");
    await w.say({ message_id: 2, text: "private https://same.example/shop" }, "edited_message");
    await w.say("https://same.example/shop?utm_source=x");
    for (const word of theirs.words) await w.say(`https://only.example/${word}`);
    await w.say({ photo: [{ file_id: `new-${w.me.mark}`, file_size: 10 }], caption: "private", media_group_id: "same-album" });
    await w.say({ voice: { file_id: `ask-${w.me.mark}`, duration: 4, file_size: 10 } });
    await w.say("? lenses");
    await w.say("show all places in Jaipur");
    await w.say({ text: "which one is veg?", reply_to_message: { message_id: ANSWER } });
    await w.say({ text: "it is veg", reply_to_message: { message_id: CARD } });
    await w.say({ text: "2 forget", reply_to_message: { message_id: DIGEST } });
    await w.say({ message_id: 90, text: "private it is veg", reply_to_message: { message_id: CARD } }, "edited_message");
    await w.say({ text: "it is for the office", reply_to_message: { message_id: QUESTION } });
    await w.say({ text: "and for home", reply_to_message: { message_id: QUESTION + 1 } });
    await w.say({ text: "opens at nine", reply_to_message: { message_id: 9 } });
    await w.say({ text: "keep this photo", reply_to_message: { message_id: 9 } });
    await w.say({ message_id: 10, text: "it is far from the station" }, "edited_message");
    await w.say(`remember that I like tea ${w.me.mark}`);
    await w.say({ text: "forget", reply_to_message: { message_id: RULE } });
    await w.say("forget that rule");
    await w.say("tomorrow at 6"); // the answer to a "when?" that only the others were asked
    await w.say(`remind me to call Raj tomorrow at 5 ${w.me.mark}`);
    await w.say(`remind me to call Raj ${w.me.mark}`);
    await w.say("Friday at 7");
    await w.say({ text: "in 2 hours", reply_to_message: { message_id: REMINDER } });
    await w.say({ text: "done", reply_to_message: { message_id: REMINDER + 1 } });
    await w.say({ message_id: 96, text: "remind me to pay rent on Monday" }, "edited_message");
    await w.say({ message_id: 95, text: "always file cafes under drinks" }, "edited_message");
    for (let i = 0; i < PEOPLE.length; i++) {
      for (const text of ["it is veg", "forget", "is it open?"]) await w.say({ text, reply_to_message: { message_id: OWN_CARD + i } });
    }
  },
  "/mcp": async (w) => {
    await w.mcp("", {}, "initialize");
    await w.mcp("", {}, "tools/list");
  },
  "/app/api/": (w) => w.app("nothing"),
};
const COMMANDS = {
  "/status": (w) => w.say("/status"),
  "/start": async (w, theirs) => {
    for (const code of ["", " wrong", ...theirs.people.map((id) => ` ${id}`)]) await w.say(`/start${code}`);
  },
  "/help": (w) => w.say("/help"),
  "/review": (w) => w.say("/review"),
  "/memory": (w) => w.say("/memory"),
  "/reminders": (w) => w.say("/reminders"),
  "/connect": (w) => w.say("/connect"),
  "/claude": (w) => w.say("/claude"),
  "/export": (w) => w.say("/export"),
  "/deleteme": (w) => w.say("/deleteme"),
  "/invite": (w) => w.say("/invite Carla"),
  "/people": (w) => w.say("/people"),
};
const BUTTONS = {
  keep: (id) => `keep:${id}`, archive: (id) => `archive:${id}`, undo: (id) => `undo:${id}`, note: (id) => `note:${id}`,
  wrong: (id) => `wrong:${id}`, more: (id) => `more:${id}:0`, retry: () => "retry:all",
  "card:archive": () => "card:archive", "card:restore": () => "card:restore", "card:forget": () => "card:forget",
  "card:sure": () => "card:sure", "card:keep": () => "card:keep",
  "memory:undo": (id) => `memory:undo:${id}`, "memory:back": (id) => `memory:back:${id}`, "memory:forget": (id) => `memory:forget:${id}`,
  "question:answer": (id) => `question:answer:${id}`, "question:skip": (id) => `question:skip:${id}`, split: (id) => `split:${id}`,
  remind: (id) => `remind:tomorrow:${id}`,
};
const APP = {
  start: (w) => w.app("start"),
  search: async (w, theirs) => {
    for (const asked of [{}, { words: "lenses" }, { city: "Jaipur" }, { list: "Marketing websites" }, ...theirs.words.map((word) => ({ list: `List ${word}` })), { type: "place", diet: "non-veg" },
      ...theirs.words.map((words) => ({ words }))]) await w.app("search", asked);
  },
  list: async (w, theirs) => {
    for (const key of ["marketing websites", ...theirs.words.map((word) => `list ${word}`)]) await w.app("list", { key });
  },
  note: async (w, theirs) => {
    for (const path of ["Places/a.md", "Learning/c.md", ...theirs.paths]) await w.app("note", { path });
  },
  issues: (w) => w.app("issues"),
  decide: async (w, theirs) => {
    for (const id of [...theirs.issues, theirs.mine.issues[0]]) await w.app("decide", { id, archive: true });
  },
  archive: async (w, theirs) => {
    for (const path of ["Places/a.md", ...theirs.paths]) for (const archived of [true, false]) await w.app("archive", { path, archived });
  },
  forget: async (w, theirs) => {
    for (const path of ["Places/a.md", ...theirs.paths]) await w.app("forget", { path });
  },
  correct: async (w, theirs) => {
    for (const path of ["Places/a.md", ...theirs.paths]) await w.app("correct", { path, words: "it is veg" });
  },
};
const TOOLS = {
  search: async (w, theirs) => {
    for (const asked of [{}, { words: "lenses" }, { list: "marketing sites" }, ...theirs.words.map((words) => ({ words }))]) await w.mcp("search", asked);
  },
  get_note: async (w, theirs) => {
    for (const path of ["Places/a.md", ...theirs.paths]) await w.mcp("get_note", { path });
  },
  list_with_history: async (w, theirs) => {
    for (const list of ["", "marketing sites", ...theirs.words.map((word) => `List ${word}`)]) await w.mcp("list_with_history", { list });
  },
  open_issues: (w) => w.mcp("open_issues"),
};
const JOBS = Object.fromEntries(["17 * * * *", "30 4 * * SUN", "* * * * *"].map((cron) => [cron, async (w) => {
  await worker.scheduled({ cron }, w.env, { waitUntil: () => {} });
}]));

const wrap = (kind, table) => Object.entries(table).map(([name, run]) => ({ name: `${kind} ${name}`, run }));
const STEPS = [...wrap("route", ROUTES), ...wrap("address", PLACES), ...wrap("command", COMMANDS), ...wrap("app call", APP), ...wrap("tool", TOOLS),
  ...Object.entries(BUTTONS).map(([verb, data]) => ({ name: `button ${verb}`, run: async (w, theirs) => {
    const { issues, items, asked, memory, reminders } = theirs.mine;
    for (const id of [...issues, ...items, ...asked, ...memory, ...reminders]) await w.press(data(id), { message_id: verb === "card:restore" ? DIGEST : CARD, chat: { id: w.me.id } });
  } }))];

// Every button that was shown is pressed too, and those that this shows. It finds buttons with names not known here.
const pressed = new Set();
const TWO = ["card", "memory", "question"]; // of these the second word counts too
const verbOf = (data) => data.split(":").slice(0, TWO.includes(data.split(":")[0]) ? 2 : 1).join(":");
async function pressAll(w) {
  const done = new Set();
  for (let i = 0; i < w.shown.length && done.size < 60; i++) {
    for (const { callback_data: data } of buttonsOf(w.shown[i])) {
      if (!data || done.has(`${data} ${w.shown[i].message_id}`)) continue;
      done.add(`${data} ${w.shown[i].message_id}`);
      pressed.add(data);
      await w.press(data, w.shown[i]);
    }
  }
}

/* The checks */

// Nothing that went to a person holds anything of another one, and no prompt mixes two people.
function keptApart(w, others, step) {
  const holds = (value, who) => JSON.stringify(value).includes(who.mark);
  for (const p of others) {
    assert.ok(!holds(w.log, p), `${step}: an answer to ${w.me.name} holds something of ${p.name}`);
    assert.ok(!w.sent.some((call) => String(call.chat_id) === String(p.id)), `${step}: ${p.name} got a message`);
    assert.ok(!holds(w.sent, p) && !holds(w.prompts, p), `${step}: a message or a prompt holds something of ${p.name}`);
  }
}

function theirsOf(w, others) {
  const ids = (table, who) => sql(w.env.DB, `SELECT id FROM ${table} WHERE user_id = ? ORDER BY id`, String(who.id)).map((r) => r.id);
  const all = (table) => others.flatMap((p) => ids(table, p));
  return { reminders: all("reminders"), memory: all("memory"), items: all("items"), issues: all("issues"), asked: all("asked"), commands: all("commands"), paths: others.map(only),
    words: others.map((p) => p.word), people: others.map((p) => p.id), cards: PEOPLE.indexOf(others[0]),
    mine: { items: ids("items", w.me), issues: ids("issues", w.me), asked: ids("asked", w.me), memory: ids("memory", w.me), reminders: ids("reminders", w.me) } };
}

async function compare(me, { name, run }, { more } = {}) {
  const others = PEOPLE.filter((p) => p !== me);
  const together = await world(me, others, { more });
  const theirs = theirsOf(together, others);
  const before = others.map((p) => [rowsOf(together.env.DB, p), filesOf(together, p)]);
  const alone = await world(me, others, { full: false, from: together.before });
  for (const { name: table, seq } of sql(together.env.DB, "SELECT name, seq FROM sqlite_sequence")) {
    alone.env.DB.sqlite.prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = ?").run(seq, table);
  }
  const start = drawn, whole = () => JSON.stringify(PEOPLE.map((p) => rowsOf(together.env.DB, p)));
  const untouched = whole();
  const results = [];
  for (const w of [together, alone]) {
    // Each world has its own stand-in for Telegram.
    globalThis.fetch = w.telegram;
    drawn = start;
    await run(w, theirs);
    if (!(me === OWNER && name === "command /people")) await pressAll(w); // there the owner may remove the others
    results.push(JSON.parse(JSON.stringify({ log: w.log, sent: w.sent, prompts: w.prompts, own: rowsOf(w.env.DB, me) })));
  }
  assert.deepEqual(others.map((p) => [rowsOf(together.env.DB, p), filesOf(together, p)]), before, `${name}: the others' data changed`);
  if (!(me === OWNER && name === "command /people")) {
    keptApart(together, others, name);
    assert.deepEqual(results[0], results[1], `${name}: it makes a difference that others have data`);
  }
  return { w: together, changed: whole() !== untouched };
}

/* 1. Nothing is left out */

const SOURCE = new URL("../src/", import.meta.url);
const source = () => readdirSync(SOURCE).filter((f) => f.endsWith(".js") && f !== "page.js")
  .map((f) => readFileSync(new URL(f, SOURCE), "utf8").replaceAll("\r\n", "\n").replace(/^\s*\/\/.*$/gm, "")).join("\n");

// Every name by which the source tells requests apart.
function named(text) {
  const all = (pattern) => [...new Set([...text.matchAll(pattern)].map((m) => m[1] ?? m[2]))].sort();
  // Also those in a pattern such as /^\/(one|two) /.
  const slashed = [...new Set([...all(/["'`](\/[a-z][\w/]*)\s*["'`]|\/\^\\(\/[a-z]+)/g).filter((p) => !p.startsWith("/pc/")),
    ...[...text.matchAll(/\/\^\\\/\(([a-z|]+)\)/g)].flatMap((m) => m[1].split("|").map((name) => `/${name}`))])].sort();
  const body = text.match(/\nconst calls = \{\n([^]*?)\n\};/)?.[1] ?? "";
  return {
    routes: [...new Set(all(/["'`]((?:GET|POST|PUT|PATCH|DELETE) \/pc\/[^"'`]+)["'`]/g).map((route) => route.replace(/\/$/, ""))
      .concat([...text.matchAll(/\/\^(GET|POST|PUT|PATCH|DELETE) \\\/pc\\\/(\w+)/g)].map((m) => `${m[1]} /pc/${m[2]}`)))].sort(),
    slashed,
    buttons: [...new Set([...text.matchAll(/callback_data: ["'`]([a-z]+)(?::([a-z]+))?/g)]
      .map((m) => (TWO.includes(m[1]) ? `${m[1]}:${m[2]}` : m[1])))].sort(),
    app: [...body.matchAll(/^ {2}(?:async )?(\w+)[(:]/gm)].map((m) => m[1]).sort(),
  };
}

test("every route, command, button, app call, tool and job is covered here", async () => {
  const found = named(source());
  assert.deepEqual(found.routes, Object.keys(ROUTES).sort());
  const known = [...Object.keys(PLACES), ...Object.keys(COMMANDS)];
  assert.deepEqual(found.slashed.filter((name) => !known.includes(name)), [], "a new command or address");
  for (const name of ["/telegram", "/app", "/mcp", ...Object.keys(COMMANDS)]) assert.ok(found.slashed.includes(name), name);
  assert.deepEqual(found.app, Object.keys(APP).sort());
  // Buttons with other names are found by pressing all that are shown, see the last test.
  assert.deepEqual(Object.keys(BUTTONS).filter((b) => !found.buttons.includes(b)), [], "a button that is gone");
  const w = await world(OWNER, [], {});
  assert.deepEqual((await w.mcp("", {}, "tools/list")).data.result.tools.map((t) => t.name).sort(), Object.keys(TOOLS).sort());
  const settings = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  assert.deepEqual(JSON.parse(settings.match(/"crons": (\[[^\]]*\])/)[1]), Object.keys(JOBS));
  rowsOf(w.env.DB, OWNER); // fails for a table that nobody owns
});

test("and a new one would be noticed", () => {
  const { routes, slashed, buttons, app } = named(`
    if (route === "DELETE /pc/new") x();
    route.match(/^GET \\/pc\\/other\\/(\\d+)$/);
    if (command === "/fresh") y(); if (/^\\/later (.*)/.test(text)) z(); typed.match(/^\\/(ban|kick)(?: x)?$/i);
    const b = { callback_data: \`evict:\${id}\` };\nconst calls = {\n  start: 1,\n  async leak(db) {\n  },\n};`);
  assert.deepEqual({ routes, slashed, buttons, app }, { routes: ["DELETE /pc/new", "GET /pc/other"], slashed: ["/ban", "/fresh", "/kick", "/later"],
    buttons: ["evict"], app: ["leak", "start"] });
});

/* 2. Everything, by the owner and by a guest */

// Where a person's own data has to appear. Otherwise "nothing of the others" would prove nothing.
const SHOWS = ["route GET /pc/items", "route GET /pc/commands", "route GET /pc/graph", "route POST /pc/ask", "route GET /pc/asked",
  "route GET /pc/backup", "route GET /pc/files", "route POST /pc/question", "route GET /pc/memory", "route POST /pc/memory", "command /memory", "command /reminders", "route POST /pc/cards", "address /telegram", "command /review", "app call search", "app call list",
  "app call note", "app call issues", "tool search", "tool get_note", "tool list_with_history", "tool open_issues"];

for (const me of [OWNER, ANNA]) {
  const role = me === OWNER ? "the owner" : "a guest", options = me === OWNER ? {} : later;
  test(`what ${role} does leaves everybody else alone`, options, async (t) => {
    for (const step of STEPS) {
      await t.test(step.name, async () => {
        const { w, changed } = await compare(me, step);
        if (me !== OWNER && OWNERS.includes(step.name.replace("route ", ""))) {
          assert.deepEqual([w.log.map((l) => l.status), w.sent, changed], [[403], [], false], "only for the owner");
          return;
        }
        assert.ok(w.log.every((l) => l.status < 500), JSON.stringify(w.log.filter((l) => l.status >= 500)));
        if (/^(route|app call|tool)/.test(step.name)) assert.ok(w.log.some((l) => l.status === 200), "it works for oneself");
        if (SHOWS.includes(step.name)) assert.ok(JSON.stringify([w.log, w.sent]).includes(me.mark), "it shows one's own");
      });
    }
  });

  test(`the numbers of somebody else do nothing for ${role}`, options, async () => {
    const others = PEOPLE.filter((p) => p !== me);
    const w = await world(me, others);
    const theirs = theirsOf(w, others);
    const state = () => PEOPLE.map((p) => rowsOf(w.env.DB, p));
    const before = state(), marks = others.map((p) => OWN_CARD + PEOPLE.indexOf(p));
    const verbs = named(source()).buttons.sort((a, b) => Object.hasOwn(BUTTONS, b) - Object.hasOwn(BUTTONS, a));
    for (const verb of verbs) {
      if (verb === "retry") continue; // it carries no number
      if (verb.startsWith("card:")) {
        for (const message_id of marks) await w.press(verb, { message_id, chat: { id: me.id } });
        continue;
      }
      // The owner may remove a person by their number, so these are only for guests.
      for (const id of [...theirs.issues, ...theirs.items, ...theirs.asked, ...theirs.commands, ...theirs.memory, ...theirs.reminders, ...(me === OWNER ? [] : theirs.people)]) {
        for (const data of [`${verb}:${id}`, `${verb}:${id}:0`, `${verb}:yes:${id}`, `${verb}:sure:${id}`,
          ...(verb === "remind" ? ["done", "hour", "evening", "tomorrow", "cancel", "drop"].map((what) => `remind:${what}:${id}`) : [])]) await w.press(data);
      }
      if (Object.hasOwn(BUTTONS, verb)) assert.ok(!w.sent.some((c) => c.method === "sendMessage"), `${verb} has nothing to say about them`);
    }
    // A button of one's own may be among them once it has no number, such as "delete my data".
    const victims = (all) => PEOPLE.flatMap((p, i) => (me !== OWNER && p === me ? [] : [all[i]]));
    assert.deepEqual(victims(state()), victims(before));
    keptApart(w, others, "buttons with numbers of somebody else");
  });
}

test("the jobs do the same for each person, whatever the others have", later, async () => {
  for (const [cron, run] of Object.entries(JOBS)) for (const me of [OWNER, ANNA]) {
    const others = PEOPLE.filter((p) => p !== me), results = [];
    for (const full of [true, false]) {
      const w = await world(me, others, { full, VPS_URL: "https://vps.example" });
      const before = others.map((p) => rowsOf(w.env.DB, p).alerts);
      await run(w);
      // Without a PC the guests are not looked at, so only the owner's job could have changed this.
      if (me === OWNER) assert.deepEqual(others.map((p) => rowsOf(w.env.DB, p).alerts), before);
      const { seen, stamps, reports, alerts } = rowsOf(w.env.DB, me);
      results.push([w.sent.filter((c) => String(c.chat_id) === String(me.id)), seen, stamps, reports, alerts]);
    }
    assert.ok(results[0][0].length, `${cron}: ${me.name} hears from it`);
    // The numbers of rows differ here, and the messages with them.
    const plain = (result) => JSON.parse(JSON.stringify(result).replace(/((?:keep|archive|remind:[a-z]+):)\d+/g, "$1"));
    assert.deepEqual(plain(results[0]), plain(results[1]), `${cron}: ${me.name}`);
  }
});

test("the jobs tell each person only about their own things", async () => {
  for (const [cron, run] of Object.entries(JOBS)) {
    const w = await world(OWNER, [ANNA, BINA]);
    await run(w);
    for (const call of w.sent.filter((c) => c.chat_id !== undefined)) { // the others only fetch files
      const to = PEOPLE.find((p) => String(p.id) === String(call.chat_id));
      assert.ok(to, `${cron}: a message to nobody known`);
      for (const p of PEOPLE) if (p !== to) assert.ok(!JSON.stringify(call).includes(p.mark), `${cron}: ${to?.name} heard of ${p.name}`);
    }
    assert.ok(w.sent.some((c) => String(c.chat_id) === String(OWNER.id)), `${cron}: the owner still hears from it`);
  }
});

/* 3. Other people's matters */

test("much of somebody else's does not push one's own out of an answer", later, async () => {
  for (const me of [OWNER, ANNA]) {
    await compare(me, { name: "a question among many", run: async (w) => {
      await w.pc("POST /pc/ask", { question: "where are my lenses" });
      await w.say("? where are my lenses");
    } }, { more: 60 });
  }
});

const press = async (w, words) => {
  const message = w.shown.findLast((m) => buttonsOf(m).some((b) => words.test(b.text)));
  assert.ok(message, `a button that says ${words}`);
  return w.press(buttonsOf(message).find((b) => words.test(b.text)).callback_data, message);
};
const GO = /^(?!.*\b(no|keep|cancel)\b).*(yes|delete|remove)/i;
const empty = (w, who) => {
  const { people: _, ...rows } = rowsOf(w.env.DB, who);
  assert.deepEqual(Object.entries(rows).filter(([, r]) => r !== "[]").map(([table]) => table), [], `nothing of ${who.name} is left`);
  assert.equal(filesOf(w, who), "[]");
};

test("/deleteme asks, and then deletes only one's own", later, async () => {
  const w = await world(ANNA, [OWNER, BINA]);
  const before = PEOPLE.map((p) => rowsOf(w.env.DB, p)), rest = () => [OWNER, BINA].map((p) => [rowsOf(w.env.DB, p), filesOf(w, p)]);
  const others = rest();
  await w.say("/deleteme");
  assert.deepEqual(rowsOf(w.env.DB, ANNA), before[1], "not before the answer");
  await press(w, GO);
  empty(w, ANNA);
  assert.deepEqual(rest(), others);
  assert.equal((await w.pc("GET /pc/items")).status, 403, "the key is gone too");
  assert.equal((await w.mcp("search")).status, 401);
});

test("the owner removes one person, after a second look, and nobody else is touched", later, async () => {
  for (const who of [ANNA, BINA]) {
    const w = await world(OWNER, [ANNA, BINA]);
    const rest = () => PEOPLE.filter((p) => p !== who).map((p) => [rowsOf(w.env.DB, p), filesOf(w, p)]), others = rest();
    await w.say("/people");
    const list = w.shown.findLast((m) => buttonsOf(m).some((b) => b.callback_data.includes(String(who.id))));
    assert.ok(list, `a Remove button for ${who.name}`);
    await w.press(buttonsOf(list).find((b) => b.callback_data.includes(String(who.id))).callback_data, list);
    assert.notEqual(rowsOf(w.env.DB, who).items, "[]", "it asks once more");
    assert.ok(w.sent.findLast((c) => c.method === "sendMessage").text.includes(who.name), "and says who");
    await press(w, GO);
    empty(w, who);
    assert.deepEqual(rest(), others);
  }
});

test("the hourly job forgets a removed person only once nothing of them is left", later, async () => {
  const w = await world(OWNER, [ANNA, BINA]);
  w.env.DB.sqlite.exec("UPDATE people SET status = 'removed'");
  for (const left of [1, 0]) {
    await JOBS["17 * * * *"](w);
    const known = sql(w.env.DB, "SELECT user_id FROM people").map((p) => p.user_id);
    assert.equal(known.length, left);
    for (const p of [ANNA, BINA]) if (!known.includes(String(p.id))) empty(w, p);
  }
});

test("somebody without an invitation, or who was removed, gets nothing and leaves nothing", later, async () => {
  const w = await world(ANNA, [OWNER, BINA]);
  const everything = () => tablesOf(w.env.DB).map((t) => JSON.stringify(sql(w.env.DB, `SELECT * FROM ${t}`)));
  w.env.DB.sqlite.prepare("UPDATE people SET status = 'removed' WHERE user_id = ?").run(String(ANNA.id));
  const before = everything();
  const tryAll = async () => {
    for (const text of ["hello", "? lenses", "/start", "/start wrong", ...Object.keys(COMMANDS)]) await w.say(text);
    for (const data of ["card:archive", "retry:all", ...theirsOf(w, [OWNER, BINA]).issues.map((id) => `archive:${id}`)]) await w.press(data);
    assert.equal((await w.app("start")).status, 403);
    assert.deepEqual([(await w.pc("GET /pc/items")).status, (await w.mcp("search")).status], [403, 401]);
  };
  await tryAll();
  w.me = { id: 7000009, mark: "strangermark", name: "Stranger" };
  Object.assign(w, { pcKey: "", mcpKey: "undefined" });
  await w.post({ message: { message_id: 5, chat: { id: 7000009 }, from: { id: 7000009 }, text: "/people" } });
  assert.deepEqual(everything(), before);
  assert.deepEqual(w.sent.filter((c) => c.method !== "answerCallbackQuery"), []);
});

test("an invitation works once, for the first person who agrees", later, async () => {
  const w = await world(OWNER, [ANNA, BINA]);
  const before = PEOPLE.map((p) => rowsOf(w.env.DB, p));
  const { text } = await w.say("/invite Carla");
  const code = (text + JSON.stringify(w.sent)).match(/t\.me\/same_bot\?start=([\w-]+)/)?.[1];
  assert.ok(code, "a link with the name of the bot");
  assert.ok(!JSON.stringify(sql(w.env.DB, "SELECT * FROM invites")).includes(code), "the code itself is not stored");
  const say = (id, message) => w.post({ message: { message_id: ++w.number, date: NOW / 1000, chat: { id }, from: { id, first_name: "C" }, text: message } });
  const agree = (id) => {
    const notice = w.shown.findLast((m) => String(m.chat.id) === String(id) && buttonsOf(m).some((b) => /agree/i.test(b.text)));
    return notice && w.post({ callback_query: { id: "1", from: { id }, message: notice, data: buttonsOf(notice).find((b) => /agree/i.test(b.text)).callback_data } });
  };
  const items = (id) => sql(w.env.DB, "SELECT id FROM items WHERE user_id = ?", String(id)).length;
  const [carla, dora] = [7000004, 7000005];
  await say(carla, `/start ${code}`);
  await say(carla, "too early");
  assert.equal(items(carla), 0, "nothing is saved before Agree");
  await say(dora, `/start ${code}`);
  await agree(carla);
  await agree(dora);
  await say(carla, "my first thought");
  await say(dora, "let me in");
  assert.deepEqual([items(carla), items(dora)], [1, 0]);
  assert.deepEqual(PEOPLE.map((p) => rowsOf(w.env.DB, p)), before);
});

test("a guest's question never goes to the owner's server, and that server takes nothing from a guest", later, async () => {
  const w = await world(ANNA, [OWNER, BINA], { VPS_URL: "https://vps.example", VPS_KEY: "vps" });
  await w.say("? where are my lenses");
  await w.pc("POST /pc/ask", { question: "where are my lenses" });
  await w.say({ voice: { file_id: "v", duration: 4, file_size: 10 } });
  assert.ok(w.prompts.length);
  assert.deepEqual(w.fetched.filter((url) => url.startsWith("https://vps.example")), []);
  // The owner's do, with the mark of the owner's own notes.
  const own = await world(OWNER, [ANNA, BINA], { VPS_URL: "https://vps.example", VPS_KEY: "vps" }), marks = [];
  globalThis.fetch = (url, options) => {
    if (String(url).startsWith("https://vps.example")) marks.push(JSON.parse(options.body).graph_at);
    return own.telegram(url, options);
  };
  await own.say("? where are my lenses");
  assert.deepEqual(marks, sql(own.env.DB, "SELECT graph_at FROM stamps WHERE user_id = ?", String(OWNER.id)).map((s) => s.graph_at));
  globalThis.fetch = w.telegram;
  w.env.STANDBY = true;
  // It holds nothing about a guest but the number, which it gets with every check (vps/standby.js).
  w.env.DB.sqlite.exec(`CREATE TABLE state (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO state VALUES ('guests', '["${ANNA.id}"]')`);
  const before = PEOPLE.map((p) => rowsOf(w.env.DB, p));
  w.sent.length = 0;
  assert.equal((await w.say("while Cloudflare is down")).status, 503, "Telegram keeps it and sends it again");
  assert.equal((await w.pc("POST /pc/ask", { question: "lenses" })).status, 403);
  assert.deepEqual([PEOPLE.map((p) => rowsOf(w.env.DB, p)), w.sent], [before, []]);
});

test("every button that anybody was shown is one that is tried with other people's numbers", () => {
  const found = named(source()).buttons;
  assert.ok(pressed.size > 10);
  assert.deepEqual([...new Set([...pressed].map(verbOf))].filter((verb) => !found.includes(verb)), []);
});
