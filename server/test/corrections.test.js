import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test } from "node:test";
import worker from "../src/index.js";
import * as graph from "../src/graph.js";
import { wish } from "../src/cards.js";
import { bucket, database, receipt, telegram } from "../dev/fakes.js";

let env, tg, number;
const realLog = console.log;
beforeEach(() => {
  env = { DB: database(), TELEGRAM_BOT_TOKEN: "t", WEBHOOK_SECRET: "h", PC_KEY: "k", OWNER_ID: "7" };
  tg = telegram();
  globalThis.fetch = tg.fetch;
  number = 0;
  console.log = () => {};
  return () => { console.log = realLog; };
});

const post = async (body) => {
  const later = [], before = tg.calls.length;
  const response = await worker.fetch(new Request("https://s.example/telegram", { method: "POST",
    headers: { "x-telegram-bot-api-secret-token": "h" }, body: JSON.stringify(body) }), env, { waitUntil: (p) => later.push(p) });
  await Promise.all(later);
  assert.equal(response.status, 200);
  const text = await response.text();
  return text.startsWith("{") ? JSON.parse(text) : receipt(env.DB, tg, before) ?? { text };
};
const send = (message, type = "message") => post({ [type]: { message_id: ++number, chat: { id: 7 }, ...message } });
const call = (route, body, key = "k") => {
  const [method, path] = route.split(" ");
  return worker.fetch(new Request(`https://s.example/pc/${path}`, { method,
    headers: { authorization: `Bearer ${key}` }, body: body && JSON.stringify(body) }), env, {});
};
const pc = async (...args) => (await call(...args)).json();
const press = (data, message_id) => post({ callback_query: { id: "1", from: { id: 7 }, data,
  ...(message_id && { message: { message_id, chat: { id: 7 } } }) } });
const sql = (text, ...values) => env.DB.sqlite.prepare(text).all(...values);
const messages = () => tg.calls.filter((c) => c.method === "sendMessage");
const last = (method) => tg.calls.filter((c) => c.method === method).at(-1);
const db = () => env.DB;
const saveNotes = (...notes) => pc("POST graph", { notes });
const inList = (from, note, since) => ({ from, rel: "in list", to: "Sites", note, since });
const current = async () => (await graph.listMatches(db(), "7", { list: "Sites" })).rows.map((r) => r.title).sort();
const commands = async () => (await pc("GET commands")).commands;

const places = [
  { path: "Places/a.md", title: "Momo Point", type: "place", city: "Jaipur", diet: "veg", saved: "2026-12-01", summary: "steamed momos" },
  { path: "Places/b.md", title: "Grill House", type: "place", city: "Jaipur", diet: "both", saved: "2026-12-05" },
  { path: "Places/c.md", title: "Kebab Corner", type: "place", city: "Jaipur", diet: "non-veg", saved: "2026-12-06" },
  { path: "Places/d.md", title: "Dosa Hut", type: "place", city: "Pune", diet: "veg", saved: "2026-12-07", topics: ["Dosa"] },
];

test("matches are complete, counted, filtered and paged", async () => {
  await pc("POST graph", { notes: places, topics: [{ name: "Dosa", names: ["डोसा"] }] });
  const look = (filter) => graph.listMatches(db(), "7", filter);
  const titles = async (filter) => (await look(filter)).rows.map((r) => r.title);
  assert.deepEqual(await titles({ type: "place", city: "jaipur", diet: "veg" }), ["Grill House", "Momo Point"]);
  assert.deepEqual(await titles({ from: "2026-12-05", to: "2026-12-06" }), ["Kebab Corner", "Grill House"]);
  assert.deepEqual(await titles({ words: ["momo"] }), ["Momo Point"]);
  assert.deepEqual(await titles({ words: ["huts", "डोसा"] }), ["Dosa Hut"]);
  assert.deepEqual(await titles({ words: ["momos", "डोसा"] }), []);
  assert.deepEqual(await titles({ words: "quantum" }), []);
  assert.deepEqual(await titles({ words: '"*(' }), ["Dosa Hut", "Kebab Corner", "Grill House", "Momo Point"]);
  const page = await look({ type: "place", offset: 3, limit: 2 });
  assert.deepEqual([page.total, page.rows.length], [4, 1]);
  assert.equal((await look({ offset: 50 })).total, 4);
  assert.equal((await look({ type: null, city: null, words: null })).total, 4);
  assert.equal((await graph.listMatches(db(), "8", {})).total, 0);
});

