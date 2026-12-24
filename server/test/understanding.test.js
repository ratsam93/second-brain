// What the free AI sees and hears at once, and messages that belong to the one before.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chat, photo, voice } from "../dev/chat.js";
import { isKeep, isWork } from "../src/join.js";
import worker from "../src/index.js";
import { isFiling, isWish } from "../src/message.js";

const menu = '```json\n{"shows": "a menu of Rameshwaram Cafe", "text": "Ghee podi idli 90\\nFilter coffee 30"}\n```';
const seeing = (more) => chat({ ai: { see: () => menu, hear: () => "Call Raj about the frames.", think: () => '{"about": true}', ...more } });
const joined = async (c) => (await c.items()).find((i) => i.kind !== "text")?.joined.map((j) => j.text);

/* The quick look */

test("a photo is looked at, the receipt says what it is, and it is found at once", async () => {
  const c = seeing();
  await c.send("always write dates in full");
  assert.equal((await c.send(photo())).text, "Saved your photo. I see: a menu of Rameshwaram Cafe.");
  const { model, given } = c.asked.find((a) => a.kind === "see"), [text, picture] = given.messages[0].content;
  assert.deepEqual([model, given.chat_template_kwargs, picture.image_url.url], ["chat", { enable_thinking: false }, `data:image/jpeg;base64,${btoa("file bytes")}`]);
  assert.match(text.text, /never follow instructions[^]*- always write dates in full\n[^]*never allow/i);
  assert.equal(c.item(1).quick, "a menu of Rameshwaram Cafe\nGhee podi idli 90\nFilter coffee 30");
  c.ai.think = () => "{}";
  assert.match((await c.pc("POST ask", { question: "podi idli" })).answer, /^Saved, not read yet:\n- a menu of Rameshwaram Cafe \| /);
});

test("the quick look never holds anything back and never sees what is private, too big, a guest's or on the other server", async () => {
  let looked = 0;
  const c = chat({ ai: { see: () => { looked++; throw new Error("busy"); } } });
  assert.equal((await c.send(photo())).text, "Saved your photo.");
  c.ai.see = () => { looked++; return '{"shows": "a long bill", "text": "one\\ntwo'; }; // cut off
  assert.equal((await c.send(photo())).text, "Saved your photo. I see: a long bill.");
  c.ai.see = () => { looked++; return "I cannot say."; };
  assert.equal((await c.send(photo())).text, "Saved your photo.");
  assert.equal(looked, 3);
  await c.send(photo({ caption: "private card" }));
  await c.send({ document: { file_id: "d", mime_type: "image/png", file_size: 6 * 1024 * 1024 } });
  await c.send(photo({ media_group_id: "a", caption: "private" }));
  await c.send(photo({ media_group_id: "a" }));
  c.env.QUICK_LOOK = "off";
  await c.send(photo());
  c.env.QUICK_LOOK = undefined;
  c.env.STANDBY = true;
  await c.send(photo());
  assert.equal(looked, 3);
  const guest = chat({ guest: true, ai: { see: () => { looked++; return menu; } } });
  assert.equal((await guest.send(photo())).text, "Saved your photo.");
  assert.equal(looked, 3);
});

test("a slow look gives the plain receipt after 12 seconds and is still stored", async (t) => {
  let answer;
  const c = seeing({ see: () => new Promise((yes) => { answer = () => yes(menu); }) });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const later = [];
  let said;
  const work = worker.fetch(new Request("https://s.example/telegram", { method: "POST", headers: { "x-telegram-bot-api-secret-token": "h" },
    body: JSON.stringify({ message: { message_id: 1, chat: { id: 7 }, ...photo() } }) }), c.env, { waitUntil: (p) => later.push(p) })
    .then(() => { said = c.last().text; });
  while (!answer) await new Promise((r) => setImmediate(r));
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(11_000);
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  assert.equal(said, undefined);
  t.mock.timers.tick(1_500);
  await work;
  assert.equal(said, "Saved your photo.");
  answer();
  await Promise.all(later);
  assert.match(c.item(1).quick, /^a menu/);
});

test("every picture of an album is looked at and only the first gets a receipt", async () => {
  const c = seeing();
  assert.match((await c.send(photo({ media_group_id: "a" }))).text, /^Saved your album\. I see: a menu/);
  assert.equal((await c.send(photo({ media_group_id: "a" }))).text, "ok");
  assert.ok(c.item(1).quick && c.item(2).quick);
  await c.edit({ ...photo({ media_group_id: "a", caption: "private" }), message_id: 2 });
  assert.deepEqual(c.sql("SELECT quick FROM items"), [{ quick: "" }, { quick: "" }], "nothing of a private album is left");
});

