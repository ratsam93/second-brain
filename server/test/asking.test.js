import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { problems } from "../dev/check-answers.mjs";
import { database, telegram } from "../dev/fakes.js";

const { default: worker } = await import("../src/index.js");
const { answer, find } = await import("../src/ask.js");
const { refersBack } = await import("../src/asked.js");
const { read } = await import("../src/lists.js");
const { asksAloud } = await import("../src/message.js");
const { check, model: vpsModel } = await import("../vps/standby.js");
const { graph, questions } = JSON.parse(readFileSync(new URL("questions.json", import.meta.url), "utf8"));

let env, tg, number, sent;
const realLog = console.log;
beforeEach(() => {
  env = { DB: database(), TELEGRAM_BOT_TOKEN: "t", WEBHOOK_SECRET: "h", PC_KEY: "k", OWNER_ID: "7" };
  tg = telegram();
  number = 0;
  sent = 1000;
  // Telegram gives every message it sends a number.
  globalThis.fetch = async (url, options) => {
    const response = await tg.fetch(url, options);
    return String(url).endsWith("/sendMessage") ? Response.json({ ok: true, result: { message_id: ++sent } }) : response;
  };
  console.log = () => {};
  return () => { console.log = realLog; };
});

const post = async (body, to = env) => (await worker.fetch(new Request("https://s.example/telegram", { method: "POST",
  headers: { "x-telegram-bot-api-secret-token": "h" }, body: JSON.stringify(body) }), to, { waitUntil: () => {} })).text();
const send = (message, type = "message") => post({ [type]: { message_id: ++number, chat: { id: 7 }, ...message } });
const press = (data, message) => post({ callback_query: { id: "1", from: { id: 7 }, data, message } });
const pc = async (route, body) => {
  const [method, path] = route.split(" ");
  return (await worker.fetch(new Request(`https://s.example/pc/${path}`, { method,
    headers: { authorization: "Bearer k" }, body: body && JSON.stringify(body) }), env, {})).json();
};
const said = () => tg.calls.filter((c) => c.method === "sendMessage");
const last = () => said().at(-1);
const buttons = (call = last()) => (call.reply_markup?.inline_keyboard ?? []).flat();
const button = (text) => buttons().find((b) => b.text === text)?.callback_data;
const ai = (reply) => { env.AI = { run: async (name, input) => (input.audio ? { text: reply(name, input) }
  : { response: reply(input.messages[0].content) }) }; };
const rows = (sql, ...values) => env.DB.sqlite.prepare(sql).all(...values);
const many = (n, extra = {}) => ({ notes: Array.from({ length: n }, (_, i) => ({ path: `p${i}.md`, title: `Place ${i}`, type: "place",
  city: "Jaipur", diet: "veg", saved: `2026-10-${String(1 + i % 28).padStart(2, "0")}`, ...extra })) });

test("the fixed questions find their notes without any model", async () => {
  await pc("POST graph", graph);
  const wrong = [];
  for (const one of questions) {
    const reply = await pc("POST ask", { question: one.question });
    const found = problems(one, reply);
    if (found.length) wrong.push([one.question, found, reply.answer]);
  }
  assert.deepEqual(wrong, []);
});

test("the check of answers notices what is missing, wrong or miscounted", () => {
  const reply = { answer: "Places: 2\n1. Niros", notes: ["Places/Tapri.md"] };
  assert.deepEqual(problems({ find: ["niros", "tapri"], total: 2 }, reply), []);
  assert.equal(problems({ find: ["Moz"], not: ["Niros"], total: 3 }, reply).length, 3);
});

test("a long list says how much it shows, and More brings the rest without a model", async () => {
  await pc("POST graph", many(63));
  ai(() => { throw new Error("no model for lists"); });
  await send({ text: "all veg places in Jaipur?" });
  assert.match(last().text, /^Places \(Jaipur, veg\): 63, showing 20 of 63\n1\. Place/);
  assert.deepEqual(buttons().map((b) => b.text), ["More", "Save as a note instead", "Wrong"]);
  const seen = new Set();
  for (let pages = 0; ; pages++) {
    for (const [, title] of last().text.matchAll(/\. (Place \d+)/g)) seen.add(title);
    if (!button("More")) break;
    assert.ok(pages < 4 && last().text.length <= 4000);
    await press(button("More"), { message_id: sent, chat: { id: 7 }, reply_markup: last().reply_markup });
  }
  assert.equal(seen.size, 63);
  assert.match(last().text, /showing 61 to 63 of 63/);
  await press("more:99:20");
  assert.match(tg.calls.at(-1).text, /no longer stored/);
  // Without buttons there is no next page, so the whole list comes at once.
  assert.equal((await pc("POST ask", { question: "all veg places in Jaipur" })).answer.match(/^\d+\. /gm).length, 63);
});