test("a list has its members, their own notes, its history and its count", async () => {
  await pc("POST graph", { topics: [{ name: "Sites", kind: "list", names: ["my sites"] }, { name: "Naukri", names: ["naukri.com"] }],
    notes: [{ path: "l.md", title: "The list", topics: ["Sites", "Naukri"] },
      { path: "n.md", title: "naukri.com", url: "https://naukri.example/", summary: "jobs", city: "Noida", topics: ["Naukri"] }],
    links: [inList("Naukri", "l.md", "2026-01-01"), inList("Indeed", "l.md", "2026-02-01"), inList("Old one", "l.md", "2026-01-01")],
    ends: [{ from: "Old one", rel: "in list", to: "Sites", on: "2026-03-01", reason: "too basic", replaced_by: "Indeed" }] });
  const { total, rows } = await graph.listMatches(db(), "7", { list: "my sites" });
  assert.equal(total, 2);
  assert.deepEqual(rows.map((r) => [r.title, r.url, r.path, r.since]),
    [["Indeed", "", "l.md", "2026-02-01"], ["naukri.com", "https://naukri.example/", "n.md", "2026-01-01"]]);
  assert.equal((await graph.listMatches(db(), "7", { list: "sites", city: "noida" })).total, 1);
  assert.equal((await graph.listMatches(db(), "7", { list: "sites", words: "naukri.com" })).total, 1);
  assert.equal((await graph.listMatches(db(), "7", { list: "nothing" })).total, 0);
  assert.deepEqual(await graph.listHistory(db(), "7", "sites"), { name: "Sites",
    current: [{ name: "Indeed", since: "2026-02-01", url: "" }, { name: "Naukri", since: "2026-01-01", url: "https://naukri.example/" }],
    ended: [{ name: "Old one", since: "2026-01-01", until: "2026-03-01", reason: "too basic", replaced_by: "Indeed" }] });
  assert.deepEqual((await graph.allLists(db(), "7")).map((l) => ({ ...l })), [{ key: "sites", name: "Sites", count: 2 }]);
  assert.equal(await graph.listHistory(db(), "7", "naukri"), null);
});

test("a note shows its topics, facts and open issues", async () => {
  await pc("POST graph", { notes: [{ path: "l.md", title: "The list", body: "text", topics: ["Sites"], issues: ["old", { text: "same as x", ask: true }] }],
    links: [inList("A", "l.md", "2026-01-01")] });
  const note = await graph.noteOf(db(), "7", "l.md");
  assert.deepEqual([note.title, note.body, note.status, note.topics.map((t) => t.name), note.facts[0].from, note.issues.map((i) => i.text)],
    ["The list", "text", "current", ["Sites"], "A", ["same as x", "old"]]);
  assert.equal(await graph.noteOf(db(), "7", "x.md"), null);
  const { total, rows } = await graph.openIssues(db(), "7", 1);
  assert.deepEqual([total, rows.map((r) => [r.title, r.path, r.text, r.ask])], [2, [["The list", "l.md", "old", 0]]]);
});

test("a corrected note loses its old facts, and another note keeps what it states itself", async () => {
  const note = (path, complete = true) => ({ path, title: path, links_complete: complete });
  await pc("POST graph", { notes: [note("a.md"), note("b.md")],
    links: [inList("A", "a.md", "2026-01-01"), inList("B", "a.md", "2026-01-01"), inList("B", "b.md", "2026-01-02")] });
  assert.deepEqual(await current(), ["A", "B"]);
  await pc("POST graph", { notes: [note("a.md", false)] });
  assert.deepEqual(await current(), ["A", "B"], "not said to be complete, so nothing ends");
  await pc("POST graph", { notes: [note("a.md")], links: [inList("C", "a.md", "2026-01-01")] });
  assert.deepEqual(await current(), ["B", "C"]);
  assert.equal((await graph.listHistory(db(), "7", "Sites")).ended[0].reason, "note corrected");
  await pc("POST graph", { notes: [note("a.md")], links: [inList("A", "a.md", "2026-01-01"), inList("C", "a.md", "2026-01-01")] });
  assert.deepEqual(await current(), ["A", "B", "C"], "corrected back");
  assert.deepEqual((await graph.listHistory(db(), "7", "Sites")).ended, []);
  await pc("POST graph", { notes: [note("b.md")] });
  assert.deepEqual(await current(), ["A", "C"]);
});

test("what you dropped yourself does not come back through an older note", async () => {
  await pc("POST graph", { notes: [{ path: "a.md" }, { path: "b.md" }], links: [inList("A", "a.md", "2026-01-01")] });
  await pc("POST graph", { ends: [{ from: "A", rel: "in list", to: "Sites", on: "2026-02-01" }] });
  await pc("POST graph", { notes: [{ path: "b.md", links_complete: true }], links: [inList("A", "b.md", "2026-01-15")] });
  assert.deepEqual(await current(), []);
  await pc("POST graph", { notes: [{ path: "b.md", links_complete: true }], links: [inList("A", "b.md", "2026-02-01")] });
  assert.deepEqual(await current(), ["A"], "dropped in the morning, added in the evening");
});