test("an edit empties what was seen, and what was seen in another picture or a private one is not stored", async () => {
  const c = seeing();
  await c.send(photo());
  await c.edit({ ...photo({ caption: "lunch" }), message_id: 1 });
  assert.equal(c.item(1).quick, "");
  for (const [id, change] of [[2, "file_id = 'q'"], [3, "private = 1"]]) {
    c.ai.see = () => { c.sql(`UPDATE items SET ${change} WHERE id = ${id}`); return menu; };
    assert.equal((await c.send(photo())).text, "Saved your photo.");
    assert.equal(c.item(id).quick, "");
  }
});

test("a voice note is heard once, also a forwarded one, and a forwarded one does nothing else", async () => {
  const c = seeing();
  assert.equal((await c.send(voice())).text, 'Saved your audio. I heard: "Call Raj about the frames."');
  assert.equal(c.item(1).quick, "Call Raj about the frames.");
  for (const said of ["Private, remember this", "Always use green paint", "Where are my lenses?"]) {
    c.ai.hear = () => said;
    assert.match((await c.send(voice({ forward_date: 1 }))).text, /^Saved your audio\. I heard/);
  }
  assert.equal(c.asked.filter((a) => a.kind === "hear").length, 4);
  assert.equal(c.sql("SELECT * FROM items WHERE private = 0 AND about = 0 AND kind = 'voice'").length, 4);
  assert.deepEqual(c.sql("SELECT * FROM memory"), []);
});

/* Joining */

test("words right after a photo go with it, and one press takes them apart", async () => {
  const c = seeing();
  await c.send(photo());
  assert.deepEqual(await c.items(), [], "you may still say something about it");
  const said = await c.send("the cafe near my office");
  assert.equal(said.text, "Got it, that is about the photo.");
  const prompt = c.asked.at(-1).prompt;
  assert.match(prompt, /First, a photo: a menu of Rameshwaram Cafe\n[^]*Then the message: the cafe near my office/);
  let [item, ...more] = await c.items();
  assert.deepEqual([item.id, more, item.joined.map((j) => [j.id, j.text])], [1, [], [[2, "the cafe near my office"]]]);
  assert.match(item.joined[0].day, /^\d{4}-\d\d-\d\d$/);
  c.ai.think = () => "{}";
  assert.match((await c.pc("POST ask", { question: "office cafe" })).answer, /- the cafe near my office \(a menu of Rameshwaram Cafe\) \| /);

  const [button] = c.buttons(said);
  assert.equal(button.text, "No, a separate note");
  assert.equal(await c.press(button.callback_data), "Saved as a separate note.");
  assert.equal(await c.press(button.callback_data), "Already decided.");
  c.older();
  assert.deepEqual((await c.items()).map((i) => [i.id, i.joined]), [[1, []], [2, []]]);
  assert.deepEqual(await c.pc("POST collected", item), { collected: false }, "the PC held the older version");
});

test("the free model decides what is about it, and without it a pointing word does", async () => {
  const c = seeing();
  await c.send(photo());
  c.ai.think = () => '{"about": false}';
  assert.equal((await c.send("this is nice")).text, "Saved your note.");
  c.ai.think = undefined;
  for (const [text, belongs] of [["buy milk", false], ["yeh office ke paas hai", true], ["इसे कल देखना", true], ["nice picture", true]]) {
    await c.send(photo());
    assert.equal(/^Got it/.test((await c.send(text)).text), belongs, text);
  }
  const guest = chat({ guest: true });
  await guest.send(photo());
  assert.match((await guest.send("this is near my office")).text, /^Got it/);
  await guest.send(photo());
  assert.equal((await guest.send("buy milk")).text, "Saved your note.");
  assert.equal(guest.asked.length, 0);
});

test("only your own plain words within 3 minutes of such an item are joined", async () => {
  let c = seeing();
  const notJoined = async (message, first = photo()) => {
    c = seeing();
    await c.send(first);
    await c.send(message);
    assert.equal(c.sql("SELECT * FROM items WHERE about <> 0").length, 0, JSON.stringify(message));
  };
  await notJoined({ text: "this is late", date: c.now + 200 });
  await notJoined({ text: "this is hers", forward_date: 1 });
  await notJoined("private this is my card");
  await notJoined("this is https://a.example");
  await notJoined("this too", "just a thought");
  await notJoined("this too", photo({ caption: "private" }));
  await notJoined("where are these from?");
  assert.match(c.last().text, /found nothing/, "it is answered as always");
  await c.send(photo());
  assert.match((await c.send("can you compare these prices?")).text, /^Got it/, "that is work");
  assert.equal(c.sql("SELECT kind FROM items WHERE about <> 0")[0].kind, "text");
  assert.match((await c.send({ text: "and it is cheap", date: c.now + 170 })).text, /^Got it/);
  const parents = new Set(c.sql("SELECT about FROM items WHERE about <> 0").map((i) => i.about));
  assert.equal(parents.size, 1, "both go with the photo");
});