test("long rows make a page shorter, and none is skipped", async () => {
  await pc("POST graph", many(30, { url: `https://a.example/${"x".repeat(300)}` }));
  await send({ text: "all places?" });
  assert.ok(last().text.length <= 4000);
  const shown = last().text.match(/^\d+\. /gm).length;
  assert.ok(shown < 20);
  assert.match(last().text, new RegExp(`showing ${shown} of 30`));
  await press(button("More"));
  assert.match(last().text, new RegExp(`\n${shown + 1}\\. `));
});

test("only clear list questions are taken from the model", () => {
  const known = { cities: [{ city: "Jaipur", word: "jaipur" }, { city: "Mumbai", word: "mumbai" }],
    lists: [{ key: "marketing websites", name: "Marketing websites", word: "marketing websites" },
      { key: "seo tools", name: "SEO tools", word: "seo tools" }] };
  const at = (question, previous) => read(question, known, "2026-12-23", previous);
  for (const question of ["how many customers does Workhaven have", "how many customers do companies like Workhaven have",
    "which place in Jaipur has good light", "why did I save marketing websites", "which marketing websites did I drop",
    "all places without parking", "places in Jaipur or Mumbai", "show seo", "what is a good cafe", "chasma shop",
    "all the places that are good for a long quiet dinner"]) {
    assert.equal(at(question).filter, null, question);
  }
  const some = (question) => Object.fromEntries(Object.entries(at(question).filter).filter(([, v]) => v.length));
  const cases = {
    "Show my marketing website.": { list: "marketing websites", name: "Marketing websites" },
    "show my websites": { list: "marketing websites", name: "Marketing websites" },
    "all marketing websites about hooks": { list: "marketing websites", name: "Marketing websites", words: ["hooks"] },
    "how many vegetarian restaurants in jaipur": { type: "place", city: "Jaipur", diet: "veg", words: ["restaurant"] },
    "veg and non-veg places": { type: "place" },
    "what did I save today": { from: "2026-12-23", to: "2026-12-23" },
    "what did I save last week": { from: "2026-12-14", to: "2026-12-20" },
    "show my notes from the last 7 days": { from: "2026-12-17", to: "2026-12-23" },
    "places saved last month": { type: "place", from: "2026-11-01", to: "2026-11-30" },
    "companies since October": { type: "company", from: "2026-10-01" },
    "pichle hafte kitni jagah save ki": { type: "place", from: "2026-12-14", to: "2026-12-20" },
  };
  for (const [question, filter] of Object.entries(cases)) assert.deepEqual(some(question), filter, question);
  const previous = { filter: { type: "place", city: "Jaipur", diet: "", from: "", to: "", words: ["cafe"] } };
  assert.deepEqual(at("what about Mumbai?", previous).filter, { type: "place", city: "Mumbai", diet: "", from: "", to: "", words: ["cafe"] });
  assert.deepEqual(at("and veg places?", previous).filter, { list: "", name: "", type: "place", city: "Jaipur", diet: "veg", from: "", to: "", words: [] });
  assert.equal(at("and companies in Mumbai?", previous).filter.city, "Mumbai");
  const { city, diet } = at("and companies?", { filter: { ...previous.filter, diet: "veg" } }).filter;
  assert.deepEqual([city, diet], ["Jaipur", ""]);
  assert.deepEqual(at("only veg ones?", previous).filter.diet, "veg");
  assert.equal(at("which one is near the station?", previous).filter, null);
});

test("nothing found is said plainly, and a cut by a word is explained", async () => {
  await pc("POST graph", graph);
  assert.equal((await pc("POST ask", { question: "all non-veg places in Mumbai" })).answer,
    "I found nothing saved about that: Places (Mumbai, non-veg).");
  assert.match((await pc("POST ask", { question: "all restaurants in Jaipur" })).answer,
    /^Places \(Jaipur, mentions restaurant\): 2\n[^]*Not counted, because they do not mention restaurant: 4\.$/);
});