test("a warning that is gone after a new reading is closed, and opens when it is back", async () => {
  const open = async () => (await graph.openIssues(db(), "7")).rows.map((r) => r.text);
  await saveNotes({ path: "a.md", issues: ["cut", { text: "decide", ask: true }] });
  await saveNotes({ path: "a.md" });
  assert.deepEqual(await open(), ["decide"]);
  await saveNotes({ path: "a.md", issues: ["cut"] });
  assert.deepEqual(await open(), ["decide", "cut"]);
});

test("archive in the review can be undone, with the facts", async () => {
  await pc("POST graph", { notes: [{ path: "a.md", title: "A", issues: [{ text: "old?", ask: true }] }], links: [inList("X", "a.md", "2026-01-01")] });
  await send({ text: "/review" });
  await press(messages().at(-1).reply_markup.inline_keyboard[0][1].callback_data, 5);
  assert.deepEqual(await current(), []);
  assert.ok(sql("SELECT archived_at FROM notes")[0].archived_at);
  assert.deepEqual((await pc("GET graph")).archived, ["a.md"]);
  const [[undo]] = last("editMessageReplyMarkup").reply_markup.inline_keyboard;
  assert.equal(undo.text, "Undo");
  await press(undo.callback_data, 5);
  assert.deepEqual(await current(), ["X"]);
  assert.deepEqual((await graph.listHistory(db(), "7", "Sites")).ended, []);
  assert.equal((await graph.reviewList(db(), "7")).length, 1);
  assert.equal(last("editMessageReplyMarkup").reply_markup.inline_keyboard[0].length, 2);
  await press(undo.callback_data, 5);
  assert.match(last("answerCallbackQuery").text, /Already/);
});

test("notes whose files are gone are archived and come back, but never a whole vault", async () => {
  const names = Array.from({ length: 10 }, (_, i) => `${i}.md`);
  await saveNotes(...names.map((path) => ({ path })), ...["u1", "u2", "u3", "u4"].map((u) => ({ path: `${u}.md`, type: "unread", issue: "x" })));
  assert.equal((await pc("POST graph", { paths: names.slice(4) })).refused, true);
  assert.equal((await graph.listMatches(db(), "7")).total, 14);
  assert.deepEqual(await pc("POST graph", { paths: names.slice(2) }), // read messages leave their place, all at once
    { notes: 0, topics: 0, links: 0, ended: 0, forgotten: 0, archived: 6, restored: 0 });
  assert.equal((await graph.listMatches(db(), "7")).total, 8);
  assert.deepEqual((await pc("GET graph")).archived, [], "the PC has nothing to mark");
  await graph.archiveNote(db(), "7", "5.md");
  assert.equal((await pc("POST graph", { paths: names })).restored, 2);
  assert.equal((await graph.noteOf(db(), "7", "5.md")).status, "archived", "you archived this one");
});

test("only the topics that match, every list, and their facts are sent for linking", async () => {
  await pc("POST graph", { topics: [{ name: "Lens Corner" }, { name: "Spectacles", names: ["chasma"] }, { name: "SEO" }, { name: "Sites", kind: "list" }],
    links: [{ from: "Lens Corner", rel: "sells", to: "Spectacles" }, { from: "SEO", rel: "is a", to: "Skill" }, inList("A", "", "2026-01-01")] });
  const some = await pc(`GET graph?for=${encodeURIComponent(JSON.stringify(["corner", "Lens", "shop"]))}`);
  assert.deepEqual(some.topics.map((t) => t.name), ["Lens Corner", "Sites"]);
  assert.deepEqual(some.links.map((l) => l.from), ["Lens Corner", "A"]);
  assert.equal((await pc("GET graph")).topics.length, 6);
  assert.deepEqual((await pc("GET graph?for=[]")).topics.map((t) => t.name), ["Sites"]);
});

const card = (path, more) => ({ path, title: path.replace(".md", ""), summary: "short", city: "Jaipur", diet: "unknown", lists: ["Sites"], warnings: ["an advert"], ...more });
const reply = (to, text, more) => send({ date: Date.parse("2026-12-20T20:00:00Z") / 1000, reply_to_message: { message_id: to }, text, ...more });
const items = () => sql("SELECT typed FROM items").map((i) => i.typed);