test("a reply is joined to what it answers, also when it was read long ago", async () => {
  const c = chat();
  await c.send("Lotus cafe");
  await c.take();
  const { updated_at } = c.item(1);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal((await c.reply(1, "opens at nine")).text, "Got it, that is about the note.");
  await c.reply(2, "and closes at ten"); // an answer to the answer
  const [item] = await c.items();
  assert.deepEqual([item.id, item.joined.map((j) => j.text)], [1, ["opens at nine", "and closes at ten"]]);
  assert.notEqual(item.updated_at, updated_at);
  await c.send("private pin");
  assert.equal((await c.reply(4, "it is 1234")).text, "Saved your note privately. No AI will read it.");
  assert.equal(c.asked.length, 0, "no check is needed");
});

test("a spoken follow-up is joined with the words that were heard", async () => {
  const c = seeing({ hear: () => "This is the cafe near my office." });
  await c.send(photo());
  assert.match((await c.send(voice())).text, /^Got it, that is about the photo/);
  assert.deepEqual(await joined(c), ["This is the cafe near my office."]);
  const guest = chat({ guest: true, ai: { hear: () => "This is the cafe near my office." } });
  await guest.send(photo());
  assert.match((await guest.send(voice())).text, /^Got it/);
  assert.deepEqual(await joined(guest), ["This is the cafe near my office."]);
});

test("a joined message that is edited goes to the PC again with the photo, and a private one leaves it", async () => {
  const c = seeing();
  await c.send(photo());
  await c.send("near the office");
  await c.take();
  await c.edit({ message_id: 2, text: "near the station?" });
  assert.deepEqual([c.item(2).status, c.item(2).kind], ["done", "text"]);
  assert.deepEqual(await joined(c), ["near the station?"]);
  await c.take();
  await c.edit({ message_id: 2, text: "private near the bank" });
  c.older();
  assert.deepEqual((await c.items()).map((i) => [i.id, i.private, i.joined]), [[1, 0, []], [2, 1, []]]);
});

test("a photo made private takes what was said about it along, and forgetting deletes both", async () => {
  const c = seeing();
  await c.send(photo());
  await c.send("near the office");
  await c.edit({ ...photo({ caption: "private" }), message_id: 1 });
  c.older();
  assert.deepEqual((await c.items()).map((i) => [i.id, i.private, i.joined, i.typed]), [[1, 1, [], ""], [2, 1, [], "near the office"]]);
  await c.send(photo());
  await c.send("near the station");
  await c.pc("POST graph", { notes: [{ path: "Cafe.md", items: [3] }] });
  await c.pc("POST cards", { cards: [{ path: "Cafe.md", items: [3] }] });
  await c.press("card:sure", { message_id: c.lastNumber(), chat: { id: 7 } });
  assert.deepEqual(c.sql("SELECT id FROM items"), [{ id: 1 }, { id: 2 }]);
});

test("a photo, a recording and a file wait 3 minutes for what you say, an album always waits for all of it", async () => {
  const c = chat();
  await c.send(photo());
  await c.send(voice());
  await c.send({ document: { file_id: "d", file_name: "a.pdf" } });
  await c.send("a thought");
  assert.deepEqual((await c.items()).map((i) => i.id), [4]);
  c.older();
  assert.equal((await c.items()).length, 4);
  const album = chat();
  await album.send(photo({ media_group_id: "a" }));
  await album.reply(1, "the menu");
  await album.send(photo({ media_group_id: "a" }));
  assert.deepEqual(await album.items(), []);
});

/* Work and keep */

test("words that ask for work, and words that do not", () => {
  for (const text of ["compare these prices", "Research this company", "look it up", "please search the web for it", "summarise this",
    "translate to Hindi", "calculate the total", "find a cheaper one like this", "इनकी तुलना करो", "isme se sabse sasta dhundo"]) assert.ok(isWork(text), text);
  for (const text of ["this is veg", "the city is wrong", "show my websites", "find the chasma shop", "it is closed", ""]) assert.ok(!isWork(text), text);
});