test("a worded answer says when it read only a part, and warns about its notes", async () => {
  await pc("POST graph", { ...many(9, { body: "parking" }), topics: [] });
  await pc("POST graph", { notes: [{ path: "p0.md", title: "Place 0", body: "parking parking", type: "place",
    issues: ["paid advert", { text: "old or new?", ask: true }] }] });
  ai((prompt) => (prompt.includes("Topic list") ? "{}" : `Place 0 ${prompt.match(/\[(\d)\] Place 0 /)[0].slice(0, 3)}`));
  const reply = await answer(env, "7", "parking", { all: true });
  assert.match(reply.text, /I read the 6 closest of 9 notes for this, so something may be missing\.\n\nBe careful: \[\d\] paid advert$/);
  assert.deepEqual([reply.notes, reply.found.length], [["p0.md"], 6]);
  assert.doesNotMatch((await answer(env, "7", "parking")).text, /closest/);
});

test("the newest facts come first", async () => {
  await pc("POST graph", { links: Array.from({ length: 90 }, (_, i) => ({ from: `Site ${i}`, rel: "in list", to: "Sites",
    since: `2026-0${1 + Math.floor(i / 10) % 9}-01` })) });
  const { edges } = await find(env.DB, "7", "sites", { topics: [], words: [], city: "", diet: "", past: false });
  assert.deepEqual([edges.length, edges[0].a, edges.some((e) => e.a === "Site 0")], [80, "Site 89", false]);
});

const place = (n, extra) => ({ path: `${n}.md`, title: n, type: "place", topics: ["Spectacles"], ...extra });
const optics = { topics: [{ name: "Spectacles", names: ["chasma"] }],
  notes: [place("Lens Corner", { body: "near the station" }), place("Eye Point", { body: "in the mall" }),
    { path: "t.md", title: "Station timings", body: "station station" }] };

test("a follow-up gets the last question and answer, a new question does not", async () => {
  await pc("POST graph", optics);
  let prompts = [];
  ai((prompt) => { prompts.push(prompt); return prompt.includes("Topic list") ? "{}" : "Lens Corner and Eye Point [1, 2]"; });
  await send({ text: "chasma?" });
  const first = sent;
  prompts = [];
  await send({ text: "Which one is near the station?" });
  assert.equal(prompts.length, 2);
  for (const p of prompts) assert.match(p, /earlier question: chasma\?\nIts answer: Lens Corner and Eye Point/);
  assert.match(prompts[1], /\] Lens Corner/);
  prompts = [];
  await send({ text: "where are the station timings?" });
  assert.doesNotMatch(prompts.join(), /earlier question:/);
  prompts = [];
  await send({ text: "station?", reply_to_message: { message_id: first } });
  assert.match(prompts[0], /earlier question: chasma\?/);
  env.DB.sqlite.exec("UPDATE asked SET created_at = '2026-01-01T00:00:00.000Z'");
  prompts = [];
  await send({ text: "Which one is cheaper?" });
  assert.doesNotMatch(prompts.join(), /earlier question:/, "more than 10 minutes ago");
});

test("a list is narrowed down by the next question", async () => {
  await pc("POST graph", graph);
  await send({ text: "places in Jaipur?" });
  assert.match(last().text, /^Places \(Jaipur\): 6/);
  await send({ text: "only veg ones?" });
  assert.match(last().text, /^Places \(Jaipur, veg\): 4/);
  await send({ text: "what about Mumbai?" });
  assert.match(last().text, /^Places \(Mumbai, veg\): 2/);
});

test("words that point back, and words that do not", () => {
  for (const text of ["which one is near the station", "and in mumbai", "what about delhi", "is it open", "how many",
    "unme se veg kaun sa hai", "uska address kya hai", "उनमें से सस्ता कौन सा है"]) assert.ok(refersBack(text), text);
  for (const text of ["which one of my marketing websites is best", "is there a cafe in jaipur", "how many places in jaipur",
    "that chasma shop", "what does it cost to use the seo tool from the reel", "use of hooks"]) assert.ok(!refersBack(text), text);
});

test("Wrong stores the mark, and the PC can read it", async () => {
  await pc("POST graph", optics);
  await send({ text: "chasma?" });
  assert.deepEqual((await pc("GET asked")).asked, []);
  const keyboard = last().reply_markup;
  await press(button("Wrong"), { message_id: sent, chat: { id: 7 }, reply_markup: keyboard });
  assert.deepEqual(tg.calls.at(-1).reply_markup.inline_keyboard.flat().map((b) => b.text), ["Save as a note instead"]);
  assert.equal(tg.calls.at(-2).text, "Marked as wrong.");
  const [one] = (await pc("GET asked")).asked;
  assert.deepEqual([one.question, one.notes.sort()], ["chasma?", ["Eye Point.md", "Lens Corner.md"]]);
  assert.match(one.answer, /Lens Corner/);
  await post({ callback_query: { id: "1", from: { id: 8 }, data: "wrong:1" } });
  assert.equal(tg.calls.filter((c) => c.method === "answerCallbackQuery").length, 1);
});

