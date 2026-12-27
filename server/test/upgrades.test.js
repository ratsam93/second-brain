import assert from "node:assert/strict";
import { readFileSync, rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test } from "node:test";
import worker from "../src/index.js";
import { isRequest, seeksIt, toItem } from "../src/message.js";
import { database, telegram } from "../dev/fakes.js";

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

const post = async (body) => (await worker.fetch(new Request("https://s.example/telegram", { method: "POST",
  headers: { "x-telegram-bot-api-secret-token": "h" }, body: JSON.stringify(body) }),
env, { waitUntil: () => {} })).text();
const send = (message, type = "message") => post({ [type]: { message_id: ++number, chat: { id: 7 }, ...message } });
const pc = async (route, body) => {
  const [method, path] = route.split(" ");
  return (await worker.fetch(new Request(`https://s.example/pc/${path}`, { method,
    headers: { authorization: "Bearer k" }, body: body && JSON.stringify(body) }), env, {})).json();
};
const items = async () => (await pc("GET items")).items;
const sql = (text, ...values) => env.DB.sqlite.prepare(text).all(...values);
const ago = (hours) => new Date(Date.now() - hours * 3600_000).toISOString();
const take = async () => { for (const i of await items()) await pc("POST collected", i); };
const ask = async (question) => (await pc("POST ask", { question })).answer;
const older = () => sql("UPDATE items SET created_at = ?", ago(1));
const said = () => tg.calls.filter((c) => c.method === "sendMessage").map((c) => c.text);

