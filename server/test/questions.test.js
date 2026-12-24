// The PC asks what you want with something.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chat, photo, voice } from "../dev/chat.js";

const ask = (c, item = 1, text = "What is this for?") => c.pc("POST question", { item, text, guess: "a cafe in Food" });
const state = (c, n = 1) => c.item(n).question_status;
const waiting = async (c) => (await c.commands()).map((i) => [i.kind, i.path, i.text]);
const THANKS = "Thank you. Your PC files it with that on its next run.";

async function asked(settings) {
  const c = chat(settings);
  await c.send("Lotus momos near the station");
  await c.take(false);
  await ask(c);
  return { c, question: c.lastNumber() };
}

test("a question says what it is about, and is sent once", async () => {
  const { c } = await asked();
  assert.match(c.last().text, /^What is this for\?\n\nIf you skip, I save it as: a cafe in Food\n\nThis is about your note of \d{4}-\d\d-\d\d: Lotus momos near the station$/);
  assert.deepEqual(c.buttons(c.last()).map((b) => [b.text, b.callback_data]), [["Answer", "question:answer:1"], ["Skip", "question:skip:1"]]);
  const before = c.sent().length;
  assert.deepEqual([await ask(c), c.sent().length], [{ sent: true }, before]);
  await ask(c, 1, "x".repeat(900));
  assert.ok(c.last().text.startsWith("x".repeat(497) + "...\n"));
  assert.match((await c.send("/status")).text, /Waiting for your answer: 1/);
});

test("nothing private, unknown or answered is asked about, and at most three questions are open", async () => {
  const c = chat();
  for (const text of ["private pin", "one", "two", "three", "four"]) await c.send(text);
  const sent = async (id, text) => (await ask(c, id, text)).sent;
  assert.deepEqual([await sent(1), await sent(99), await sent("2"), await sent(2, "")], [false, false, false, false]);
  assert.deepEqual([await sent(2), await sent(3), await sent(4), await sent(5)], [true, true, true, false]);
  await c.press("question:skip:2");
  assert.deepEqual([await sent(2), await sent(5)], [false, true]);
  c.tg.calls.length = 0;
  c.sql("UPDATE items SET question_message = 0 WHERE id = 3 RETURNING 1");
  assert.deepEqual([await sent(3), c.sent().length], [true, 1], "it had not gone out");
});

test("a typed answer goes to the PC, once, and an edit replaces it", async () => {
  const { c, question } = await asked();
  const words = { message_id: 20, text: "for my office parties", reply_to_message: { message_id: question } };
  assert.equal((await c.send(words)).text, THANKS);
  assert.equal((await c.send(words)).text, THANKS);
  assert.deepEqual([await waiting(c), state(c), c.sql("SELECT * FROM items").length], [[["answer", "1", "for my office parties"]], "answered", 1]);
  await c.edit({ ...words, text: "for home" });
  assert.deepEqual(await waiting(c), [["answer", "1", "for home"]]);
  await c.edit({ ...words, text: "skip" });
  assert.deepEqual([await waiting(c), state(c)], [[["skip", "1", ""]], "skipped"]);
  assert.match((await c.reply(question, "it is also open late")).text, /^Got it, that is about the note/, "later words are joined");
});

test("Answer asks for the words, which may be spoken, and Skip needs none", async () => {
  const { c } = await asked({ ai: { hear: () => "For my office parties." } });
  await c.press("question:answer:1");
  assert.deepEqual([c.last().text, c.last().reply_markup], ["Type or say your answer.", { force_reply: true }]);
  const said = voice({ message_id: 30, reply_to_message: { message_id: c.lastNumber() } });
  assert.equal((await c.send(said)).text, THANKS);
  assert.equal((await c.send(said)).text, "ok");
  assert.deepEqual([await waiting(c), c.sql("SELECT * FROM items").length, c.env.FILES.files.size], [[["answer", "1", "For my office parties."]], 1, 0]);
  assert.equal(await c.press("question:skip:1"), "This question is closed.");

  const { c: d } = await asked();
  assert.equal(await d.press("question:skip:1"), "Fine. I'll save it with my best guess.");
  assert.deepEqual([await waiting(d), state(d)], [[["skip", "1", ""]], "skipped"]);
  for (const words of ["leave it", "I don't know.", "पता नहीं"]) {
    const { c: e, question } = await asked();
    assert.match((await e.reply(question, words)).text, /best guess/, words);
    assert.equal((await waiting(e))[0][0], "skip", words);
  }
});