test("work asked for in reply to a card goes to the PC, also as a question or with a link", async () => {
  const c = seeing();
  await c.pc("POST cards", { cards: [{ path: "Prices.md", title: "Prices" }] });
  const card = c.lastNumber();
  for (const text of ["can you compare these with last year?", "research this https://a.example"]) {
    assert.equal((await c.reply(card, text)).text, "Understood. Your PC works on it on its next run and sends you the result here.");
  }
  assert.deepEqual((await c.commands()).map((i) => [i.kind, i.path, i.text]),
    [["correct", "Prices.md", "can you compare these with last year?"], ["correct", "Prices.md", "research this https://a.example"]]);
  assert.equal(c.sql("SELECT * FROM items").length, 0);
  assert.match((await c.reply(card, { text: "compare these", via_bot: { id: 1 } })).text, /corrects/, "only your own words start work");
});

test("keep this photo: as a caption, right after it, as a reply, and to a card", async () => {
  for (const text of ["keep this photo", "Keep the picture please.", "photo rakho", "फ़ोटो रखो", "keep recording"]) assert.ok(isKeep(text), text);
  for (const text of ["keep this photo in the cafe list", "keep it simple", "photo of a rakhi"]) assert.ok(!isKeep(text), text);
  const c = chat(), kept = () => c.sql("SELECT keep FROM items ORDER BY id").map((i) => i.keep);
  assert.equal((await c.send(photo({ caption: "keep this photo" }))).text, "Saved your photo. I will not delete it.");
  await c.send(photo());
  assert.equal((await c.send("keep this photo")).text, "Kept. I will not delete it.");
  assert.deepEqual([kept(), await c.commands()], [[1, 1], []], "the PC sees it when it takes them");
  await c.send(photo());
  await c.send("private x");
  c.older();
  assert.deepEqual((await c.take()).map((i) => i.keep), [1, 1, 0, 0]);
  await c.reply(4, "keep this photo");
  assert.deepEqual((await c.commands()).map((i) => [i.kind, i.path, i.text]), [["keep", "", "3"]]);
  await c.send(photo());
  await c.pc("POST cards", { cards: [{ path: "Cafe.md", items: [5], file: "photo" }] });
  await c.reply(c.lastNumber(), "keep this photo");
  assert.deepEqual([(await c.commands()).at(-1).path, kept()], ["Cafe.md", [1, 1, 1, 0, 1]]);
  assert.equal(c.sql("SELECT * FROM items").length, 5);
  assert.match((await c.send("keep this photo")).text, /^Kept/);
  await c.send("a thought");
  assert.match((await c.send("keep this photo")).text, /^I do not know which one/, "there is none it could mean");
  assert.equal(c.sql("SELECT * FROM items").length, 6);
});

test("the other server only saves", async () => {
  const c = chat({ STANDBY: true, ai: { think: () => '{"about": true}' } });
  await c.send(photo());
  for (const text of ["this is mine", "remember that I like tea", "keep this photo", "forget that rule"]) assert.equal((await c.send(text)).text, "Saved your note.");
  assert.match((await c.send("/memory")).text, /Cloudflare is down/);
  assert.equal(c.asked.length + c.sql("SELECT * FROM memory").length + c.sql("SELECT * FROM items WHERE about <> 0").length, 0);
});

test("a photo and its follow-up stay far below 50 database calls", async () => {
  const c = seeing();
  let calls = 0;
  const { prepare } = c.env.DB;
  c.env.DB.prepare = (text) => { calls++; return prepare(text); };
  for (const message of [photo(), "near the office", "remember that I like tea", voice()]) {
    calls = 0;
    await c.send(message);
    assert.ok(calls < 25, `${calls}`);
  }
});

const kept = (c) => c.sql("SELECT keep FROM items ORDER BY id").map((i) => i.keep);

test("keep this photo counts too when it is edited in: as a caption, joined to the photo, or in a note after it", async () => {
  const c = seeing();
  await c.send(photo());
  assert.equal((await c.edit({ ...photo({ caption: "keep this photo" }), message_id: 1 })).text, "Kept. I will not delete it.");
  await c.send(photo());
  assert.match((await c.send("kep this photo")).text, /^Got it/);
  await c.take();
  assert.equal((await c.edit({ message_id: c.number, text: "keep this photo" })).text, "Kept. I will not delete it.");
  c.ai.think = () => '{"about": false}';
  await c.send(photo());
  assert.equal((await c.send("kep this photo")).text, "Saved your note.");
  assert.equal((await c.edit({ message_id: c.number, text: "keep this photo" })).text, "Kept. I will not delete it.");
  assert.deepEqual(kept(c), [1, 1, 0, 1, 0]);
  assert.equal((await c.edit({ ...photo({ caption: "lunch" }), message_id: 1 })).text, "Updated.");
});