test("a database from before migrations is upgraded once, and collected items count as done", () => {
  const folder = mkdtempSync(join(tmpdir(), "brain-"));
  const file = join(folder, "brain.sqlite");
  const old = new DatabaseSync(file);
  old.exec(readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8"));
  const add = old.prepare(`INSERT INTO items (user_id, message_id, kind, status, raw, created_at, updated_at)
    VALUES ('7', ?, 'text', ?, '{}', 'x', 'x')`);
  add.run(1, "collected");
  add.run(2, "waiting");
  old.close();
  let { sqlite } = database(file);
  const states = () => sqlite.prepare("SELECT status FROM items ORDER BY id").all().map((r) => r.status);
  assert.deepEqual(states(), ["done", "waiting"]);
  sqlite.exec("UPDATE items SET status = 'collected'");
  sqlite.close();
  ({ sqlite } = database(file));
  assert.deepEqual(states(), ["collected", "collected"], "not applied a second time");
  sqlite.close();
  rmSync(folder, { recursive: true });
});

test("the PC gets the day it was sent, whose words they are, and every link", async () => {
  const date = Date.parse("2026-12-01T20:00:00Z") / 1000; // 2 December, 01:30 in India
  await send({ date, text: "see https://a.example/1?utm_source=x, this and https://b.example. https://a.example/1",
    entities: [{ type: "text_link", offset: 34, length: 4, url: "https://c.example/" }] });
  await send({ date, text: "hers", forward_origin: { type: "user" } });
  await send({ date, text: "his", forward_from: { id: 1 } });
  await send({ date, voice: { file_id: "v" } });
  await send({ date, voice: { file_id: "v" }, forward_date: 1 });
  await send({ date, audio: { file_id: "song" } });
  await send({ date, photo: [{ file_id: "p" }], caption: "my menu" });
  await send({ date, venue: { title: "Shop", location: { latitude: 1, longitude: 2 } } });
  older();
  const list = await items();
  assert.deepEqual([list[0].sent, list[0].sent_at], ["2026-12-02", "2026-12-01T20:00:00.000Z"]);
  assert.deepEqual(list[0].links, ["https://a.example/1", "https://c.example/", "https://b.example/"]);
  assert.equal(list[0].raw, undefined);
  assert.deepEqual(list.map((i) => [i.own, i.own_text]), [[true, true], [false, false], [false, false],
    [true, false], [false, false], [false, false], [true, true], [false, false]]);
  env.TIMEZONE = "UTC";
  assert.equal((await items())[0].sent, "2026-12-01");
  await send({ text: Array.from({ length: 40 }, (_, i) => `https://s${i}.example`).join("\n") });
  assert.equal((await items()).at(-1).links.length, 30);
});

test("one private picture hides its album, in either order, and a new album waits", async () => {
  const photo = (album, caption) => ({ media_group_id: album, photo: [{ file_id: "f" }], caption });
  for (const m of [photo("a", "private"), photo("a"), photo("b"), photo("b", "private: x"), photo("c", "menu")]) await send(m);
  assert.deepEqual(await items(), []);
  older();
  assert.deepEqual((await items()).map((i) => Boolean(i.private)), [true, true, true, true, false]);
  await send(photo("c"));
  assert.equal((await items()).length, 4, "the album got a new picture");
});

test("making one picture private by an edit brings the whole album back", async () => {
  for (const id of [1, 2]) await send({ message_id: id, media_group_id: "a", photo: [{ file_id: `f${id}` }] });
  older();
  await take();
  await pc("POST done", { ids: [1, 2] });
  assert.deepEqual(await items(), []);
  await send({ message_id: 2, media_group_id: "a", photo: [{ file_id: "f2" }], caption: "private" }, "edited_message");
  assert.deepEqual((await items()).map((i) => [i.id, i.private]), [[1, 1], [2, 1]]);
});

test("only a collected item can be done", async () => {
  await send({ text: "one" });
  await send({ text: "two" });
  assert.deepEqual(await pc("POST done", { ids: [1, 2] }), { done: 0 });
  await take();
  await send({ message_id: 2, text: "two, changed" }, "edited_message");
  assert.deepEqual(await pc("POST done", { ids: [1, 2] }), { done: 1 });
  assert.deepEqual((await items()).map((i) => i.typed), ["two, changed"]);
});

test("something just saved is found before it is a note", async () => {
  await send({ date: Date.parse("2026-12-20T10:00:00Z") / 1000, text: "Pizza place in Bandra https://pizza.example/x?igsh=1" });
  await send({ text: "private: pizza pin 1234" });
  await send({ text: "pizza spots?" });
  await send({ text: "pizza recipe" });
  await send({ text: "show pizza" + " now".repeat(12) });
  const wanted = "- Pizza place in Bandra | https://pizza.example/x | 2026-12-20";
  let found = await ask("any Pizza?");
  assert.ok(found.startsWith("Saved, not read yet:\n") && found.endsWith(wanted), found);
  assert.doesNotMatch(found, /1234|spots|nothing/);
  assert.doesNotMatch(await ask("Pizza recipe?"), /recipe/, "the question itself");
  await take();
  assert.match(await ask("pizza"), /Bandra/, "collected but not a note yet");
  await pc("POST done", { ids: [1, 2, 3, 4, 5] });
  assert.equal(await ask("pizza"), "I found nothing saved about that.");
});

test("new items follow a real answer, match other names, and stop at 15", async () => {
  await pc("POST graph", { topics: [{ name: "Spectacles", names: ["chasma", "चश्मा"] }],
    notes: [{ path: "a.md", title: "Lens Corner", topics: ["Spectacles"] }] });
  for (let i = 0; i < 17; i++) await send({ text: `चश्मा ${i}` });
  env.AI = { run: async () => ({ response: "Lens Corner [1]" }) };
  const found = await ask("chasma shop");
  assert.match(found, /^Lens Corner \[1\]\n\n\[1\] Note: a\.md\n\nSaved, not read yet:\n- चश्मा 16 \| /);
  assert.equal(found.match(/^- /gm).length, 15);
  env.STANDBY = true;
  assert.doesNotMatch(await ask("chasma shop"), /not read yet/);
});

test("request words ask, anything doubtful is saved", () => {
  for (const text of ["Show my marketing websites", "find the chasma shop", "which cafe in Jaipur", "How many websites",
    "what did I save about SEO", "who sells frames", "Batao chasma wali dukan", "दिखाओ मेरी वेबसाइट", "list my websites",
    "sab websites dikhao", "mere jaipur ke saare cafe dikhao", "jaipur mein kitne restaurants hai"]) {
    assert.equal(isRequest({ text }), true, text);
  }
  for (const text of ["What a great idea: weekly newsletter", "What works: short hooks", "What if we post daily",
    "list", "show\nmy list", "Find a plumber. Call Raj.", "show this in the list and add Growth Memo", "remove what is old",
    "however many", "Show don't tell", "which is why hooks matter", "My marketing websites",
    "what I learned today is that long emails do not work for small teams"]) {
    assert.equal(isRequest({ text }), false, text);
  }
  assert.equal(isRequest({ text: "show my websites", forward_origin: {} }), false);
  assert.equal(isRequest({ caption: "show my websites", photo: [{}] }), false);
});

test("a request is answered at once and one press makes it a note", async () => {
  await send({ text: "show my websites" });
  const { text, reply_markup } = tg.calls.at(-1);
  assert.match(text, /found nothing/);
  const [[button]] = reply_markup.inline_keyboard;
  assert.deepEqual(button, { text: "Save as a note instead", callback_data: "note:1" });
  await take();
  const press = (from) => post({ callback_query: { id: "1", from: { id: from }, data: button.callback_data } });
  await press(8);
  assert.deepEqual(await items(), []);
  await press(7);
  assert.match(tg.calls.at(-1).text, /Saved as a note/);
  assert.deepEqual((await items()).map((i) => [i.kind, i.typed]), [["text", "show my websites"]]);
  await press(7);
  assert.match(tg.calls.at(-1).text, /Already/);
  await send({ text: "websites?" });
  assert.equal(tg.calls.at(-1).reply_markup.inline_keyboard[0][0].callback_data, "note:2");
  await send({ text: "? websites" });
  assert.deepEqual(tg.calls.at(-1).reply_markup.inline_keyboard.flat().map((b) => b.text), ["Wrong"]);
  await send({ text: "show https://a.example" });
  assert.match(said().at(-1), /Saved your link/);
  env.STANDBY = true;
  assert.match(await send({ text: "show my websites" }), /Saved your note/);
  await send({ text: "websites?" });
  assert.match(tg.calls.at(-1).text, /found nothing/);
  assert.equal(tg.calls.at(-1).reply_markup, undefined);
});

test("words about something you saved are a question, a memory is a note", () => {
  for (const text of ["i remember there was something related to a github repo which was for video generation",
    "I remember I saved a reel about fintech projects", "I'm looking for the cafe I saved in Jaipur", "did I save a link about SEO",
    "can you find the plumber I saved", "please show me my notes on SEO", "ok trying to retreve the pdf i sent last week"]) {
    assert.equal(isRequest({ text }), true, text);
  }
  for (const text of ["I remember there was a dog near our school", "I remember my first day at work", "looking for a job in Berlin",
    "I am looking for a good plumber", "remember that I like green tea", "can you find cheaper tools like this online",
    "I remember there was a website. It sold frames.", "did I lock the door", "can you save it under my notes"]) {
    assert.equal(isRequest({ text }), false, text);
  }
  for (const text of ["noo i need that find that for me", "no i needed to retreve the info", "No, find it", "retrieve that", "find it in my notes"]) {
    assert.equal(seeksIt(text), true, text);
  }
  for (const text of ["find this", "find it online", "no", "no find that on the web", "no i need to find a job", "I need that", "get it"]) {
    assert.equal(seeksIt(text), false, text);
  }
});

test("a note that was a question is answered once you say so, and does not become a note", async () => {
  const date = Math.floor(Date.now() / 1000), wish = "github repo for video generation";
  await send({ text: wish, date });
  assert.equal((await items()).length, 1);
  await send({ text: "no i needed to retreve the info", date: date + 30 });
  assert.match(tg.calls.at(-1).text, /found nothing/);
  assert.equal(sql("SELECT question FROM asked")[0].question, wish);
  assert.deepEqual((await items()).map((i) => i.kind), ["question", "question"]);
  // As a reply it also counts later.
  await send({ text: wish, date });
  await send({ text: "noo i need that find that for me", date: date + 9000, reply_to_message: { message_id: number } });
  assert.equal(sql("SELECT COUNT(*) AS n FROM asked")[0].n, 2);
  assert.ok((await items()).every((i) => i.kind === "question"));
  // Too late, or after a link, it is a message like any other.
  await send({ text: wish, date });
  await send({ text: "no find that", date: date + 9000 });
  await send({ text: "https://a.example", date: date + 9001 });
  await send({ text: "no find that", date: date + 9002 });
  assert.equal(sql("SELECT COUNT(*) AS n FROM asked")[0].n, 2);
});

const good = { read: 2, failed: 1, collected: 3, connected: 2, claude: "ok", backup_at: ago(1), backup_error: "",
  downloads_failed_in_a_row: 0, stuck: [], errors: [] };
const hour = () => worker.scheduled({ cron: "17 * * * *" }, env);

test("each problem is told once when it starts and once when it is solved", async () => {
  await pc("POST connect");
  await items(); // from here on the server knows its own address
  await pc("POST report", good);
  env.VPS_URL = "https://vps.example";
  await pc("GET health");
  await hour();
  assert.deepEqual(said(), []);
  const cases = [
    [async () => { await send({ text: "a" }); sql("UPDATE seen SET pc_at = ?", ago(49)); }, /PC\b.*2 days/, () => take()],
    [async () => { await pc("POST report", { ...good, claude: "logged_out" });
      await hour();
      sql("UPDATE reports SET bad_since = ?", ago(7));
      await pc("POST report", { ...good, claude: "unused" }); }, /signed out/, () => pc("POST report", good)],
    [async () => { await pc("POST report", { ...good, claude: "no_plan" });
      await hour();
      sql("UPDATE reports SET bad_since = ?", ago(7));
      await pc("POST report", { ...good, claude: "unused" }); }, /plan has ended.*settings\/billing/, () => pc("POST report", good)],
    [async () => { await pc("POST report", { ...good, claude: "limit" }); sql("UPDATE reports SET bad_since = ?", ago(7)); },
      /limit/, () => pc("POST report", { ...good, claude: "unused" })],
    [async () => { sql("UPDATE reports SET backup_at = ?", ago(73));
      await pc("POST report", { ...good, backup_at: "", backup_error: "disk full" }); }, /disk full/, () => pc("POST report", good)],
    [() => sql("UPDATE stamps SET checked_at = ?", ago(0.6)), /fallback/, () => pc("GET health")],
    [async () => { await send({ text: "b" }); sql("UPDATE items SET updated_at = ? WHERE status = 'waiting'", ago(25)); await items(); },
      /stuck/, () => take()],
    [() => pc("POST report", { ...good, stuck: ["Reel one"] }), /Reel one/, () => pc("POST report", good)],
    [() => pc("POST report", { ...good, downloads_failed_in_a_row: 3 }), /3 downloads/, () => pc("POST report", good)],
    [() => Object.assign(tg.webhook, { last_error_date: Date.now() / 1000 - 60, last_error_message: "Read timeout",
      pending_update_count: 1 }), /Read timeout/, () => { tg.webhook.pending_update_count = 0; }],
    [() => { tg.webhook.url = "https://evil.example/telegram"; }, /not yours/, () => { tg.webhook.url = "https://vps.example/telegram"; }],
  ];
  for (const [start, text, solve] of cases) {
    await start();
    tg.calls.length = 0;
    await hour();
    await hour();
    assert.equal(said().length, 1, `${text}: ${said()}`);
    assert.match(said()[0], text);
    await solve();
    await hour();
    await hour();
    assert.equal(said().length, 2, `${text}: ${said()}`);
    assert.match(said()[1], /again|dealt with/);
  }
});

test("no alarm without a reason, and a failed message is sent again", async () => {
  await pc("POST report", { ...good, backup_at: "" });
  await send({ text: "just now" });
  tg.calls.length = 0;
  tg.webhook.url = "https://somewhere.example/telegram"; // its own address is not known yet
  await hour();
  assert.deepEqual(said(), []);
  await pc("POST report", { ...good, downloads_failed_in_a_row: 4 });
  tg.down = true;
  await hour();
  tg.down = false;
  await hour();
  assert.equal(said().length, 1);
  env.STANDBY = true;
  await pc("POST report", good);
  await hour();
  assert.equal(said().length, 1);
});

test("/status tells how the last run went", async () => {
  const status = async () => JSON.parse(await send({ text: "/status" })).text;
  assert.doesNotMatch(await status(), /Last run/);
  await pc("POST report", { ...good, claude: "logged_out", stuck: ["Reel one"], errors: ["backup"], backup_error: "disk full" });
  assert.match(await status(), /Last run: \d{4}-[^]*Collected 3, read 2, not read 1, linked 2\. Claude is signed out\.[^]*Last backup: \d{4}[^]*disk full[^]*Reel one[^]*failed: backup/);
  await pc("POST report", { claude: "?", stuck: "x" });
  assert.match(await status(), /Claude gave an error/);
});

test("items from the fallback server keep their dates, 20 at a time in under 50 calls", async () => {
  const list = Array.from({ length: 20 }, (_, i) => ({ message_id: i + 1, kind: "text", typed: `t${i}`, url: "", file_id: "",
    file_name: "", mime: "", size: 0, album: "", private: 0, issue: "", created_at: "2026-12-01T20:00:05.000Z",
    updated_at: "2026-12-01T20:00:05.000Z", raw: JSON.stringify({ text: `t${i}`, date: Date.parse("2026-12-01T18:00:00Z") / 1000 }) }));
  let calls = 0;
  const { prepare } = env.DB;
  env.DB.prepare = (text) => { calls++; return prepare(text); };
  await pc("POST import", { items: list });
  await pc("POST import", { items: list });
  assert.ok(calls <= 80, `${calls} for two imports`);
  const [first, ...rest] = await items();
  assert.equal(rest.length, 19);
  assert.deepEqual([first.created_at, first.sent, first.sent_at],
    ["2026-12-01T20:00:05.000Z", "2026-12-01", "2026-12-01T18:00:00.000Z"]);
});

test("facts keep the dates the PC gives them", async () => {
  await pc("POST graph", { links: [{ from: "Site A", rel: "in list", to: "Sites", since: "2025-01-02" }] });
  assert.equal((await pc("GET graph")).links[0].since, "2025-01-02");
  await pc("POST graph", { ends: [{ from: "Site A", rel: "in list", to: "Sites", on: "2025-03-04" }] });
  assert.deepEqual({ ...sql("SELECT since, until FROM edges")[0] }, { since: "2025-01-02", until: "2025-03-04" });
});

test("every link of a new message is listed", async () => {
  const links = Array.from({ length: 13 }, (_, i) => `https://s${i}.example/`);
  await send({ date: Date.parse("2026-12-20T20:00:00Z") / 1000, text: `Marketing websites\n${links.join("\n")}` });
  assert.equal(await ask("my marketing websites"),
    `Saved, not read yet:\n- Marketing websites | 2026-12-21\n  ${links.join("\n  ")}`);
});

test("the PC learns that a request was meant as a note, until it is edited", async () => {
  await send({ text: "show my websites" });
  assert.equal((await items())[0].as_note, 0);
  await post({ callback_query: { id: "1", from: { id: 7 }, data: "note:1" } });
  assert.equal((await items())[0].as_note, 1);
  await send({ message_id: 1, text: "list my websites" }, "edited_message");
  assert.deepEqual((await items()).map((i) => [i.kind, i.as_note]), [["question", 0]]);
});

test("a note that became private leaves nothing behind", async () => {
  await pc("POST graph", { topics: [{ name: "Clinic", names: ["daktar"] }],
    notes: [{ path: "p.md", title: "Report", body: "secret", topics: ["Clinic", "Sites"], issues: ["odd"] },
      { path: "o.md", title: "Open", topics: ["Sites"] }],
    links: [{ from: "Clinic", rel: "in list", to: "Doctors", note: "p.md" }, { from: "A", rel: "in list", to: "Sites", note: "o.md" }],
    ends: [{ from: "Clinic", rel: "in list", to: "Doctors" }] });
  const before = (await pc("GET health")).graph_at;
  const gone = { notes: [{ path: "p.md", title: "Private" }], forget: ["p.md"] };
  assert.equal((await pc("POST graph", gone)).forgotten, 1);
  assert.equal((await pc("POST graph", gone)).forgotten, 0);
  assert.notEqual((await pc("GET health")).graph_at, before);
  const column = (table, name) => sql(`SELECT ${name} AS v FROM ${table} ORDER BY 1`).map((r) => r.v);
  assert.deepEqual(column("notes", "path"), ["o.md"]);
  assert.deepEqual(column("topics", "name"), ["A", "Sites"]);
  assert.deepEqual([...new Set(column("names", "key"))], ["a", "sites"]);
  assert.deepEqual([column("edges", "id").length, column("issues", "id"), column("mentions", "note_id").length], [1, [], 1]);
  assert.deepEqual(sql("SELECT rowid FROM notes_fts WHERE notes_fts MATCH 'secret'"), []);
});

test("a backup fills an empty database exactly, and never overwrites", async () => {
  await send({ text: "one" });
  await pc("POST memory", { add: [{ text: "always use short titles", kind: "instruction" }] });
  await pc("POST graph", { topics: [{ name: "Spectacles", names: ["चश्मा"] }],
    notes: [{ path: "a.md", title: "Lens", body: "Good \"frames\" ५", topics: ["Spectacles"], issues: ["odd"] }],
    links: [{ from: "Lens", rel: "sells", to: "Spectacles", note: "a.md" }, { from: "Lens", rel: "near", to: "Station" }] });
  const tables = ["items", "notes", "topics", "names", "mentions", "edges", "issues", "memory"];
  const read = async () => Object.fromEntries(await Promise.all(tables.map(
    async (t) => [t, (await pc(`GET backup?table=${t}&offset=0`)).rows])));
  const copy = await read();
  env.DB = database();
  env.OWNER_ID = "8";
  for (const table of tables) assert.deepEqual(await pc("POST restore", { table, rows: copy[table] }), { restored: copy[table].length });
  const mine = (rows) => rows.map((r) => (r.user_id ? { ...r, user_id: "8" } : r));
  assert.deepEqual(await read(), Object.fromEntries(tables.map((t) => [t, mine(copy[t])])));
  assert.match(await ask("frames"), /Lens/);
  assert.deepEqual(await pc("POST restore", { table: "notes", rows: copy.notes }), { error: "try again" });
  assert.deepEqual(await pc("POST restore", { table: "seen", rows: [{}] }), { error: "no such table" });
  assert.equal(sql("SELECT * FROM notes").length, 1);
});

test("being signed out does not also count as something stuck", async () => {
  await pc("POST connect");
  await items();
  await pc("POST report", { ...good, claude: "logged_out", stuck: ["Reel one"] });
  sql("UPDATE reports SET bad_since = ?", ago(30));
  await hour();
  assert.equal(said().length, 1);
  assert.match(said()[0], /signed out/);
});

const sites = (more) => pc("POST graph", { notes: ["a", "b", "c"].map((n) => ({ path: `${n}.md`, title: n })), ...more });
const added = (note, since) => ({ links: [{ from: "Naukri", rel: "in list", to: "Job websites", note, since }] });
const dropped = (on) => ({ ends: [{ from: "Naukri", rel: "in list", to: "Job websites", on }] });
const spans = () => sql("SELECT since, until FROM edges ORDER BY since").map((e) => `${e.since}..${e.until}`);

test("an old drop that is read again leaves what was added back later", async () => {
  await sites(added("a.md", "2026-01-01"));
  await sites(dropped("2026-02-01"));
  await sites(added("a.md", "2026-01-01"));
  assert.deepEqual(spans(), ["2026-01-01..2026-02-01"], "the old fact does not come back");
  await sites(added("a.md", "2026-03-01")); // added back in the same note
  assert.deepEqual(spans(), ["2026-01-01..2026-02-01", "2026-03-01.."]);
  await sites(dropped("2026-02-01"));
  assert.deepEqual(spans(), ["2026-01-01..2026-02-01", "2026-03-01.."]);
  await sites(dropped("2026-04-01"));
  await sites(added("c.md", "2026-05-01"));
  await sites(dropped("2026-04-01"));
  assert.deepEqual(spans(), ["2026-01-01..2026-02-01", "2026-03-01..2026-04-01", "2026-05-01.."]);
});

test("facts from before the upgrade start on the day of their note", () => {
  const sqlite = new DatabaseSync(":memory:");
  const file = (name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8");
  sqlite.exec(file("0001_init.sql"));
  sqlite.exec(`INSERT INTO notes (id, user_id, path, title, saved) VALUES
    (1, '7', 'a', 'a', '2026-12-20'), (2, '7', 'b', 'b', '2026-12-19T10:00:00'), (3, '7', 'c', 'c', 'x'), (4, '7', 'd', 'd', '2026-12-25');
    INSERT INTO edges (user_id, from_id, rel, to_id, note_id, since) VALUES
    ('7', 1, 'r', 1, 1, '2026-12-22'), ('7', 1, 'r', 2, 2, '2026-12-22'), ('7', 1, 'r', 3, 3, '2026-12-22'),
    ('7', 1, 'r', 4, 4, '2026-12-22'), ('7', 1, 'r', 5, NULL, '2026-12-22')`);
  sqlite.exec(file("0002_reports_and_done.sql"));
  assert.deepEqual(sqlite.prepare("SELECT since FROM edges ORDER BY id").all().map((e) => e.since),
    ["2026-12-20", "2026-12-19", "2026-12-22", "2026-12-22", "2026-12-22"]);
});

test("a question mark at the end of a post is not a question to the bot", async () => {
  const kind = (message) => toItem(message).kind;
  const post = "5 tools that replaced my team.\nCanva\nNotion\nWant the list?";
  assert.equal(kind({ text: post }), "text");
  assert.equal(kind({ text: "Want the list?", forward_origin: {} }), "text");
  assert.equal(kind({ text: "? the list", forward_date: 1 }), "text");
  assert.equal(kind({ text: "Want the list？" }), "question");
  assert.equal(kind({ text: "? list\nof tools" }), "question");
});

const copy = (item, date, extra) => {
  const raw = { message_id: 5, chat: { id: 7 }, text: item, date: 100, ...(date && { edit_date: date }), ...extra };
  return { ...toItem(raw), created_at: ago(1), updated_at: ago(1) };
};

test("an older copy from the fallback server never replaces a newer message", async () => {
  await send({ message_id: 5, date: 100, text: "my salary is 10" });
  await send({ message_id: 5, date: 100, edit_date: 300, text: "private my salary is 10" }, "edited_message");
  const now = () => sql("SELECT typed, private FROM items").map((i) => [i.typed, i.private]);
  for (const date of [0, 200]) {
    await pc("POST import", { items: [copy("my salary is 11", date)] });
    assert.deepEqual(now(), [["my salary is 10", 1]]);
  }
  await pc("POST import", { items: [copy("my salary is 12", 400)] });
  assert.deepEqual(now(), [["my salary is 10", 1]], "an import never makes something public");
  await pc("POST import", { items: [copy("private my salary is 12", 400)] });
  assert.deepEqual(now(), [["my salary is 12", 1]]);
});

test("a long list says how much it leaves out, and a long answer comes in several messages", async () => {
  const links = (n) => Array.from({ length: 12 }, (_, i) => `https://site${n}-${i}.example/${"x".repeat(60)}`);
  for (let n = 0; n < 15; n++) await send({ text: `pizza ${n}\n${links(n).join("\n")}` });
  env.AI = { run: async () => ({ response: "NOTHING" }) };
  const found = await ask("pizza");
  assert.ok(found.length <= 4000, found.length);
  const shown = found.match(/^- pizza/gm).length;
  assert.ok(shown >= 3);
  assert.ok(found.endsWith(`\nand ${15 - shown} more`), found.slice(-80));
  assert.match(found, /\n {2}and 9 more links\n/);
  for (const link of found.match(/https:\S+/g)) assert.match(link, /x{60}$/);

  const long = Array.from({ length: 300 }, (_, i) => `line ${i} of a long answer`).join("\n");
  tg.calls.length = 0;
  await pc("POST message", { text: long });
  assert.ok(said().length > 1 && said().every((t) => t.length <= 4000));
  assert.equal(said().join("\n"), long);
  tg.calls.length = 0;
  await pc("POST message", { text: "x".repeat(9000) });
  assert.equal(said().join("").length, 9000);
});

test("a picture that becomes private while its album is collected takes the others along", async () => {
  for (const id of [1, 2]) await send({ message_id: id, media_group_id: "a", photo: [{ file_id: `f${id}` }] });
  older();
  const [first] = await items();
  await send({ message_id: 2, media_group_id: "a", photo: [{ file_id: "f2" }], caption: "private" }, "edited_message");
  assert.deepEqual(await pc("POST collected", first), { collected: false });
});

test("one bad report before the PC goes to sleep is no alarm", async () => {
  await pc("POST connect");
  await items();
  for (const claude of ["limit", "no_plan", "logged_out"]) {
    await pc("POST report", { ...good, claude });
    sql("UPDATE reports SET at = ?, bad_since = ?", ago(7), ago(7));
    await hour();
    assert.deepEqual(said(), []);
  }
});

test("a button that Telegram no longer accepts is not sent again and again", async () => {
  await send({ text: "show my websites" });
  globalThis.fetch = async () => Response.json({ ok: false });
  const press = () => worker.fetch(new Request("https://s.example/telegram", { method: "POST",
    headers: { "x-telegram-bot-api-secret-token": "h" }, body: JSON.stringify({ callback_query: { id: "1", from: { id: 7 },
      data: "note:1", message: { message_id: 2, chat: { id: 7 } } } }) }), env, {});
  assert.deepEqual([(await press()).status, (await press()).status], [200, 200]);
  assert.equal((await items())[0].kind, "text");
  env.STANDBY = true;
  assert.equal((await press()).status, 200);
});

test("a delivery error that is over is not told", async () => {
  await pc("POST connect");
  await items();
  Object.assign(tg.webhook, { last_error_date: Date.now() / 1000 - 600, last_error_message: "Read timeout", pending_update_count: 0 });
  await hour();
  assert.deepEqual(said(), []);
});

test("an answered question does not ask for the PC", async () => {
  await pc("POST connect");
  await send({ text: "websites?" });
  await items();
  sql("UPDATE seen SET pc_at = ?", ago(22 * 24));
  sql("UPDATE items SET created_at = ?, updated_at = ?", ago(30), ago(30));
  tg.calls.length = 0;
  await hour();
  await items();
  await hour();
  assert.deepEqual(said(), []);
  assert.match(JSON.parse(await send({ text: "/status" })).text, /Waiting for your PC: 0/);
});