test("a card shows what was understood, once, and a reply corrects it without being saved", async () => {
  assert.deepEqual(await pc("POST cards", { cards: [card("Cafe.md"), card("Secret.md", { private: true })] }), { sent: 1 });
  assert.match(messages()[0].text, /^Cafe\nshort\nCity: Jaipur\nIn your lists: Sites\nCheck: an advert\n\n/);
  assert.deepEqual(messages()[0].reply_markup.inline_keyboard[0].map((b) => b.text), ["Undo save", "Forget"]);
  assert.deepEqual(await pc("POST cards", { cards: [card("Cafe.md")] }), { sent: 0 }, "the PC did not hear the answer");
  const [{ message_id }] = sql("SELECT message_id FROM cards");
  assert.match((await reply(message_id, "this is veg")).text, /corrects "Cafe"/);
  await reply(message_id, "this is veg", { message_id: 1 }); // Telegram sends it twice
  assert.deepEqual(items(), []);
  assert.deepEqual(await commands(), [{ id: 1, kind: "correct", path: "Cafe.md", text: "this is veg", sent: "2026-12-21" }]);
  await send({ message_id: 1, reply_to_message: { message_id }, text: "this is non-veg" }, "edited_message");
  assert.deepEqual((await commands()).map((c) => [c.id, c.text]), [[2, "this is non-veg"]]);
  assert.deepEqual(await pc("POST commands", { done: [{ id: 1, ok: true }, { id: 2, ok: true }] }), { done: 1 });
  assert.deepEqual(await commands(), []);
  assert.deepEqual(await pc("POST cards", { cards: [card("Cafe.md")] }), { sent: 1 }, "an answer to the correction");
  await reply(99, "not a card");
  await reply(message_id, "private pin 12");
  await reply(message_id, "", { text: undefined, caption: "the menu", photo: [{ file_id: "p" }] });
  assert.deepEqual(items(), ["not a card", "pin 12", "the menu"]);
  assert.match((await reply(message_id, "Private")).text, /edit your own message/);
});

test("many cards become one list, corrected by number", async () => {
  await pc("POST cards", { cards: Array.from({ length: 25 }, (_, i) => card(`N${i + 1}.md`)) });
  assert.equal(messages().length, 2);
  assert.match(messages()[0].text, /^Filed 20 things:\n1\. N1 \| Jaipur, Sites \(check it\)\n2\. N2/);
  const [first, second] = [...new Set(sql("SELECT message_id FROM cards").map((c) => c.message_id))];
  await reply(second, "2: this is veg");
  assert.deepEqual((await commands()).map((c) => [c.path, c.text]), [["N22.md", "this is veg"]]);
  for (const text of ["this is veg", "40 veg"]) assert.match((await reply(first, text)).text, /^Saved as a new note.*start your reply with its number/);
  assert.deepEqual(items(), ["this is veg", "40 veg"], "no message ends up nowhere");
  assert.match((await reply(first, "2")).text, /also say what is wrong/);
  await reply(first, "3 forget");
  assert.match(messages().at(-1).text, /Forget "N3" for good/);
  assert.equal((await commands()).length, 1);
});

test("undo and forget are recognised, a correction is not", () => {
  assert.equal(wish("cancel"), "undo");
  for (const text of ["undo", "Undo this.", "UNDO!"]) assert.equal(wish(text), "undo", text);
  for (const text of ["forget", "please delete it", "Delete this note!", "isko hata do", "मिटा दो", "delete kar do",
    "isko delete kardo", "isse hata dena", "hatado", "delete kr do", "nahi chahiye"]) {
    assert.equal(wish(text), "forget", text);
  }
  for (const text of ["delete Naukri from the list", "this is veg", "remove the city", "please", "note", ""]) assert.equal(wish(text), "", text);
});

test("undo save works before the note is linked, and can be taken back", async () => {
  await pc("POST cards", { cards: [card("Cafe.md")] });
  const [{ message_id }] = sql("SELECT message_id FROM cards");
  await reply(message_id, "undo");
  assert.match(messages().at(-1).text, /Take "Cafe" out/);
  assert.deepEqual(items(), []);
  await press("card:archive", message_id);
  await pc("POST graph", { notes: [{ path: "Cafe.md", title: "Cafe", links_complete: true }], links: [inList("Cafe", "Cafe.md", "2026-01-01")] });
  assert.deepEqual(await current(), []);
  assert.deepEqual((await pc("GET graph")).archived, ["Cafe.md"]);
  assert.equal(last("editMessageReplyMarkup").reply_markup.inline_keyboard[0][0].text, "Bring it back");
  await press("card:restore", message_id);
  assert.deepEqual(await current(), ["Cafe"]);
});