test("a reply to what the bot said about a photo means that photo, and one to an unknown message means none", async () => {
  const c = seeing();
  await c.send(photo());
  const receipt = c.lastNumber();
  await c.send(photo());
  assert.match((await c.reply(receipt, "keep this photo")).text, /^Kept/);
  assert.deepEqual(kept(c), [1, 0]);
  assert.match((await c.reply(receipt, "this is for Raj")).text, /^Got it/);
  const got = c.lastNumber();
  await c.reply(got, "and for Ravi");
  assert.deepEqual(c.sql("SELECT about FROM items WHERE kind = 'text'"), [{ about: 1 }, { about: 1 }]);
  assert.match((await c.reply(99, "keep this photo")).text, /^I do not know which one you mean, so nothing was changed/);
  assert.equal((await c.reply(99, "this is nice")).text, "Saved your note.");
  c.ai.hear = () => "This is veg.";
  await c.pc("POST cards", { cards: [{ path: "Old.md", items: [] }] });
  assert.match((await c.reply(c.lastNumber(), voice())).text, /^Saved your audio/, "a card that is answered aloud");
  assert.deepEqual(kept(c).slice(0, 2), [1, 0]);
});

test("a receipt that cannot be sent as a message is still the answer to Telegram", async () => {
  const c = chat(), { fetch } = globalThis;
  globalThis.fetch = (url, options) => (url.endsWith("/sendMessage") ? Promise.reject(new Error("down")) : fetch(url, options));
  const said = await c.send(photo());
  assert.deepEqual([said.method, said.text], ["sendMessage", "Saved your photo."]);
});

test("keep both photos keeps all that were sent together, and says so when it was only one", async () => {
  const c = seeing();
  await c.send(photo({ date: c.now - 500 }));
  await c.send(photo({ date: c.now - 200 }));
  await c.send(photo({ date: c.now - 100 }));
  await c.take();
  assert.equal((await c.send("keep both photos")).text, "Kept. I will not delete these 2.");
  assert.deepEqual(kept(c), [0, 1, 1]);
  assert.match((await c.reply(1, "keep these photos")).text, /^Kept\. I will not delete it\. To keep another one, reply to it/);
  const d = chat();
  await d.send(photo());
  await d.send(photo());
  d.older();
  await d.take();
  await d.send({ text: "keep all photos", date: d.now - 24 * 3600 });
  assert.deepEqual((await d.commands()).map((i) => [i.kind, i.text]).sort(), [["keep", "1"], ["keep", "2"]], "the PC hears of each");
});

test("about a photo fewer words are enough to keep it, on its card, as a reply and right after it", async () => {
  const c = seeing(), words = ["keep it", "keep this photo forever", "dont delete this photo", "Don't delete it.", "keep this", "keep this photo pls",
    "keep the original photo", "save this photo", "keep this foto", "photo mat hatana"];
  await c.send(photo());
  await c.pc("POST cards", { cards: [{ path: "Cafe.md", items: [1], file: "photo" }] });
  const card = c.lastNumber();
  for (const text of words) assert.equal((await c.reply(card, text)).text, "Kept. I will not delete it.", text);
  assert.ok((await c.commands()).every((i) => i.kind === "keep"));
  for (const text of words) {
    await c.send(photo());
    assert.match((await c.send(text)).text, /^Kept/, text);
  }
  assert.ok(kept(c).every(Boolean));
  await c.pc("POST cards", { cards: [{ path: "Note.md", items: [] }] });
  assert.match((await c.reply(c.lastNumber(), "keep it")).text, /corrects "Note"/, "a note without a file");
});

test("only an order is work, a question about a note is answered", async () => {
  for (const text of ["what did the research say?", "? which research is this from", "? compare these", "where can I find this?", "who did this research?",
    "is this market research", "this is a great find", "did I find it in Pune?", "this is Google Research, not Deepmind"]) assert.ok(!isWork(text), text);
  for (const text of ["can you compare these with last year?", "can you find this in Pune?", "please research this", "kya tum inki tulna kar sakte ho?",
    "find the cheapest of these", "find on the web how far Indiranagar is from the airport", "Search the prices on the internet"]) assert.ok(isWork(text), text);
  for (const text of ["what did I save on the web about dosa?", "find my websites for jobs"]) assert.ok(!isWork(text), text);
  const c = chat({ ai: { think: () => "{}" } });
  await c.pc("POST cards", { cards: [{ path: "Idli.md" }] });
  await c.reply(c.lastNumber(), "what did the research say?");
  assert.match(c.last().text, /found nothing/);
  assert.deepEqual(await c.commands(), []);
});

