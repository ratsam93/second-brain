// "Remember that ...": rules, taking them back, and the page on the PC.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chat, voice } from "../dev/chat.js";
import { rule } from "../src/memory.js";
import worker from "../src/index.js";
import { database } from "../dev/fakes.js";

const active = (c) => c.sql("SELECT text FROM memory WHERE status = 'active' ORDER BY id").map((r) => r.text);
const undo = (c, call = c.last()) => c.press(c.buttons(call)[0].callback_data);

test("what teaches a rule and what is a note", () => {
  const cases = { "remember that I am vegetarian": ["about", "I am vegetarian"], "Remember: use short titles": ["instruction", "use short titles"],
    "Always put cafes in Work places": ["instruction", "Always put cafes in Work places"], "remember I'm allergic to nuts": ["about", "I'm allergic to nuts"],
    "From now on, file reels under Ideas.": ["instruction", "From now on, file reels under Ideas."], "yaad rakhna ki mera office Pune mein hai": ["about", "mera office Pune mein hai"],
    "याद रखो मैं शाकाहारी हूँ": ["about", "मैं शाकाहारी हूँ"] };
  for (const [words, [kind, text]] of Object.entries(cases)) assert.deepEqual(rule(words), { kind, text }, words);
  for (const words of ["remember to buy milk", "Remember when we met in Goa", "remember the day we met", "remember that day in Goa", "remember the milk",
    "remember", "always", "alwaysOn is a tool", "always open on Sunday?", "I always forget", `always ${"x ".repeat(300)}`, "private remember that I am ill", ""]) {
    assert.equal(rule(words), null, words);
  }
});

test("a rule is remembered once, can be edited, and undone it becomes a note", async () => {
  const c = chat();
  const words = { message_id: 50, text: "remember that I am vegetarian" };
  assert.equal((await c.send(words)).text, "ok");
  assert.equal(c.last().text, 'I\'ll remember: "I am vegetarian"');
  await c.send(words);
  assert.deepEqual([c.sent().length, active(c), c.sql("SELECT * FROM items")], [1, ["I am vegetarian"], []]);
  await c.edit({ message_id: 50, text: "remember that I am vegan" });
  assert.deepEqual([c.last().text, active(c)], ['I\'ll remember: "I am vegan"', ["I am vegan"]]);
  assert.equal(await undo(c), "Not a rule. Saved as a note.");
  assert.equal(await undo(c), "Already undone.");
  assert.deepEqual([active(c), c.sql("SELECT message_id, kind, typed FROM items")], [[], [{ message_id: 50, kind: "text", typed: "I am vegan" }]]);
  await c.edit({ message_id: 50, text: "remember that I eat fish" });
  assert.deepEqual([active(c), c.item(1).typed], [[], "remember that I eat fish"], "it is a note now");
});

test("a rule that is edited to something else or to private is gone", async () => {
  const c = chat();
  await c.send("remember that I am ill");
  assert.match((await c.edit({ message_id: 1, text: "private I am ill" })).text, /privately/);
  await c.send("always use blue");
  assert.equal((await c.edit({ message_id: 3, text: "blue paint" })).text, "Saved your note.");
  assert.deepEqual(c.sql("SELECT * FROM memory"), []);
  assert.deepEqual(c.sql("SELECT private, typed FROM items"), [{ private: 1, typed: "I am ill" }, { private: 0, typed: "blue paint" }]);
});

test("forwarded words, links and pictures teach nothing", async () => {
  const c = chat();
  await c.send({ text: "always use blue", forward_date: 1 });
  await c.send("always read https://a.example first");
  await c.send({ photo: [{ file_id: "p" }], caption: "always use blue" });
  assert.deepEqual([active(c), c.sql("SELECT * FROM items").length], [[], 3]);
});