test("forget asks once and then removes everything here at once", async () => {
  env.FILES = bucket();
  await send({ caption: "my passport", photo: [{ file_id: "p" }] });
  await send({ text: "other" });
  assert.deepEqual([...env.FILES.files.keys()], ["items/1"]);
  const linked = { notes: [{ path: "Passport.md", title: "Passport", body: "A123", topics: ["Passport no"], items: [1] }],
    links: [{ from: "Passport no", rel: "is a", to: "Document", note: "Passport.md" }], topics: [{ name: "Passport no" }] };
  await pc("POST graph", linked);
  await pc("POST cards", { cards: [card("Passport.md")] });
  const [{ message_id }] = sql("SELECT message_id FROM cards");
  await reply(message_id, "the number is A124");
  await press("card:forget", message_id);
  assert.equal(items().length, 2, "not yet");
  const [[yes]] = last("editMessageReplyMarkup").reply_markup.inline_keyboard;
  await press(yes.callback_data, message_id);
  assert.deepEqual(items(), ["other"]);
  assert.equal(env.FILES.files.size, 0);
  assert.match(messages().at(-1).text, /backups and Cloudflare's 7-day history keep a copy for a while/);
  assert.deepEqual([last("editMessageText").message_id, last("editMessageText").text], [message_id, "Forgotten."]);
  const left = () => ["notes", "topics", "names", "mentions", "edges", "claims", "gone_files"].flatMap((t) => sql(`SELECT * FROM ${t}`));
  assert.deepEqual(left(), []);
  const [command, ...more] = await commands();
  assert.deepEqual([command.kind, command.path, more], ["forget", "Passport.md", []]);
  await pc("POST graph", linked); // the PC was in the middle of linking it
  assert.deepEqual(left(), []);
  assert.deepEqual(await pc("POST cards", { cards: [card("Passport.md")] }), { sent: 0 });
  await press("card:archive", message_id);
  assert.match(last("answerCallbackQuery").text, /already gone/);
  assert.match((await reply(message_id, "wrong")).text, /already forgotten/);
  await pc("POST commands", { done: [{ id: command.id, ok: true }] });
  assert.doesNotMatch(JSON.stringify([sql("SELECT * FROM commands"), sql("SELECT * FROM cards")]), /Passport|A124/);
});

test("an older note is forgotten with the read message that has its link, a waiting one stays", async () => {
  for (let i = 0; i < 2; i++) await send({ text: "see https://a.example/x" });
  await send({ text: "private https://a.example/x" });
  sql("UPDATE items SET status = 'done' WHERE id IN (1, 3)");
  await saveNotes({ path: "a.md", url: "https://a.example/x" }, { path: "Inbox/2026-12-01-server-2.md", type: "unread", issue: "cannot be read" });
  assert.equal(await graph.requestForget(db(), "7", "a.md"), 1);
  assert.deepEqual(sql("SELECT id FROM items").map((i) => i.id), [2, 3]);
  assert.equal(await graph.requestForget(db(), "7", "Inbox/2026-12-01-server-2.md"), 1);
  assert.deepEqual(sql("SELECT id FROM items").map((i) => i.id), [3]);
  assert.equal(await graph.requestForget(db(), "7", "a.md"), null);
  await send({ text: "again https://a.example/x" });
  sql("UPDATE items SET status = 'done'");
  await saveNotes({ path: "b.md", url: "https://a.example/x", items: [99] });
  await graph.requestForget(db(), "7", "b.md");
  assert.equal(items().length, 2, "this note says which message it came from");
});

test("a message made private takes its note out at once, and private notes never get in", async () => {
  await send({ text: "my pin 1234" });
  await saveNotes({ path: "Pin.md", title: "Pin", items: [1] }, { path: "x.md", private: true });
  assert.equal((await graph.listMatches(db(), "7")).total, 1);
  await send({ message_id: 1, text: "private my pin 1234" }, "edited_message");
  assert.equal((await graph.listMatches(db(), "7")).total, 0);
  await saveNotes({ path: "Pin.md", title: "Pin", items: [1] });
  assert.equal((await graph.listMatches(db(), "7", { words: "pin" })).total, 0);
});

test("/status counts what was read, failed and doubted, and tries again", async () => {
  const none = await send({ text: "/status" });
  assert.equal(none.reply_markup, undefined);
  await saveNotes({ path: "a.md", issues: ["odd", { text: "?", ask: true }] },
    { path: "u.md", title: "Sheet", type: "unread", body: "prices", issue: "Excel files cannot be read" });
  const { text, reply_markup } = await send({ text: "/status" });
  assert.match(text, /Notes read: 1\nSaved, but could not be read: 1\nWarnings: 1\nWaiting for your decision: 1 \(send \/review\)/);
  const found = (await graph.listMatches(db(), "7", { words: "prices" })).rows[0];
  assert.deepEqual([found.type, found.issue], ["unread", "Excel files cannot be read"]);
  await press(reply_markup.inline_keyboard[0][0].callback_data, 3);
  await press("retry:all", 3);
  assert.deepEqual((await commands()).map((c) => [c.kind, c.path]), [["retry", "u.md"]]);
  assert.match((await send({ text: "/status" })).text, /Changes waiting for your PC: 1/);
  await saveNotes({ path: "u.md", title: "Sheet", type: "note" });
  assert.equal((await graph.noteCounts(db(), "7")).failed, 0);
});

test("you hear when the PC could not do it", async () => {
  await pc("POST cards", { cards: [card("Cafe.md")] });
  await reply(sql("SELECT message_id FROM cards")[0].message_id, "wrong city");
  await pc("POST commands", { done: [{ id: 1, ok: false, result: "the note was not found" }] });
  assert.match(messages().at(-1).text, /could not correct "Cafe": the note was not found/);
});

test("the server's own key opens only what it needs", async () => {
  env.VPS_KEY = "v";
  env.AI = { run: async () => ({ response: "yes" }) };
  const status = async (route, body) => (await call(route, body, "v")).status;
  for (const table of ["notes", "topics", "names", "mentions", "edges", "issues"]) assert.equal(await status(`GET backup?table=${table}`), 200);
  assert.deepEqual([await status("GET health"), await status("POST think", { prompt: "x" }), await status("POST import", { items: [] })], [200, 200, 200]);
  for (const [route, body] of [["GET backup?table=items"], ["GET items"], ["GET files/1"], ["GET graph"], ["GET commands"], ["POST graph", {}],
    ["POST ask", { question: "x" }], ["POST message", { text: "x" }], ["POST restore", {}], ["POST connect", {}], ["POST cards", {}]]) {
    assert.equal(await status(route, body), 403, route);
  }
  assert.equal((await call("GET items")).status, 200, "the PC's key still opens everything");
  env.VPS_KEY = "";
  assert.equal(await status("GET health"), 403);
});

test("a backup continues where the last page ended", async () => {
  await saveNotes(...Array.from({ length: 1100 }, (_, i) => ({ path: `${i}.md`, topics: [`T${i}`, "All"] })));
  for (const [table, count] of [["notes", 1100], ["names", 1101], ["mentions", 2200]]) {
    const rows = [];
    let after = "";
    do {
      const page = await pc(`GET backup?table=${table}&after=${encodeURIComponent(after)}`);
      rows.push(...page.rows);
      after = page.next;
    } while (after);
    assert.equal(rows.length, count);
    assert.equal(new Set(rows.map((r) => JSON.stringify(r))).size, count);
    assert.equal((await pc(`GET backup?table=${table}&offset=1000`)).rows.length, Math.min(count - 1000, 500));
  }
});

test("the biggest graph request stays under 50 database calls", async () => {
  let calls = 0;
  const { prepare } = env.DB;
  env.DB.prepare = (text) => { calls++; return prepare(text); };
  await pc("POST graph", { notes: [{ path: "a.md", items: [1], links_complete: true, topics: ["A"] }, { path: "p.md", private: true }],
    links: [inList("A", "a.md", "2026-01-01")], paths: ["a.md"] });
  assert.ok(calls < 50, `${calls}`);
});

test("the new columns leave live data as it is, and duplicates know that they state the same", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const file = (name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8");
  sqlite.exec(file("0001_init.sql") + file("0002_reports_and_done.sql"));
  sqlite.exec(`INSERT INTO notes (id, user_id, path, title, saved) VALUES (1, '7', 'a.md', 'a', 'x'), (2, '7', 'b.md', 'b', 'x');
    INSERT INTO topics (id, user_id, key, name) VALUES (1, '7', 'x', 'X'), (2, '7', 'sites', 'Sites');
    INSERT INTO names VALUES ('7', 'x', 'X', 1), ('7', 'sites', 'Sites', 2);
    INSERT INTO mentions VALUES (1, 1), (1, 2), (2, 1), (2, 2);
    INSERT INTO edges (user_id, from_id, rel, to_id, note_id, since) VALUES ('7', 1, 'in list', 2, 1, '2026-01-01')`);
  const before = sqlite.prepare("SELECT * FROM edges").all();
  sqlite.exec(file("0003_corrections.sql"));
  assert.deepEqual(sqlite.prepare("SELECT * FROM edges").all(), before);
  env.DB.sqlite.exec("DELETE FROM migrations"); // only to reuse the calls of the stand-in database
  const old = env.DB.sqlite;
  for (const table of ["notes", "topics", "names", "mentions", "edges", "claims"]) {
    for (const row of sqlite.prepare(`SELECT * FROM ${table}`).all()) {
      old.prepare(`INSERT INTO ${table} (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => "?")})`).run(...Object.values(row));
    }
  }
  await graph.archiveNote(db(), "7", "a.md");
  assert.deepEqual(await current(), ["X"], "the duplicate still says it");
  await graph.unarchiveNote(db(), "7", "a.md");
  await saveNotes({ path: "b.md", links_complete: true });
  assert.deepEqual(await current(), ["X"], "the other note was not read again and still states it");
  await saveNotes({ path: "a.md", links_complete: true, corrected: true });
  assert.deepEqual(await current(), [], "a guess does not keep a corrected fact");
});

const oneCard = async (path, more) => {
  await pc("POST cards", { cards: [card(path, more)] });
  return sql("SELECT message_id FROM cards ORDER BY message_id DESC")[0].message_id;
};

test("what you archived comes back when you save it again, but not when it is only read again", async () => {
  await send({ text: "lotus" });
  const note = (...ids) => ({ path: "Cafe.md", title: "Cafe", items: ids, links_complete: true });
  const links = [inList("Cafe", "Cafe.md", "2026-01-01")];
  await pc("POST cards", { cards: [card("Cafe.md", { items: [1] })] });
  await graph.archiveNote(db(), "7", "Cafe.md");
  await pc("POST graph", { notes: [note(1)], links });
  assert.deepEqual(await current(), [], "archived before it was linked");
  await oneCard("Cafe.md", { items: [1], summary: "corrected" });
  assert.match(messages().at(-1).text, /archived, so answers do not use it/);
  assert.equal(messages().at(-1).reply_markup.inline_keyboard[0][0].text, "Bring it back");
  await new Promise((r) => setTimeout(r, 5));
  await send({ text: "lotus again" });
  await pc("POST graph", { notes: [note(1, 2)], links });
  assert.deepEqual(await current(), ["Cafe"]);
  await oneCard("Cafe.md", { items: [1, 2], added: true });
  assert.match(messages().at(-1).text, /Added to a note you already had/);
  assert.equal(messages().at(-1).reply_markup.inline_keyboard[0][0].text, "Undo save");
});

test("the messages of an older note are deleted when the PC names them, and not claimed before", async () => {
  env.FILES = bucket();
  await send({ caption: "my passport A123", photo: [{ file_id: "p" }] });
  await send({ text: "other" });
  sql("UPDATE items SET status = 'done'");
  await saveNotes({ path: "Passport.md", title: "Passport" });
  const message_id = await oneCard("Passport.md");
  await press("card:sure", message_id);
  assert.match(messages().at(-1).text, /^Forgotten\. The note and its facts are deleted here\. .*then the message it came from is deleted here too/);
  await pc("POST commands", { done: [{ id: 1, ok: true, result: "", items: [1] }] });
  assert.deepEqual(items(), ["other"]);
  assert.equal(env.FILES.files.size, 0);
  assert.equal(messages().length, 4, "two receipts, the card and what was forgotten");
});

test("forgetting a note of several messages says so first", async () => {
  await send({ text: "lotus" });
  await send({ text: "lotus again" });
  await saveNotes({ path: "Cafe.md", title: "Cafe", items: [1, 2] });
  const message_id = await oneCard("Cafe.md", { items: [1, 2] });
  await press("card:archive", message_id);
  assert.match(last("answerCallbackQuery").text, /whole note, with what you saved in it before/);
  await press("card:forget", message_id);
  assert.match(last("answerCallbackQuery").text, /made from 2 of your messages.*all 2 messages are deleted/);
  assert.ok(last("answerCallbackQuery").text.length <= 200);
  await reply(message_id, "forget");
  assert.match(messages().at(-1).text, /made from 2 of your messages/);
});

test("an ordinary reading keeps what another note states, your correction does not", async () => {
  const link = (note) => inList("X", note, "2026-01-01");
  await pc("POST graph", { notes: [{ path: "a.md" }, { path: "b.md" }], links: [link("a.md"), link("b.md")] });
  sql("UPDATE claims SET sure = 0");
  await saveNotes({ path: "a.md", links_complete: true });
  assert.deepEqual(await current(), ["X"]);
});

test("your own ending holds when the archived note comes back", async () => {
  await pc("POST graph", { notes: [{ path: "a.md" }], links: [inList("X", "a.md", "2026-01-01"), inList("Y", "a.md", "2026-01-01")] });
  await graph.archiveNote(db(), "7", "a.md", "2026-12-01");
  await pc("POST graph", { ends: [{ from: "X", rel: "in list", to: "Sites", on: "2026-12-02", reason: "bad" }] });
  await graph.unarchiveNote(db(), "7", "a.md");
  assert.deepEqual(await current(), ["Y"]);
  assert.deepEqual((await graph.listHistory(db(), "7", "Sites")).ended.map((e) => [e.name, e.reason]), [["X", "bad"]]);
});

test("a result is told even if Telegram fails once, and so is what else holds a forgotten message", async () => {
  await pc("POST cards", { cards: [card("Cafe.md")] });
  await reply(sql("SELECT message_id FROM cards")[0].message_id, "wrong city");
  const failed = { done: [{ id: 1, ok: false, result: "no" }] };
  tg.down = true;
  assert.equal((await call("POST commands", failed)).status, 500);
  tg.down = false;
  assert.deepEqual(await pc("POST commands", failed), { done: 1 });
  assert.match(messages().at(-1).text, /could not correct "Cafe": no/);
  await saveNotes({ path: "Cafe.md" });
  await graph.requestForget(db(), "7", "Cafe.md");
  await pc("POST commands", { done: [{ id: 2, ok: true, result: "It also made: Bar." }] });
  assert.equal(messages().at(-1).text, "It also made: Bar.");
  assert.doesNotMatch(JSON.stringify(sql("SELECT * FROM commands WHERE id = 2")), /Bar|Cafe/);
});

test("an old card cannot bring back what became private", async () => {
  await send({ text: "test result at Clinic X" });
  await send({ text: "second thing" });
  const noted = await oneCard("Result.md", { items: [1] }), early = await oneCard("Second.md", { items: [2] });
  await saveNotes({ path: "Result.md", title: "Result", items: [1] });
  for (const n of [1, 2]) await send({ message_id: n, text: "private x" }, "edited_message");
  for (const id of [noted, early]) {
    for (const verb of ["archive", "restore"]) await press(`card:${verb}`, id);
    assert.match(last("answerCallbackQuery").text, /already gone/);
  }
  assert.deepEqual(sql("SELECT * FROM notes"), []);
  assert.deepEqual(await pc("POST cards", { cards: [card("Third.md", { items: [2] })] }), { sent: 0 }, "made while it was edited");
  await saveNotes({ path: "Old.md" });
  const old = await oneCard("Old.md");
  await pc("POST graph", { forget: ["Old.md"] }); // only the PC knew
  await press("card:archive", old);
  assert.deepEqual(sql("SELECT * FROM notes"), []);
});

test("a correction made private too late is not said to be private", async () => {
  const to = await oneCard("Job.md");
  await reply(to, "my salary is 5", { message_id: 50 });
  await reply(to, "it is far", { message_id: 51 });
  await pc("POST commands", { done: [{ id: 1, ok: true }] });
  const edit = (message_id) => send({ message_id, reply_to_message: { message_id: to }, text: "private my salary is 5" }, "edited_message");
  for (let i = 0; i < 2; i++) assert.match((await edit(50)).text, /may be in the note "Job" and are not private/);
  assert.doesNotMatch(JSON.stringify(sql("SELECT * FROM commands")), /salary/);
  await edit(51);
  assert.match(messages().at(-1).text, /privately/, "the PC did not have it yet");
  assert.deepEqual(await commands(), []);
});

test("a reply with a link is saved, a question is answered, and thanks change nothing", async () => {
  await saveNotes({ path: "Tapri.md", title: "Tapri", type: "place", summary: "tea house" }, { path: "Other.md", title: "Other" });
  const to = await oneCard("Tapri.md");
  assert.match((await reply(to, "https://insta.test/reel/9 new cafe")).text, /Saved your link/);
  for (const text of ["thanks", "ok", "Thank you!", "👍", "❤️", "theek hai"]) assert.equal((await reply(to, text)).text, "ok", text);
  assert.equal(items().length, 1);
  let prompts = [];
  env.AI = { run: async (_, { messages: [{ content }] }) => { prompts.push(content); return { response: "{}" }; } };
  await reply(to, "is this good for work?");
  assert.match(prompts[1], /\] Tapri/);
  assert.equal(sql("SELECT kind FROM items ORDER BY id").at(-1).kind, "question");
  await pc("POST cards", { cards: Array.from({ length: 6 }, (_, i) => card(i === 1 ? "Tapri.md" : `N${i}.md`, { summary: "new" })) });
  const digest = sql("SELECT MAX(message_id) AS id FROM cards")[0].id;
  prompts = [];
  await reply(digest, "2 kya yeh veg hai?");
  assert.match(prompts[1], /\] Tapri/);
  assert.deepEqual(await commands(), []);
});

test("one of several is forgotten with its number in front or behind", async () => {
  await pc("POST cards", { cards: Array.from({ length: 6 }, (_, i) => card(`N${i + 1}.md`)) });
  const [{ message_id }] = sql("SELECT message_id FROM cards");
  for (const text of ["forget 2", "2 delete kardo", "#2 forget"]) {
    await reply(message_id, text);
    assert.match(messages().at(-1).text, /Forget "N2" for good/, text);
  }
  await reply(message_id, "undo 3");
  assert.match(messages().at(-1).text, /Take "N3" out/);
  for (const text of ["2, 3 forget", "forget 2 and 3"]) assert.match((await reply(message_id, text)).text, /One at a time/);
  assert.match((await reply(message_id, "forget")).text, /Which one/);
  assert.deepEqual([await commands(), items()], [[], []]);
});