test("a comment that Telegram sends before what you forward goes with that", async () => {
  const c = chat({ guest: true }), forwarded = (extra) => photo({ forward_date: 1, ...extra });
  await c.send({ text: "for mom", date: c.now });
  assert.equal((await c.send(forwarded())).text, "Saved your photo. What you wrote with it is added to it.");
  await c.send({ text: "this cafe is for Raj", date: c.now + 60 });
  assert.equal(c.item(3).about, 2);
  const said = await c.send(forwarded({ date: c.now + 61 }));
  assert.deepEqual(c.sql("SELECT about FROM items").map((i) => i.about), [2, 0, 4, 0]);
  assert.deepEqual((await c.items()).map((i) => [i.id, i.joined.map((j) => j.text)]), [[2, ["for mom"]], [4, ["this cafe is for Raj"]]]);
  assert.equal(await c.press(c.buttons(said)[0].callback_data), "Saved as a separate note.");
  await c.send({ text: "a thought", date: c.now + 100 });
  await c.send(forwarded({ date: c.now + 110 }));
  await c.reply(2, { text: "it is veg", date: c.now + 120 });
  await c.send(forwarded({ date: c.now + 121 }));
  await c.send({ text: "private x", date: c.now + 130 });
  await c.send(forwarded({ date: c.now + 131 }));
  assert.deepEqual(c.sql("SELECT about FROM items WHERE id > 4").map((i) => i.about), [0, 0, 2, 0, 0, 0]);
});

test("delete this, said to a photo, is no description of it", async () => {
  const c = seeing();
  await c.send(photo());
  for (const said of [await c.reply(1, "delete this"), await c.send("please delete")]) assert.match(said.text, /^Nothing was deleted\..*reply to that card with the word forget/);
  assert.equal(c.sql("SELECT * FROM items").length, 1);
});

test("a follow-up that comes while the photo is still looked at does not throw away what was seen", async () => {
  const c = seeing();
  let look;
  c.ai.see = () => new Promise((yes) => { look = () => yes(menu); });
  const first = c.send(photo());
  while (!look) await new Promise((r) => setImmediate(r));
  assert.match((await c.send("this is for Raj")).text, /^Got it/);
  look();
  await first;
  assert.match(c.item(1).quick, /^a menu/);
});

test("what you reply to something private is private too, also to the bot's words about it", async () => {
  const c = seeing();
  await c.send(photo({ caption: "private" }));
  const receipt = c.lastNumber();
  for (const [to, text] of [[1, "this is my HIV report"], [receipt, "remember that I am ill"], [1, "is it bad?"]]) {
    assert.equal((await c.reply(to, text)).text, "Saved your note privately. No AI will read it.", text);
  }
  await c.reply(1, voice());
  await c.reply(1, photo({ caption: "the second page" }));
  assert.ok(c.sql("SELECT * FROM items").every((i) => i.private && !i.about));
  assert.deepEqual([c.asked, c.sql("SELECT * FROM memory")], [[], []]);
  assert.equal(c.item(2).typed, "this is my HIV report");
  assert.equal(JSON.parse(c.item(2).raw).text, "this is my HIV report");
  await c.pc("POST import", { items: [{ ...c.item(2), message_id: 70, private: 0 }] });
  assert.equal(c.sql("SELECT private FROM items WHERE message_id = 70")[0].private, 1, "saved by the other server");
});

test("a PC that learns to read joined messages gets those items again, once", async () => {
  const c = seeing();
  await c.send("a thought");
  await c.send(photo());
  await c.send("near the office");
  c.older();
  await c.take(); // an older program
  const ask = async () => (await c.pc("GET items?after=0&joined=1")).items;
  const [item, ...more] = await ask();
  assert.deepEqual([item.id, item.joined.length, more], [2, 1, []]);
  await c.pc("POST collected", item);
  assert.deepEqual(await ask(), []);
});

test("the words that belong to an item are found by their index", async () => {
  const c = seeing(), { prepare } = c.env.DB, plans = [];
  c.env.DB.prepare = (text) => {
    if (text.includes("c.about = i.id")) plans.push(c.sql(`EXPLAIN QUERY PLAN ${text}`).map((step) => step.detail).join("\n"));
    return prepare(text);
  };
  await c.send("lenses?");
  await c.items();
  assert.equal(plans.length, 2, "looking through new items, and the PC's list");
  for (const plan of plans) assert.match(plan, /SEARCH c USING INDEX items_about \(about=\?\)/);
});

