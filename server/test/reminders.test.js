// Reminders in the chat: set, asked for, changed, sent once, put off, repeated and taken back.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { chat, photo, voice } from "../dev/chat.js";
import worker from "../src/index.js";

const START = Date.parse("2026-12-24T10:00:00+05:30"), MINUTE = 60_000, HOUR = 60 * MINUTE; // a Thursday in India
mock.timers.enable({ apis: ["Date"], now: START });

function start(settings) {
  mock.timers.setTime(START);
  const c = chat(settings);
  // `chat` gives every message the time of its start.
  const send = c.send;
  c.send = (message, type) => send({ date: Math.floor(Date.now() / 1000), ...(typeof message === "string" ? { text: message } : message) }, type);
  c.reply = (to, message) => c.send({ reply_to_message: { message_id: to }, ...(typeof message === "string" ? { text: message } : message) });
  c.edit = (message) => c.send({ edit_date: Math.floor(Date.now() / 1000), ...message }, "edited_message");
  c.to = async (ms) => { mock.timers.setTime(ms); await worker.scheduled({ cron: "* * * * *" }, c.env); };
  c.all = () => c.sql("SELECT text, status, due FROM reminders ORDER BY id");
  c.edited = () => c.tg.calls.filter((call) => call.method === "editMessageText").at(-1);
  c.tap = (words, number = c.lastNumber()) => {
    const shown = c.buttons(c.edited()?.message_id === number ? c.edited() : c.tg.calls[number - 1001]).find((b) => b.text === words);
    assert.ok(shown, `a button ${words}`);
    return c.press(shown.callback_data, { message_id: number, chat: { id: c.id } });
  };
  return c;
}
const india = (time) => Date.parse(`${time}:00+05:30`);

test("a reminder is confirmed, is no note, and comes once at its time", async () => {
  const c = start();
  await c.send("remind me to call Raj on Friday at 5");
  assert.equal(c.last().text, "I'll remind you tomorrow, Friday 25 December, at 5:00 pm: call Raj");
  assert.deepEqual([c.sql("SELECT * FROM items"), c.asked.length], [[], 0], "no note, and no AI");
  await c.to(india("2026-12-25T16:59"));
  assert.equal(c.sent().length, 1, "not too early");
  await Promise.all([c.to(india("2026-12-25T17:00")), c.to(india("2026-12-25T17:00"))]);
  await c.to(india("2026-12-25T17:01"));
  assert.equal(c.sent().length, 2, "once, also with two runs at the same time");
  assert.equal(c.last().text, "Reminder: call Raj");
  assert.deepEqual(c.buttons(c.last()).map((b) => b.text), ["Done", "In 1 hour", "Tomorrow"]);
  assert.equal(await c.tap("Done"), "Done.");
  assert.deepEqual([c.edited().text, c.buttons(c.edited()), c.all()[0].status], ["Done: call Raj", [], "done"]);
  await c.to(india("2027-01-05T17:00"));
  await c.hour();
  assert.deepEqual(c.all(), [], "what is over is forgotten");
});