test("an answer that was not heard is not lost, and you are asked to type it", async () => {
  const { c, question } = await asked();
  assert.match((await c.reply(question, voice())).text, /could not hear your answer, so please type it/);
  assert.deepEqual([state(c), c.item(2).kind, c.item(2).about], ["open", "voice", 0]);
  assert.equal((await c.reply(question, "for home")).text, THANKS);
});

test("private words, questions and forwarded messages are no answers", async () => {
  const { c, question } = await asked();
  assert.match((await c.reply(question, "private it is for Ravi")).text, /privately/);
  await c.reply(question, { text: "for home", via_bot: { id: 1 } });
  await c.reply(question, "? momos");
  assert.deepEqual([state(c), await waiting(c)], ["open", []]);
  const words = { message_id: 40, text: "for Ravi", reply_to_message: { message_id: question } };
  await c.send(words);
  await c.pc("POST memory", { learned: { item: 1, text: "Ravi likes momos" } });
  assert.match((await c.edit({ ...words, text: "private for Ravi" })).text, /privately/);
  assert.deepEqual([state(c), await waiting(c), c.sql("SELECT * FROM memory")], ["open", [], []], "the words are taken back");
  await c.send({ ...words, message_id: 41 });
  await c.pc("POST commands", { done: [{ id: (await c.commands())[0].id, ok: true }] });
  assert.match((await c.edit({ ...words, message_id: 41, text: "private for Ravi" })).text, /already used that answer/);
  assert.doesNotMatch(JSON.stringify(c.sql("SELECT * FROM commands")), /Ravi/);
});

test("more about the item, an edit or a finished note closes the question", async () => {
  const { c, question } = await asked();
  await c.reply(1, "it is for the office");
  assert.equal(state(c), "closed");
  assert.equal(await c.press("question:answer:1"), "This question is closed.");
  assert.deepEqual(await ask(c), { sent: true }, "with the new words it may be asked again");
  await c.edit({ message_id: 1, text: "Lotus momos, for the office" });
  assert.equal(state(c), "closed");
  await ask(c);
  await c.take();
  assert.equal(state(c), "closed");
  assert.match((await c.reply(question, "one more thing")).text, /^Saved|^Got it/);
});

test("/review sends the open questions again, and an answer to the new message counts", async () => {
  const { c } = await asked();
  assert.equal((await c.send("/review")).text, "ok");
  assert.match(c.last().text, /^What is this for\?/);
  assert.equal((await c.reply(c.lastNumber(), "for home")).text, THANKS);
  assert.equal((await c.send("/review")).text, "Nothing needs a decision.");
});

test("you hear when the PC could not use an answer", async () => {
  const { c, question } = await asked();
  await c.reply(question, "for home");
  await c.pc("POST commands", { done: [{ id: 1, ok: false, result: "the note is gone" }] });
  assert.equal(c.last().text, "Your PC could not use your answer: the note is gone");
});

test("a rule learned from an answer is shown, once, and can be undone", async () => {
  const { c, question } = await asked();
  await c.send("always use blue");
  const learned = { learned: { item: 1, text: "Momos are for office parties", replaces: [1, 77] } };
  await c.pc("POST memory", learned);
  assert.equal(c.sql("SELECT * FROM memory").length, 1, "without an answer nothing is learned");
  await c.reply(question, "for office parties");
  c.tg.calls.length = 0;
  const { rules } = await c.pc("POST memory", learned);
  assert.deepEqual(rules.map((r) => [r.kind, r.text]), [["learned", "Momos are for office parties"]]);
  await c.pc("POST memory", learned);
  assert.deepEqual(c.sent().map((s) => s.text), ['I\'ll remember: "Momos are for office parties"\nThis replaces: "always use blue"']);
  const items = c.sql("SELECT * FROM items").length;
  assert.equal(await c.press(c.buttons(c.last())[0].callback_data), "Not a rule any more.");
  await c.pc("POST memory", learned);
  assert.deepEqual([(await c.pc("GET memory")).rules.map((r) => r.text), c.sql("SELECT * FROM items").length], [["always use blue"], items]);
});