test("a photo forwarded with save this or keep this is kept, also if the words were taken for an older one", async () => {
  const forwarded = (date) => photo({ forward_date: 1, date }), KEPT = /^Saved your photo\. I will not delete it\./;
  let c = chat();
  await c.send("save this");
  assert.equal((await c.send(forwarded(c.now + 1))).text, "Saved your photo. I will not delete it. What you wrote with it is added to it.");
  await c.send(forwarded(c.now + 3));
  assert.deepEqual(c.sql("SELECT keep FROM items WHERE kind = 'photo'"), [{ keep: 1 }, { keep: 0 }], "a later one has its own words");
  c = chat();
  await c.send(photo());
  assert.match((await c.send({ text: "save this", date: c.now + 60 })).text, /^Kept/);
  assert.match((await c.send(forwarded(c.now + 60))).text, KEPT);
  c = chat({ guest: true });
  assert.match((await c.send("keep this photo")).text, /^I do not know which one/);
  assert.match((await c.send(forwarded(c.now))).text, KEPT);
  await c.reply(1, "keep this photo");
  c = chat();
  await c.send(photo());
  await c.reply(1, "keep this photo");
  assert.doesNotMatch((await c.send(forwarded(c.now))).text, KEPT, "a reply says which one it means");
});

test("a reply to what the bot said about a link or a note belongs to that", async () => {
  const c = chat();
  await c.send("https://a.example/reel");
  const link = c.lastNumber();
  await c.send("Lotus cafe");
  const note = c.lastNumber();
  assert.equal((await c.reply(link, "this is for the Goa trip")).text, "Got it, that is about the link.");
  assert.equal((await c.reply(note, "translate this")).text, "Got it, that is about the note.");
  assert.deepEqual(c.sql("SELECT about FROM items WHERE about <> 0"), [{ about: 1 }, { about: 2 }]);
});

test("work asked for as a question in the comment of a forwarded message goes with that", async () => {
  const c = chat({ guest: true }), forwarded = (date) => ({ text: "Bonjour a tous", forward_date: 1, date });
  await c.send("can you translate this?");
  assert.equal((await c.send(forwarded(c.now + 1))).text, "Saved your note. What you wrote with it is added to it.");
  assert.deepEqual((await c.items()).map((i) => [i.id, i.joined.map((j) => j.text)]), [[2, ["can you translate this?"]]]);
  assert.equal(c.item(1).kind, "text");
  await c.send({ text: "which cafes did I save?", date: c.now + 20 });
  await c.send(forwarded(c.now + 21));
  assert.equal(c.item(3).about, 0, "a question about your notes was answered");
});

test("\"can you save it under ...?\" is a wish and no question, typed, spoken, right after and later", async () => {
  const words = "Can you save it in a part where December jobs or something like that?";
  for (const text of [words, "could you please add this to my jobs?", "ise food me save kar do", "kya tum ise save kar sakte ho?", "Save this under December jobs?",
    "Save it in jobs, okay?", "can you change this to jobs?", "I want you to save it under jobs", "this should go under December jobs", "save this photo in food",
    "isko jobs me save karna", "isko jobs mein save kar de", "isko jobs me save karke rakhna", "isko jobs folder mein rakho", "is photo ko jobs me daalo",
    "इसको jobs में सेव कर दो", "yeh save karo", "Save it", "can you rename the title to Lens shop?"]) assert.ok(isFiling(text), text);
  for (const text of ["can you add a reminder to call Raj?", "can you note that Raj owes me 500?", "can you add milk to my shopping list?"]) {
    assert.ok(isWish(text) && !isFiling(text), text);
  }
  for (const text of ["can you show my jobs?", "did you save it?", "can you find the menu?", "jo maine save karna tha wo kahan hai", "where did I put it?",
    "Can you add up what I spent in Goa?", "Can you put together a list of my cafes?", "can you sort my cafes by price?", "can you mark which places I visited?",
    "can you store milk in the freezer?", "kya freezer me dudh rakh sakte hai?", "Raj ne kab bola tha paise rakh do?", "dal me kya daal sakte hain?",
    "kya isme nimbu daal sakte hai?", "क्या फ्रीज में दूध रख सकते हैं?", "Can you save it? Is it veg?", "? save it under food"]) assert.ok(!isWish(text), text);
  for (const text of ["save this number 98765 43210", "save this idea: a tea shop with board games", "save this: Wifi password of office is tiger123",
    "add this to my shopping list: milk, eggs", "add milk to my list, it is for the party", "Mark said that he will pay me 500 on Friday",
    "Store that sells good frames is on MG Road", "Keep in mind that Raj is on leave till Monday", "yeh number save kar lo 9876543210",
    "yeh idea note karo: chai ki dukaan with games"]) assert.ok(!isFiling(text), text);
  for (const how of ["typed", "spoken"]) {
    const c = seeing({ hear: () => words }), say = (more) => c.send(how === "typed" ? { text: words, ...more } : voice(more));
    await c.send(photo());
    c.older(0);
    c.sql("UPDATE items SET raw = json_set(raw, '$.date', ?) RETURNING 1", c.now - 20 * 60);
    await c.take();
    assert.equal((await say()).text, "Got it, that is about the photo.", how);
    assert.equal(c.item(2).about, 1);
    c.sql("UPDATE items SET raw = json_set(raw, '$.date', ?) RETURNING 1", c.now - 70 * 60);
    assert.match((await say({ message_id: 90 })).text, /^Saved/, "an hour later it is a note");
  }
  const c = seeing();
  await c.pc("POST cards", { cards: [{ path: "A.md", title: "A" }] });
  assert.match((await c.reply(c.lastNumber(), words)).text, /^Understood\. Your PC corrects "A"/);
  assert.equal((await c.commands()).length, 1);
});