test("a newer rule replaces the one it contradicts, and Undo brings that back", async () => {
  const c = chat({ ai: { think: () => '{"replaces": [1, 99]}' } });
  await c.send("remember that I am vegetarian");
  assert.equal(c.asked.length, 0, "nothing to compare with");
  await c.send("remember that I eat meat again");
  assert.match(c.asked[0].prompt, /1: I am vegetarian[^]*New rule: I eat meat again/);
  assert.match(c.last().text, /^I'll remember: "I eat meat again"\nThis replaces: "I am vegetarian"$/);
  assert.deepEqual(active(c), ["I eat meat again"]);
  await undo(c);
  assert.deepEqual(active(c), ["I am vegetarian"]);
  c.ai.think = undefined;
  await c.send("remember that I like tea");
  assert.deepEqual(active(c), ["I am vegetarian", "I like tea"], "a model that fails replaces nothing");

  const guest = chat({ guest: true, ai: { think: () => '{"replaces": [1]}' } });
  for (const text of ["always use blue", "always use green", "Always use blue."]) await guest.send(text);
  assert.deepEqual([active(guest), guest.asked.length], [["always use green", "Always use blue."], 0]);
});

test("a rule can be spoken, and the recording is not kept", async () => {
  const c = chat({ ai: { hear: () => "Remember that I am vegetarian." } });
  const said = voice({ message_id: 9 });
  assert.equal((await c.send(said)).text, "ok");
  assert.deepEqual([active(c), c.sql("SELECT * FROM items"), c.env.FILES.files.size], [["I am vegetarian."], [], 0]);
  assert.equal((await c.send(said)).text, "ok");
  assert.deepEqual([c.sent().length, c.sql("SELECT * FROM items"), c.asked.length], [1, [], 1], "Telegram sent it twice");
});

test("forget that rule takes away the newest or the one replied to, once", async () => {
  const c = chat();
  for (const text of ["always use blue", "always use big letters", "always use short names"]) await c.send(text);
  const first = c.sql("SELECT shown_message FROM memory")[0].shown_message;
  const words = { message_id: 60, text: "Forget that rule." };
  for (let i = 0; i < 2; i++) await c.send(words);
  assert.deepEqual([c.last().text, active(c)], ['Forgotten: "always use short names"', ["always use blue", "always use big letters"]]);
  assert.equal(await undo(c), "I remember it again.");
  assert.equal(active(c).length, 3);
  await c.reply(first, "forget");
  assert.equal(c.last().text, 'Forgotten: "always use blue"');
  assert.equal(c.sql("SELECT * FROM items").length, 0);
  assert.equal((await c.reply(12345, "forget")).text, "Saved your note.", "not a reply to a rule");
  await c.send("forget the instruction");
  await c.send("forget that rule");
  assert.equal((await c.send("forget that rule")).text, "There is no rule to forget.");
});

test("/memory lists every rule with a button of its own", async () => {
  const c = chat();
  assert.match((await c.send("/memory")).text, /^I remember nothing/);
  for (let i = 1; i <= 22; i++) await c.send(`always use color ${i}`);
  c.tg.calls.length = 0;
  await c.send("/memory");
  const [one, two] = c.sent();
  assert.match(one.text, /^What I remember, newest first:\n1\. always use color 22\n2\. always/);
  assert.match(two.text, /^21\. always use color 2\n22\. always use color 1$/);
  assert.deepEqual([c.buttons(one).length, c.buttons(two).map((b) => b.text)], [20, ["Forget 21", "Forget 22"]]);
  assert.equal(await c.press(c.buttons(two)[1].callback_data, { message_id: 5, chat: { id: 7 }, reply_markup: two.reply_markup }), "Forgotten.");
  assert.equal(c.last().text, 'Forgotten: "always use color 1"');
  assert.deepEqual(c.tg.calls.at(-1).reply_markup.inline_keyboard.flat().map((b) => b.text), ["Forget 21"], "the others stay");
});

test("200 rules are the most, and then the words are saved as a note", async () => {
  const c = chat();
  const { rules } = await c.pc("POST memory", { add: Array.from({ length: 230 }, (_, i) => ({ text: `rule ${i}`, kind: "instruction" })) });
  assert.equal(rules.length, 200);
  assert.match((await c.send("always use blue")).text, /^Saved as a note\. I already remember 200/);
  assert.equal(c.sql("SELECT * FROM items").length, 1);
  await c.pc("POST memory", { remove: rules.map((r) => r.id) });
  await c.pc("POST memory", { add: Array.from({ length: 200 }, (_, i) => ({ text: `more ${i}` })) });
  await c.pc("POST memory", { remove: (await c.pc("GET memory")).rules.map((r) => r.id) });
  assert.equal(c.sql("SELECT * FROM memory").length, 200, "those that are gone do not grow without end");
});

test("the page on the PC changes, takes away and adds rules, and doing it twice changes nothing", async () => {
  const c = chat();
  await c.send("remember that I am vegetarian");
  await c.send("always use blue");
  const change = { edit: [{ id: 1, text: "I am\nvegan" }, { id: 99, text: "x" }], remove: [2], add: [{ text: "I live in Pune", kind: "about" }, { text: " " }, { text: "y".repeat(900), kind: "?" }] };
  const { rules } = await c.pc("POST memory", change);
  assert.deepEqual(rules.map((r) => [r.kind, r.text.slice(0, 20)]), [["instruction", "y".repeat(20)], ["about", "I live in Pune"], ["about", "I am vegan"]]);
  assert.deepEqual([rules[0].text.length, Object.keys(rules[0])], [500, ["id", "kind", "text", "day"]]);
  assert.deepEqual(await c.pc("POST memory", change), { rules });
  assert.deepEqual(await c.pc("GET memory"), { rules });
});

test("the rules steer the answer, here and on your own server, which cannot read them itself", async () => {
  const c = chat({ VPS_KEY: "v", ai: { think: (p) => (p.includes("Topic list") ? "{}" : "Lens Corner [1]") } });
  await c.pc("POST graph", { notes: [{ path: "a.md", title: "Lens Corner" }] });
  await c.send("remember that I speak Hindi");
  await c.send("always answer in one line");
  await c.pc("POST ask", { question: "lens" });
  const [understand, answer] = c.asked.slice(-2).map((a) => a.prompt);
  assert.match(answer, /newest first:\n- always answer in one line\n- I speak Hindi\n[^]*never allow/);
  assert.doesNotMatch(understand, /Hindi\n- |one line/);

  const { fetch: outside } = c.tg, vps = { ...c.env, DB: database(), STANDBY: true, VPS_URL: "" }, asks = [];
  vps.DB.sqlite.exec("INSERT INTO notes (id, user_id, path, title, saved) VALUES (1, '7', 'a.md', 'Lens Corner', ''); INSERT INTO notes_fts (rowid, title) VALUES (1, 'Lens Corner')");
  vps.DB.sqlite.prepare("CREATE TABLE state (key TEXT PRIMARY KEY, value TEXT NOT NULL)").run();
  vps.DB.sqlite.prepare("INSERT INTO state VALUES ('copied', ?)").run(`mark:${c.sql("SELECT graph_at FROM stamps")[0].graph_at}`);
  c.env.VPS_URL = "https://vps.example";
  globalThis.fetch = (url, options) => {
    if (!String(url).startsWith("https://vps.example")) return outside(url, options);
    asks.push(JSON.parse(options.body));
    return worker.fetch(new Request(url, options), vps, {});
  };
  c.asked.length = 0;
  await c.pc("POST ask", { question: "lens" });
  assert.deepEqual(asks[0].memory, ["always answer in one line", "I speak Hindi"]);
  assert.match(c.asked.at(-1).prompt, /- always answer in one line\n- I speak Hindi/);
  const read = await worker.fetch(new Request("https://s.example/pc/backup?table=memory", { headers: { authorization: "Bearer v" } }), c.env, {});
  assert.equal(read.status, 403);
  assert.equal((await c.pc("GET backup?table=memory")).rows.length, 2);
});

test("thoughts, things without a word about them, lists and reminders are notes", () => {
  for (const words of ["always wanted to visit Goa", "Always loved this song", "Always Sunny in Philadelphia season 3", "Always a pleasure meeting Raj",
    "remember that restaurant near the lake", "remember that movie with the blue door", "remember that guy from the conference", "remember that place where we had dosa",
    "remember my passport tomorrow", "Remember:\n- passport\n- tickets", "yaad rakhna doodh lana hai", "yaad rakhna kal 5 baje meeting hai", "याद रखना दूध लाना है",
    "remember that this is the cafe Raj likes"]) assert.equal(rule(words), null, words);
  for (const words of ["remember that my blood group is B+", "remember that mom's birthday is 5 March", "remember that I have to pay rent on the 5th",
    "remember I parked at B2 level", "remember that Raj likes tea", "always answer in Hindi", "yaad rakho hamesha short title likhna"]) assert.ok(rule(words), words);
});

test("a fact that you told is found when you ask for it", async () => {
  const c = chat({ ai: { think: () => "{}" } }), ask = async (question) => (await c.pc("POST ask", { question })).answer;
  await c.send("remember that my blood group is B+");
  await c.send("remember I parked at B2 level");
  await c.send("always put cafes in Food");
  await c.send("what is my blood group?");
  assert.equal(c.last().text, 'You told me: "my blood group is B+"');
  assert.equal(await ask("where did I park?"), 'You told me: "I parked at B2 level"');
  assert.match(await ask("which cafes did I save?"), /^I found nothing/, "an order is no answer");
  assert.match(await ask("blood pressure medicine from Raj"), /^I found nothing/);
  await c.pc("POST graph", { notes: [{ path: "a.md", title: "Blood group chart" }] });
  c.ai.think = (p) => (p.includes("Topic list") ? "{}" : "A chart [1]");
  assert.match(await ask("blood group?"), /^A chart \[1\][^]*\n\nYou told me: "my blood group is B\+"$/);
});

test("made private, the words of a rule that is gone are deleted too", async () => {
  const c = chat();
  await c.send("remember that my pin is 4321");
  await c.press("memory:forget:1");
  await c.edit({ message_id: 1, text: "private remember that my pin is 4321" });
  assert.equal(await c.press("memory:back:1"), "I already remember it.");
  assert.deepEqual(c.sql("SELECT * FROM memory"), []);
});

test("a rule that is edited away gives back what it had replaced", async () => {
  const c = chat({ ai: { think: () => '{"replaces": [1]}' } });
  await c.send("always put cafes in Food");
  await c.send("always put cafes in Work");
  assert.deepEqual(active(c), ["always put cafes in Work"]);
  await c.edit({ message_id: 2, text: "put cafes in Work" });
  assert.deepEqual(active(c), ["always put cafes in Food"]);
});

test("a model that wants to replace many rules replaces none", async () => {
  const c = chat({ ai: { think: () => '{"replaces": []}' } });
  for (const color of ["red", "blue", "pink"]) await c.send(`always use ${color}`);
  c.ai.think = () => '{"replaces": [1, 2, 3]}';
  await c.send("always use short titles");
  assert.equal(active(c).length, 4);
  assert.doesNotMatch(c.last().text, /replaces/);
});

test("a rule that Telegram sends twice at the same moment is stored once and is no note", async () => {
  const c = chat({ ai: { think: () => new Promise((yes) => setTimeout(() => yes('{"replaces": []}'), 20)) } });
  await c.send("always use blue");
  const words = { message_id: 50, text: "always write short titles" };
  const said = await Promise.all([c.send(words), c.send(words)]);
  assert.deepEqual([said.map((s) => s.text), active(c).length, c.sql("SELECT * FROM items")], [["ok", "ok"], 2, []]);
});

test("a fact that answers only half of the question does not hide that nothing was found, and orders are no answers", async () => {
  const c = chat({ ai: { think: () => "{}" } }), ask = async (question) => (await c.pc("POST ask", { question })).answer;
  for (const text of ["my passport is with my mother", "Mark is my dentist"]) await c.send(`remember that ${text}`);
  await c.send("remember: put cafes in the list Work places");
  assert.equal(await ask("when does my passport expire?"), 'I found nothing saved about that.\n\nYou told me: "my passport is with my mother"');
  assert.equal(await ask("where is my passport?"), 'You told me: "my passport is with my mother"');
  assert.equal(await ask("show my cafes"), "I found nothing saved about that.");
  assert.equal(await ask("who is my dentist?"), 'You told me: "Mark is my dentist"');
});