test("a guest is asked and answers too, and a spoken answer counts against their speech", async () => {
  const { c, question } = await asked({ guest: true, ai: { hear: () => "For home." } });
  c.sql("UPDATE people SET day = ?, speech = 600 RETURNING 1", c.sql("SELECT day FROM people")[0].day);
  assert.match((await c.reply(question, voice())).text, /please type it[^]*minutes of speech are used up/);
  c.sql("UPDATE people SET speech = 0 RETURNING 1");
  assert.equal((await c.reply(question, voice())).text, THANKS);
  assert.deepEqual([c.sql("SELECT speech FROM people")[0].speech, c.asked.length], [5, 1]);
});

test("forgetting an item takes the answer about it along", async () => {
  const { c, question } = await asked();
  await c.reply(question, "for Ravi");
  await c.pc("POST graph", { notes: [{ path: "Lotus.md", items: [1] }] });
  await c.pc("POST cards", { cards: [{ path: "Lotus.md", items: [1] }] });
  await c.press("card:sure", { message_id: c.lastNumber(), chat: { id: 7 } });
  assert.deepEqual((await waiting(c)).map(([kind]) => kind), ["forget"]);
  assert.deepEqual(c.sql("SELECT * FROM items"), []);
});

test("a photo without words is named by what was seen", async () => {
  const c = chat({ ai: { see: () => '{"shows": "a menu", "text": "idli"}' } });
  await c.send(photo());
  await ask(c);
  assert.match(c.last().text, /This is about your photo of [\d-]+: a menu$/);
});

test("an item made private takes along its question, the answer, corrections and what was learned", async () => {
  const { c, question } = await asked();
  await c.send("always use blue");
  await c.reply(question, "yes, hepatitis");
  await c.pc("POST memory", { learned: { item: 1, text: "Dr Mehta is about hepatitis", replaces: [1] } });
  await c.pc("POST cards", { cards: [{ path: "Mehta.md", items: [1] }] });
  await c.reply(c.lastNumber(), "it is hepatitis B");
  assert.equal((await waiting(c)).length, 2);
  await c.edit({ message_id: 1, text: "private Lotus momos" });
  assert.deepEqual([await waiting(c), c.item(1).question], [[], ""]);
  assert.deepEqual((await c.pc("GET memory")).rules.map((r) => r.text), ["always use blue"], "the rule it had replaced is back");
  for (const table of ["memory", "commands"]) assert.doesNotMatch(JSON.stringify(c.sql(`SELECT * FROM ${table}`)), /hepatitis/);
  assert.match((await c.reply(question, "and it is bad")).text, /privately/);

  const album = chat();
  for (let i = 0; i < 2; i++) await album.send(photo({ media_group_id: "a" }));
  await ask(album);
  await album.reply(album.lastNumber(), "for Ravi");
  await album.pc("POST memory", { learned: { item: 1, text: "Ravi" } });
  await album.edit({ ...photo({ media_group_id: "a", caption: "private" }), message_id: 2 });
  assert.deepEqual([await waiting(album), album.sql("SELECT * FROM memory"), album.item(1).question], [[], [], ""]);
});

test("an answer to an older copy of the question counts", async () => {
  const { c, question } = await asked();
  await c.send("/review");
  assert.equal((await c.reply(question, "for the diet plan")).text, THANKS);
  const { c: d } = await asked();
  await d.press("question:answer:1");
  const prompt = d.lastNumber();
  await d.press("question:answer:1");
  assert.equal((await d.reply(prompt, "for the diet plan")).text, THANKS);
  assert.deepEqual([await waiting(d), d.sql("SELECT * FROM items").length], [[["answer", "1", "for the diet plan"]], 1]);
});

test("other ways to say skip, and a question back", async () => {
  for (const words of ["idk", "skip please", "skip kar do", "pta nhi", "later", "baad me", "Skip it, please."]) {
    const { c, question } = await asked();
    assert.match((await c.reply(question, words)).text, /best guess/, words);
  }
  const { c, question } = await asked();
  assert.match((await c.reply(question, "which note?")).text, /^This is about your note of [\d-]+: Lotus momos near the station\n\nPlease reply again/);
  assert.deepEqual([state(c), await waiting(c), c.sql("SELECT * FROM items").length], ["open", [], 1]);
  assert.equal((await c.reply(question, "skip the sugar")).text, THANKS);
});