test("put off for an hour, to tomorrow, or with your own words", async () => {
  const c = start();
  await c.send("remind me in 10 minutes to call Raj");
  await c.to(START + 10 * MINUTE);
  const first = c.lastNumber();
  assert.equal(await c.tap("In 1 hour"), "I'll remind you today at 11:10 am.");
  assert.match(c.edited().text, /^I'll remind you today at 11:10 am: call Raj$/);
  await c.to(START + 70 * MINUTE);
  assert.equal(c.last().text, "Reminder: call Raj");
  assert.notEqual(c.lastNumber(), first);
  assert.match(await c.tap("Tomorrow"), /tomorrow, Friday 25 December, at 11:10 am/);
  await c.reply(c.lastNumber(), "make it Saturday at 6");
  assert.equal(c.last().text, "I'll remind you on Saturday 26 December at 6:00 pm: call Raj");
  await c.reply(c.lastNumber(), "remind me again in 2 hours");
  assert.equal(c.last().text, "I'll remind you today at 1:10 pm: call Raj");
  assert.equal(c.all().length, 1, "always the same one");
  assert.equal((await c.reply(c.lastNumber(), "cancel")).text, "Cancelled.");
  await c.to(START + 48 * HOUR);
  assert.deepEqual([c.all()[0].status, c.sql("SELECT * FROM items")], ["gone", []]);
});

test("without a time it asks, takes the answer, and never forgets it", async () => {
  const c = start();
  await c.send("remind me to call mom");
  assert.match(c.last().text, /^When should I remind you of this: call mom\n\n[^]*Otherwise I'll remind you tomorrow, Friday 25 December, at 9:00 am\.$/);
  assert.deepEqual(c.buttons(c.last()).map((b) => b.text), ["In 1 hour", "This evening", "Cancel"]);
  await c.send("Friday at 7 pm");
  assert.equal(c.last().text, "I'll remind you tomorrow, Friday 25 December, at 7:00 pm: call mom");
  await c.send("tomorrow");
  assert.equal(c.sql("SELECT typed FROM items")[0].typed, "tomorrow", "it was answered already, so this is a note");
  await c.send("remind me to buy milk");
  assert.match(await c.tap("This evening"), /today at 6:00 pm/);
  await c.send("remind me to water the plants");
  await c.send("they look dry");
  assert.equal(c.sql("SELECT COUNT(*) AS n FROM items")[0].n, 2);
  await c.to(india("2026-12-25T09:00"));
  assert.equal(c.last().text, "Reminder: water the plants", "no answer, so at the time it said");
});

test("a time that has passed is asked for again", async () => {
  const c = start();
  await c.send("remind me today at 9 am to call Raj");
  assert.match(c.last().text, /^When should I remind you of this: call Raj/);
  assert.match((await c.reply(c.lastNumber(), "today at 8 am")).text, /has passed already/);
});

test("it repeats until it is stopped, and does not catch up on what was missed", async () => {
  const c = start();
  await c.send("remind me every day at 9 to take pills");
  assert.equal(c.last().text, "I'll remind you every day at 9:00 am. The next one is tomorrow, Friday 25 December, at 9:00 am: take pills");
  await c.to(india("2026-12-25T09:00"));
  assert.equal(c.last().text, "Reminder: take pills\n\nAgain tomorrow, Saturday 26 December, at 9:00 am.");
  assert.equal(await c.tap("In 1 hour"), "I'll remind you today at 10:00 am.");
  assert.equal(c.all().length, 2, "that one once more, and the series goes on");
  await c.to(india("2026-12-25T10:00"));
  assert.equal(c.last().text, "Reminder: take pills");
  const before = c.sent().length;
  await c.to(india("2026-12-29T12:00"));
  assert.equal(c.sent().length, before + 1, "after days without a server one is enough");
  assert.match(c.last().text, /^Reminder: take pills\n\nThis was for Saturday 26 December at 9:00 am\. I could not send it in time\.\n\nAgain tomorrow, Wednesday 30 December, at 9:00 am\.$/);
  assert.equal(await c.tap("Done"), "Done.");
  await c.to(india("2026-12-30T09:00"));
  assert.match(c.last().text, /^Reminder: take pills/);
  assert.equal(await c.tap("Stop repeating"), "Cancelled.");
  await c.to(india("2027-01-05T09:00"));
  assert.equal(c.sent().length, before + 2);
  await c.send("remind me every 2 hours to drink water");
  assert.equal(c.all().length, 2, "that is not set as something else");
});

test("while Telegram cannot be reached it is tried again, later each time", async () => {
  const c = start();
  await c.send("remind me in 1 minute to leave");
  c.tg.down = true;
  for (let i = 1; i <= 20; i++) await c.to(START + i * MINUTE);
  assert.equal(c.sql("SELECT tries FROM reminders")[0].tries, 4, "after 1, 3, 7 and 15 minutes");
  c.tg.down = false;
  await c.to(START + 40 * MINUTE);
  assert.match(c.last().text, /^Reminder: leave\n\nThis was for today at 10:01 am/);
  await c.to(START + 90 * MINUTE);
  assert.equal(c.sent().length, 2);
});

test("a photo with such words is saved too, and the reminder shows it", async () => {
  const c = start({ ai: { see: () => "A bill" } });
  await c.send(photo({ message_id: 40, caption: "remind me to pay this on Monday" }));
  assert.equal(c.sql("SELECT kind FROM items")[0].kind, "photo");
  assert.match(c.sent()[0].text, /^I'll remind you on Monday 28 December at 9:00 am: pay this$/);
  assert.match(c.last().text, /^Saved your photo/);
  await c.send(photo({ message_id: 40, caption: "remind me to pay this on Monday" }));
  assert.equal(c.sent().length, 2, "sent twice by Telegram, done once");
  await c.to(india("2026-12-28T09:00"));
  assert.deepEqual(c.last().reply_parameters, { message_id: 40, allow_sending_without_reply: true });
  await c.send({ message_id: 41, text: "remind me tomorrow to read https://a.example/x" });
  assert.deepEqual([c.sql("SELECT kind, url FROM items").at(-1), c.last().text], [{ kind: "link", url: "https://a.example/x" }, "Saved your link."]);
});

test("\"remind me about this\" is about what you reply to, or what you sent last", async () => {
  const c = start();
  await c.send({ message_id: 50, text: "a nice cafe" });
  await c.send("remind me about this tomorrow");
  await c.reply(77, "remind me tomorrow");
  await c.send("remind me to call Raj tomorrow");
  assert.deepEqual(c.sql("SELECT about FROM reminders").map((r) => r.about), [50, 77, 0]);
});

test("spoken, it leaves no recording behind", async () => {
  const c = start({ ai: { hear: () => "Remind me to call Raj tomorrow at 5 p.m." } });
  await c.send(voice({ message_id: 60 }));
  assert.equal(c.last().text, "I'll remind you tomorrow, Friday 25 December, at 5:00 pm: call Raj");
  assert.deepEqual(c.sql("SELECT * FROM items"), []);
  await c.send(voice({ message_id: 60 }));
  assert.deepEqual([c.sent().length, c.all().length], [1, 1]);
  c.ai.hear = () => "make it six thirty pm";
  await c.send({ ...voice({ message_id: 61 }), reply_to_message: { message_id: c.lastNumber() } });
  assert.match(c.last().text, /6:30 pm: call Raj$/);
});

test("an edited message changes its reminder, or takes it away", async () => {
  const c = start();
  await c.send({ message_id: 70, text: "remind me to call Raj tomorrow at 5" });
  await c.edit({ message_id: 70, text: "remind me to call Raj tomorrow at 6" });
  assert.match(c.last().text, /at 6:00 pm: call Raj$/);
  assert.equal(c.all().length, 1);
  assert.match(c.all()[0].due, /T12:30/);
  const n = c.sent().length;
  await c.edit({ message_id: 70, text: "remind me to call Raj tomorrow at 6" });
  assert.equal(c.sent().length, n, "nothing new in it");
  await c.edit({ message_id: 70, text: "Raj's number is in the blue book" });
  assert.deepEqual([c.all(), c.sql("SELECT typed FROM items").length], [[], 1]);
  assert.match(c.edited().text, /cancelled, because you changed/);
  await c.edit({ message_id: 70, text: "remind me to call Raj on Monday" });
  assert.deepEqual([c.all().length, c.sql("SELECT id FROM items").length], [1, 1], "a note that becomes one is both");
});

test("a private one reaches no AI", async () => {
  const c = start({ ai: { think: () => '{"at": "2026-12-25 12:00"}' } });
  await c.send("private remind me to take my pills before lunch");
  assert.match(c.last().text, /^When should I remind you of this: take my pills before lunch/);
  assert.equal(c.asked.length, 0);
});

test("a time that is not understood is read by the free AI, and what it says is checked", async () => {
  const c = start({ ai: { think: () => '{"at": "2026-12-25 12:30"}' } });
  await c.send("remind me to call the bank before lunch tomorrow");
  assert.match(c.asked[0].prompt, /It is now Thursday, 2026-12-24 10:00/);
  assert.equal(c.last().text, "I'll remind you tomorrow, Friday 25 December, at 12:30 pm: call the bank before lunch");
  for (const at of ["2020-01-01 10:00", "2026-13-45 10:00", "2026-12-25 99:00", "2099-01-01 10:00", "soon", "", null, 5]) {
    c.ai.think = () => JSON.stringify({ at });
    await c.send("remind me to call the bank before lunch");
    assert.match(c.last().text, /^When should I remind you/, String(at));
  }
  const guest = start({ guest: true, ai: { think: () => { throw new Error("not for a guest"); } } });
  await guest.send("remind me to call the bank before lunch");
  assert.match(guest.last().text, /^When should I remind you/);
  assert.equal(guest.asked.length, 0);
});

test("the list, with a button for each", async () => {
  const c = start();
  assert.match((await c.send("/reminders")).text, /^No reminders are waiting/);
  for (let i = 1; i <= 25; i++) await c.send(`remind me in ${i} hours to do thing ${i}`);
  await c.send("show my reminders");
  const [one, two] = c.sent().slice(-2);
  assert.match(one.text, /^Your reminders:\n1\. do thing 1 \(today at 11:00 am\)\n2\. /);
  assert.deepEqual([c.buttons(one).length, c.buttons(two).length], [20, 5]);
  const press = c.buttons(one)[0];
  assert.equal(press.text, "Cancel 1");
  assert.equal(await c.press(press.callback_data), "Cancelled.");
  assert.equal(await c.press(press.callback_data), "That one is over already.");
  assert.match((await c.send("/status")).text, /Reminders: 24 \(send \/reminders\)/);
  for (const words of ["what are my reminders?", "list all my reminders", "mere reminders dikhao"]) {
    const n = c.sent().length;
    await c.send(words);
    assert.match(c.sent()[n]?.text ?? words, /^Your reminders/, words);
  }
  assert.deepEqual(c.sql("SELECT * FROM items"), []);
});

test("no more than 200 wait for one person", async () => {
  const c = start();
  c.env.DB.sqlite.exec(`WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200)
    INSERT INTO reminders (user_id, text, due, try_at, asked_at, created_at, updated_at) SELECT '7', 'x', '2099', '2099', 'x', 'x', 'x' FROM n`);
  assert.match((await c.send("remind me to call Raj tomorrow")).text, /which is the most\. Nothing was set/);
});

test("forwarded words set nothing, and other replies are messages like any other", async () => {
  const c = start();
  await c.send({ text: "remind me to call Raj tomorrow", forward_date: 1 });
  assert.deepEqual([c.all(), c.sql("SELECT * FROM items").length], [[], 1]);
  await c.send("remind me to call Raj tomorrow");
  await c.reply(c.lastNumber(), "his number is in the blue book");
  assert.equal(c.sql("SELECT * FROM items").length, 2);
});

test("while Cloudflare is down it is only saved, and set once it is back", async () => {
  const c = start();
  c.env.STANDBY = true;
  assert.match((await c.send({ message_id: 80, text: "remind me in 2 hours to call Raj" })).text, /^Saved\. Cloudflare is down, so I set the reminder once it works again/);
  assert.match((await c.send("/reminders")).text, /^Cloudflare is down/);
  const items = c.sql("SELECT * FROM items");
  const back = start();
  mock.timers.setTime(START + HOUR);
  await back.pc("POST import", { items });
  await back.pc("POST import", { items });
  assert.deepEqual([back.all().map((r) => [r.text, r.due]), back.sql("SELECT * FROM items")], [[["call Raj", new Date(START + 2 * HOUR).toISOString()]], []]);
  assert.equal(back.sent().length, 1);
});

test("a copy of the server holds them, and your own server may not read them", async () => {
  const c = start({ VPS_KEY: "v" });
  await c.send("remind me to call Raj tomorrow");
  assert.equal((await c.pc("GET backup?table=reminders")).rows.length, 1);
  const read = await worker.fetch(new Request("https://s.example/pc/backup?table=reminders", { headers: { authorization: "Bearer v" } }), c.env, {});
  assert.equal(read.status, 403);
});

test("a reply counts for every message about the reminder, not only the last", async () => {
  const c = start();
  await c.send("remind me every day at 9 to take pills");
  await c.to(india("2026-12-25T09:00"));
  const first = c.lastNumber();
  await c.to(india("2026-12-26T09:00"));
  assert.equal((await c.reply(first, "cancel")).text, "Cancelled.");
  assert.deepEqual([c.all()[0].status, c.sql("SELECT * FROM items")], ["gone", []]);
});

test("a second press on a button does nothing twice", async () => {
  const c = start();
  await c.send("remind me every day at 9 to take pills");
  await c.to(india("2026-12-25T09:00"));
  const number = c.lastNumber(), message = { message_id: number, chat: { id: c.id } };
  for (let i = 0; i < 2; i++) await c.press("remind:hour:1", message);
  assert.equal(c.all().length, 2);
  await c.to(india("2026-12-25T10:00"));
  assert.equal(c.sent().filter((m) => m.text === "Reminder: take pills").length, 1);
});

test("a new time for a repeated one: always, or only once more", async () => {
  const c = start();
  await c.send("remind me every day to take pills");
  await c.reply(c.lastNumber(), "make it 8 pm");
  assert.match(c.last().text, /^I'll remind you every day at 8:00 pm\. The next one is today at 8:00 pm: take pills$/);
  assert.equal(c.all().length, 1);
  await c.to(india("2026-12-24T20:00"));
  await c.reply(c.lastNumber(), "tomorrow at 7 am");
  assert.match(c.last().text, /tomorrow, Friday 25 December, at 7:00 am: take pills\n\nThis is once more\. It also still comes every day at 8:00 pm\.$/);
});

test("changes of the message that changed it count too", async () => {
  const c = start();
  await c.send("remind me to call Raj tomorrow");
  const number = c.lastNumber(), reply_to_message = { message_id: number };
  await c.send({ message_id: 90, text: "make it Friday at 6", reply_to_message });
  mock.timers.tick(5000);
  await c.edit({ message_id: 90, text: "make it Friday at 7", reply_to_message });
  assert.match(c.last().text, /7:00 am|7:00 pm/);
  assert.deepEqual([c.all().length, c.sql("SELECT * FROM items")], [1, []]);
  await c.send({ message_id: 91, text: "cancle", reply_to_message });
  mock.timers.tick(5000);
  await c.edit({ message_id: 91, text: "cancel", reply_to_message });
  assert.equal(c.all()[0].status, "gone");
});

test("an edit to something that cannot be says what stays", async () => {
  const c = start();
  await c.send({ message_id: 70, text: "remind me tomorrow at 5 to drink water" });
  assert.match((await c.edit({ message_id: 70, text: "remind me every 2 hours to drink water" })).text, /Your reminder stays as it was: tomorrow, Friday 25 December, at 5:00 pm\.$/);
});

test("a new time that could not be told is told when Telegram asks again", async () => {
  const c = start();
  await c.send({ message_id: 70, text: "remind me to call Raj tomorrow at 5" });
  c.tg.down = true;
  assert.equal((await c.edit({ message_id: 70, text: "remind me to call Raj tomorrow at 6" })).status, 500);
  c.tg.down = false;
  await c.edit({ message_id: 70, text: "remind me to call Raj tomorrow at 6" });
  assert.match(c.last().text, /at 6:00 pm: call Raj$/);
  const n = c.sent().length;
  await c.edit({ message_id: 70, text: "remind me to call Raj tomorrow at 6" });
  assert.equal(c.sent().length, n);
});

test("a photo or file called Reminders is saved", async () => {
  const c = start({ ai: { see: () => "A list" } });
  await c.send(photo({ caption: "Reminders" }));
  assert.equal(c.sql("SELECT kind FROM items")[0].kind, "photo");
});

test("a reply to a private reminder is private", async () => {
  const c = start({ ai: { think: () => '{"at": "2026-12-25 12:00"}' } });
  await c.send("private remind me to take my pills tomorrow at 5");
  const number = c.lastNumber();
  await c.reply(number, "remind me about the other pills before lunch instead");
  await c.reply(number, "the doctor said it is for the heart");
  assert.deepEqual([c.asked.length, c.sql("SELECT private FROM items")], [0, [{ private: 1 }]]);
});

test("what may be a note is one too, and a rule or an answer to a question stays that", async () => {
  const c = start();
  await c.send("yaad rakhna doodh wala subah 6 baje aata hai");
  assert.deepEqual([c.all().length, c.sql("SELECT * FROM items").length], [1, 1]);
  await c.send("yaad rakhna ki main Monday ko vrat rakhta hoon");
  assert.deepEqual([c.all().length, c.sql("SELECT * FROM memory").length], [1, 1]);
});

test("an unclear time is asked for if no AI reads it", async () => {
  const c = start();
  await c.send("remind me on Diwali at 5 pm to call mom");
  assert.match(c.last().text, /^When should I remind you of this/);
});

test("spoken words about \"this\" mean what was sent before", async () => {
  const c = start({ ai: { hear: () => "Remind me about this tomorrow at 5 pm" } });
  await c.send({ message_id: 50, text: "a nice cafe" });
  await c.send(voice({ message_id: 60 }));
  assert.equal(c.sql("SELECT about FROM reminders")[0].about, 50);
});

test("a change made while Cloudflare is down counts afterwards", async () => {
  const c = start();
  await c.send({ message_id: 70, text: "remind me to call Raj tomorrow at 5" });
  await c.send({ message_id: 71, text: "remind me to call Anna tomorrow at 5" });
  const during = async (messages) => {
    const v = start({ STANDBY: true });
    mock.timers.setTime(START + HOUR);
    for (const m of messages) assert.match((await v.edit(m)).text, /^Saved/);
    return v.sql("SELECT * FROM items");
  };
  const items = await during([{ message_id: 70, text: "remind me to call Raj today at 6 pm" }, { message_id: 71, text: "never mind about Anna" }]);
  globalThis.fetch = c.tg.fetch;
  for (let i = 0; i < 2; i++) await c.pc("POST import", { items });
  assert.deepEqual(c.all(), [{ text: "call Raj", status: "waiting", due: "2026-12-24T12:30:00.000Z" }]);
  assert.match(c.sent().at(-1).text, /today at 6:00 pm: call Raj|never/);
  assert.deepEqual(c.sql("SELECT typed FROM items"), [{ typed: "never mind about Anna" }]);
});

test("while Cloudflare is down a reminder asked as a question is not answered like one", async () => {
  const c = start({ STANDBY: true });
  assert.match((await c.send("can you remind me to leave in 20 minutes?")).text, /^Saved\. Cloudflare is down, so I set the reminder/);
});

test("an edit can make a reminder private, or take the words of a photo away", async () => {
  const c = start({ ai: { see: () => "A bill", think: () => "x" } });
  await c.send({ message_id: 70, text: "remind me to see the doctor tomorrow at 5" });
  await c.edit({ message_id: 70, text: "private remind me to see the doctor tomorrow at 5" });
  await c.reply(c.lastNumber(), "the doctor is called Rao, which day is he there?");
  assert.deepEqual([c.sql("SELECT private FROM reminders")[0].private, c.sql("SELECT private FROM items")[0].private, c.asked.length], [1, 1, 0]);
  await c.send(photo({ message_id: 71, caption: "remind me to pay this tomorrow at 5" }));
  await c.edit(photo({ message_id: 71 }));
  assert.equal(c.all().length, 1);
});

test("an edit into a reminder without a time asks for one, also long after the message", async () => {
  const c = start();
  await c.send({ message_id: 70, text: "remnd me to call Raj" });
  mock.timers.tick(20 * MINUTE);
  await c.edit({ message_id: 70, text: "remind me to call Raj" });
  assert.match(c.sent().at(-2)?.text + c.last().text, /When should I remind you/);
  mock.timers.tick(MINUTE);
  await c.send("Friday at 5 pm");
  assert.match(c.last().text, /tomorrow, Friday 25 December, at 5:00 pm: call Raj$/);
});

test("an older reply that Telegram sends again changes nothing", async () => {
  const c = start();
  await c.send("remind me to call Raj tomorrow at 5");
  const to = { reply_to_message: { message_id: c.lastNumber() } }, first = { message_id: 71, text: "8 pm", date: c.now, ...to };
  await c.send(first);
  mock.timers.tick(MINUTE);
  await c.send({ message_id: 72, text: "cancel", ...to });
  await c.send(first);
  assert.deepEqual([c.all()[0].status, c.sql("SELECT * FROM items")], ["gone", []]);
});

test("what is a reminder and a note is no question", async () => {
  const c = start();
  await c.send("don't forget to call Raj tomorrow at 5, ok?");
  assert.deepEqual([c.sql("SELECT kind FROM items"), c.asked.length], [[{ kind: "text" }], 0]);
});