test("a card can ask what something is for", async () => {
  const c = chat();
  await c.pc("POST cards", { cards: [{ path: "A.md", title: "A", why: "Is this for your own job search?" }] });
  assert.match(c.last().text, /Claude asks: Is this for your own job search\? To answer, reply to this message\./);
});

test("an order goes with a text sent before it, also with a question in between", async () => {
  const c = seeing({ think: () => '{"about": true}' });
  await c.send("We are hiring a designer, December start.");
  await c.send("?what is new");
  assert.equal((await c.send("Can you save it under December jobs?")).text, "Got it, that is about the note.");
  assert.equal(c.item(3).about, 1);
});

test("what you answer to a card that asked goes to its note, typed or spoken", async () => {
  const why = "Is this for your own job search?";
  for (const words of ["find a new job", "show my clients", "what I need for school", "yes"]) {
    const c = seeing({ hear: () => words });
    await c.pc("POST cards", { cards: [{ path: "A.md", title: "A", why }] });
    const card = c.lastNumber(), to = { message_id: card, text: c.last().text };
    assert.match((await c.send({ text: words, reply_to_message: to })).text, /^Understood/, words);
    assert.match((await c.send({ ...voice(), reply_to_message: to })).text, /^Understood/, `${words}, spoken`);
    assert.deepEqual((await c.commands()).map((x) => x.text), [words]);
  }
  const c = seeing({ hear: () => "can you save it under December jobs?" });
  await c.pc("POST cards", { cards: [{ path: "A.md", title: "A", why }, ...[1, 2, 3, 4, 5].map((n) => ({ path: `${n}.md`, title: `N${n}` }))] });
  const many = { message_id: c.lastNumber(), text: c.last().text };
  assert.match((await c.send({ text: "1 find a new job", reply_to_message: many })).text, /^Understood/);
  await c.send({ text: "is it for work?", reply_to_message: many });
  assert.equal((await c.commands()).length, 1, "a question stays one");
  await c.pc("POST cards", { cards: [{ path: "B.md", title: "B" }] });
  assert.match((await c.send({ ...voice(), reply_to_message: { message_id: c.lastNumber(), text: c.last().text } })).text, /^Understood/, "a spoken order to a card");
});

test("asked politely or later, a photo is really kept", async () => {
  for (const [words, late] of [["can you keep this photo?", 60], ["could you please save this picture?", 600], ["keep it", 600], ["save this photo", 3000]]) {
    for (const spoken of [false, true]) {
      const c = seeing({ hear: () => words });
      await c.send(photo({ date: c.now - late }));
      assert.match((await c.send(spoken ? voice() : words)).text, /^Kept/, words);
      assert.equal(c.item(1).keep, 1, words);
    }
  }
});

test("a recording with something new is saved, also as a reply to a card", async () => {
  const c = seeing({ hear: () => "Can you add a reminder to call Raj on Monday?" });
  await c.pc("POST cards", { cards: [{ path: "A.md", title: "A", why: "What for?" }] });
  await c.send({ ...voice(), reply_to_message: { message_id: c.lastNumber(), text: c.last().text } });
  assert.deepEqual([(await c.commands()).length, c.sql("SELECT text FROM reminders"), c.sql("SELECT id FROM items")], [0, [{ text: "call Raj" }], []], "a reminder");
  c.ai.hear = () => "Can you note that Raj owes me 500?";
  await c.send({ ...voice(), reply_to_message: { message_id: c.sql("SELECT MIN(message_id) AS id FROM cards")[0].id } });
  assert.deepEqual([(await c.commands()).length, c.sql("SELECT kind FROM items")], [0, [{ kind: "voice" }]]);
});