test("200 answers are kept, and none that repeats a deleted note or an edited question", async () => {
  await pc("POST graph", optics);
  await send({ text: "chasma?" });
  env.DB.sqlite.exec(`INSERT INTO asked (user_id, question, answer, created_at, wrong)
    WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 250) SELECT '7', 'q', 'a', 'x', i = 1 FROM n`);
  await send({ text: "chasma shop?" });
  assert.equal(rows("SELECT * FROM asked").length, 201, "and the one marked as wrong");
  await send({ message_id: 2, text: "private chasma shop" }, "edited_message");
  assert.deepEqual(rows("SELECT * FROM asked WHERE question = 'chasma shop?'"), []);
  await send({ text: "chasma?" });
  await pc("POST graph", { forget: ["Lens Corner.md"] });
  assert.deepEqual(rows("SELECT * FROM asked WHERE answer LIKE '%Lens%'"), []);
});

const voice = (duration = 9, extra = {}) => ({ voice: { file_id: "v", duration, mime_type: "audio/ogg" }, ...extra });

test("a spoken question is answered with the words heard, and can go back to being a recording", async () => {
  await pc("POST graph", optics);
  ai((name, input) => (input ? (assert.equal(name, "@cf/openai/whisper-large-v3-turbo"),
    assert.equal(atob(input.audio), "file bytes"), " Which chasma shop did I save? ") : "{}"));
  assert.equal(await send(voice()), "ok");
  assert.match(last().text, /^I heard: "Which chasma shop did I save\?"\n\n/);
  assert.deepEqual(rows("SELECT kind, typed FROM items").map((r) => [r.kind, r.typed]), [["question", "Which chasma shop did I save?"]]);
  await press(button("Save as a note instead"));
  env.DB.sqlite.exec("UPDATE items SET created_at = '2026-12-01T00:00:00.000Z'");
  const [item] = (await pc("GET items")).items;
  assert.deepEqual([item.kind, item.typed, item.as_note, item.own, item.own_text], ["voice", "", 1, true, false]);
});

test("every other recording stays as it is for the PC", async () => {
  let heard = 0, words = "Call Raj about the frames.";
  env.QUICK_LOOK = "off"; // it hears more, see understanding.test.js
  ai(() => { heard++; return words; });
  await send(voice());
  assert.match(last().text, /Saved your audio/);
  assert.equal(heard, 1);
  await send(voice(61));
  await send(voice(9, { caption: "private" }));
  await send(voice(9, { forward_date: 1 }));
  await send({ audio: { file_id: "song", duration: 9 } });
  assert.equal(heard, 1, "long, private, forwarded and music files are not listened to");
  env.STANDBY = true;
  await send(voice());
  assert.equal(heard, 1);
  env.STANDBY = false;
  words = "which shop?";
  env.AI = { run: async () => { throw new Error("busy"); } };
  await send(voice());
  assert.match(last().text, /Saved your audio/);
  assert.ok(rows("SELECT kind, typed FROM items").every((r) => r.kind === "voice"));
  assert.equal(rows("SELECT * FROM asked").length, 0);
});

test("only one clear question counts as asked aloud", () => {
  for (const text of ["Show my marketing websites.", "मेरी मार्केटिंग वेबसाइट दिखाओ।", "Jaipur mein veg cafe batao", "Where was that shop?"]) {
    assert.ok(asksAloud(text), text);
  }
  for (const text of ["", "Hello?", "Buy milk.", "I had an idea. Should we do weekly mails?", "Private, what is my PAN number?",
    "Can you drop Neil Patel from my list?", "Thank you."]) assert.ok(!asksAloud(text), text);
});

test("typing is shown, and a model that hangs does not hold the answer back", async (t) => {
  await pc("POST graph", optics);
  env.AI = { run: () => new Promise(() => {}) };
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.now() });
  let done = false;
  const work = send({ text: "chasma?" }).then(() => { done = true; });
  // Checking the secret takes real time, which must not count on a busy PC.
  while (!tg.calls.length) await new Promise((r) => setImmediate(r));
  let seconds = 0;
  for (; !done && seconds < 60; seconds++) {
    for (let i = 0; i < 40; i++) await Promise.resolve();
    await new Promise((r) => setImmediate(r));
    if (!done) t.mock.timers.tick(1000);
  }
  await work;
  assert.ok(seconds >= 20 && seconds <= 27, `${seconds} seconds`);
  assert.match(last().text, /not answering right now[^]*Lens Corner/);
  const typed = tg.calls.filter((c) => c.method === "sendChatAction");
  assert.ok(typed.length >= 5 && typed.every((c) => c.action === "typing"));
  assert.equal(tg.calls[0].method, "sendChatAction");
});

test("the VPS gets the earlier question and a time limit, and its sources are stored here", async () => {
  await pc("POST graph", optics);
  const CF = "https://cf.example", VPS = "https://vps.example", ctx = { waitUntil: () => {} };
  const vps = { ...env, DB: database(), STANDBY: true, PRIMARY_URL: CF, PUBLIC_URL: VPS };
  vps.AI = vpsModel(vps);
  Object.assign(env, { VPS_URL: VPS });
  ai((prompt) => (prompt.includes("Topic list") ? "{}" : "Lens Corner [1]"));
  const outside = globalThis.fetch, asks = [];
  globalThis.fetch = (url, options) => {
    if (String(url).startsWith(CF)) return worker.fetch(new Request(url, options), env, ctx);
    if (!String(url).startsWith(VPS)) return outside(url, options);
    if (options?.body) asks.push(JSON.parse(options.body));
    return worker.fetch(new Request(url, options), vps, ctx);
  };
  await check(vps);
  await send({ text: "chasma?" });
  await send({ text: "is it open?" });
  assert.equal(asks.length, 2);
  assert.deepEqual([asks[0].previous, asks[1].previous.question], [null, "chasma?"]);
  assert.ok(asks[1].seconds > 15 && asks[1].seconds <= 20);
  assert.equal(JSON.parse(rows("SELECT notes FROM asked")[0].notes).length, 1);
  assert.deepEqual(vps.DB.sqlite.prepare("SELECT * FROM asked").all(), []);
  await send({ text: "all places?" });
  assert.equal(asks.length, 2, "lists need no VPS");
});

test("a list says what it leaves out because the city or the food is not known", async () => {
  const at = (n, city, diet, topics = []) => ({ path: `${n}.md`, title: n.split("-")[0], type: "place", city, diet, topics });
  await pc("POST graph", { notes: [at("A", "Jaipur", "veg"), at("B", "Jaipur", "unknown"), at("C", "Pune", "unknown"),
    at("Blue-1", "Jaipur", "veg", ["Blue"]), at("Blue-2", "Delhi", "both", ["Blue"]), { path: "n.md", title: "n" }],
    topics: [{ name: "Coffee spots", kind: "list" }],
    links: ["Blue", "Sheet"].map((from) => ({ from, rel: "in list", to: "Coffee spots", note: "n.md", since: "2026-12-01" })) });
  const say = async (question) => (await pc("POST ask", { question })).answer;
  assert.match(await say("all veg places in Jaipur"), /^Places \(Jaipur, veg\): 2\n[^]*\n\nNot counted, because the city or food is not known: 1\.$/);
  assert.match(await say("all non-veg places in Jaipur"), /^I found nothing[^]*food is not known: 1\.$/);
  assert.match(await say("all coffee spots in Delhi"), /^Coffee spots \(Delhi\): 1\n1\. Blue[^]*city is not known: 1\.$/);
  assert.match(await say("all coffee spots in Jaipur"), /^Coffee spots \(Jaipur\): 1\n/);
  assert.doesNotMatch(await say("all places in Pune"), /Not counted/);
});

test("a recording that starts with private stays private, and listening can be switched off", async () => {
  let heard = 0;
  ai(() => { heard++; return "Private, what is my PAN number?"; });
  await send(voice());
  assert.match(last().text, /Saved your audio privately/);
  assert.deepEqual(rows("SELECT kind, private, status FROM items").map((r) => ({ ...r })), [{ kind: "voice", private: 1, status: "waiting" }]);
  await send({ message_id: 1, ...voice(9, { caption: "for the bank" }) }, "edited_message");
  assert.equal(rows("SELECT private FROM items")[0].private, 1, "another caption does not make it public");
  env.SPOKEN_QUESTIONS = "off";
  await send(voice());
  assert.equal(heard, 1);
});
