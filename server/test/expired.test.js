// Photos and recordings are deleted 10 days after they were sent, unless you keep them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chat, photo, voice } from "../dev/chat.js";
import { local, toItem } from "../src/message.js";

const DAY = 24 * 3600;
const age = (c, id, days) => c.sql("UPDATE items SET raw = json_set(raw, '$.date', ?) WHERE id = ? RETURNING 1", c.now - days * DAY, id);
const expired = async (c, ...ids) => (await c.pc("POST expired", { ids })).gone;

test("an old photo whose note is made goes, with our own copy, and the words stay", async () => {
  const c = chat({ ai: { see: () => '{"shows": "a menu", "text": "idli"}' } });
  await c.send(photo({ caption: "Lotus menu" }));
  await c.send(voice());
  await c.send("a thought");
  c.older(11);
  await c.take();
  assert.equal(c.env.FILES.files.size, 2);
  assert.deepEqual(await expired(c, 1, 2, 3, 99, "1"), [1, 2]);
  assert.equal(c.env.FILES.files.size, 0);
  const { file_id, file_key, file_gone, quick, typed, raw } = c.item(1);
  assert.deepEqual([file_id, file_key, file_gone, quick, typed], ["", "", local(new Date().toISOString(), "Asia/Kolkata").slice(0, 10), "a menu\nidli", "Lotus menu"]);
  assert.deepEqual(Object.keys(JSON.parse(raw)), ["message_id", "date", "chat", "from", "caption"]);
  assert.deepEqual(await expired(c, 1, 2), [1, 2], "the PC did not hear the answer");
  assert.equal((await c.pc("GET files/1")).error, "no file");
  assert.equal((await c.reply(1, "keep this photo")).text, `That photo was already removed on ${file_gone}.`);
  await c.reply(1, "closed on Monday");
  const [again] = await c.items();
  assert.deepEqual([again.id, again.has_file, again.file_gone, again.own_text, again.joined.length], [1, 0, file_gone, true, 1]);
});

test("what is newer, waiting, private, kept, asked about or another kind of file stays", async () => {
  const c = chat();
  await c.send(photo()); // 1: 10 days but one hour
  await c.send(photo()); // 2: not read
  await c.send(photo({ caption: "private" })); // 3
  await c.send(photo()); // 4: kept
  await c.send(photo()); // 5: a question
  await c.send({ document: { file_id: "d", file_name: "a.pdf" } }); // 6
  await c.send(photo({ media_group_id: "a" })); // 7: its album has a private one
  await c.send(photo({ media_group_id: "a", caption: "private" })); // 8
  await c.send(photo({ media_group_id: "b" })); // 9: its album is kept
  await c.send(photo({ media_group_id: "b", caption: "keep this photo" })); // 10
  await c.send(photo()); // 11: may go
  c.older(11);
  c.sql("UPDATE items SET status = 'done' WHERE id <> 2 RETURNING 1");
  age(c, 1, 10 - 1 / 24);
  c.sql("UPDATE items SET keep = 1 WHERE id = 4 RETURNING 1");
  c.sql("UPDATE items SET question_status = 'open' WHERE id = 5 RETURNING 1");
  assert.deepEqual(await expired(c, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11), [11]);
  assert.equal(c.sql("SELECT * FROM items WHERE file_id = ''").length, 1);
  age(c, 1, 10);
  assert.deepEqual(await expired(c, 1), [1]);
  assert.deepEqual(await c.pc("POST expired", { ids: null }), { gone: [] });
});

test("a card says when its photo goes, unless it is kept", async () => {
  const c = chat(), card = (path, item, file = "photo") => ({ path, title: path, items: [item], file });
  await c.send(photo());
  await c.send(voice());
  await c.send(photo({ caption: "keep this photo" }));
  const day = local(new Date((c.now + 10 * DAY) * 1000).toISOString(), "Asia/Kolkata").slice(0, 10);
  const text = async (one) => (await c.pc("POST cards", { cards: [one] }), c.last().text);
  assert.ok((await text(card("A.md", 1))).includes(`\nThe photo is deleted on ${day}, the note stays. To keep it, reply: keep this photo.\n`));
  assert.match(await text(card("B.md", 2, "audio")), /The audio is deleted on [\d-]+, the note stays\. To keep it, reply: keep this audio\./);
  for (const one of [card("C.md", 3), card("D.md", 1, ""), card("E.md", 1, "pdf")]) assert.doesNotMatch(await text(one), /deleted/);
  assert.deepEqual(await c.pc("POST cards", { cards: [card("A.md", 1)] }), { sent: 0 }, "the same card is not sent twice");
  const many = Array.from({ length: 6 }, (_, i) => card(`N${i}.md`, i === 1 ? 1 : 2));
  assert.match(await text(many[0]), /deleted/);
  await c.pc("POST cards", { cards: many.map((m) => ({ ...m, summary: "new" })) });
  assert.match(c.last().text, /Photos and recordings are deleted 10 days after you sent them/);
  await c.reply(c.lastNumber(), "2 keep this photo");
  assert.deepEqual([c.item(1).keep, (await c.commands()).map((i) => [i.kind, i.path])], [1, [["keep", "N1.md"]]]);
});

test("the recording of a spoken question goes after 10 days, its words stay", async () => {
  const c = chat({ ai: { hear: () => "Where are my lenses?", think: () => "{}" } });
  await c.send(voice());
  await c.send(voice());
  age(c, 1, 11);
  c.sql("INSERT INTO people (user_id, name, created_at, agreed_at) VALUES ('8', 'x', 'x', 'x') RETURNING 1");
  await c.hour();
  assert.deepEqual(c.sql("SELECT file_id, file_key, typed FROM items"), [{ file_id: "", file_key: "", typed: "Where are my lenses?" },
    { file_id: "v", file_key: "items/2", typed: "Where are my lenses?" }]);
  assert.equal(c.env.FILES.files.size, 1);
  assert.equal(await c.press("note:1"), "Saved as a note.");
  assert.deepEqual([c.item(1).kind, c.item(1).typed], ["text", "Where are my lenses?"]);
});

test("a photo that is sent again by an edit is not gone any more", async () => {
  const c = chat();
  await c.send(photo());
  c.older(11);
  await c.take();
  await expired(c, 1);
  await c.edit({ ...photo({ caption: "new" }), message_id: 1 });
  assert.deepEqual([c.item(1).file_gone, c.item(1).file_id], ["", "p"]);
});

test("a recording that was joined to a photo goes after 10 days too, its words stay", async () => {
  const c = chat({ ai: { hear: () => "This is the cafe near the office", think: () => '{"about": true}' } });
  await c.send(photo());
  await c.send(voice());
  await c.hour();
  assert.equal(c.item(2).file_id, "v");
  age(c, 2, 11);
  await c.hour();
  assert.deepEqual([c.item(2).file_id, c.item(2).file_key, c.item(2).quick], ["", "", "This is the cafe near the office"]);
  assert.deepEqual([...c.env.FILES.files.keys()], ["items/1"]);
  await c.edit({ ...voice({ caption: "nice" }), message_id: 2 });
  assert.equal(c.item(2).quick, "This is the cafe near the office");
  age(c, 2, 11);
  await c.hour();
  await c.press("split:2");
  assert.deepEqual([c.item(2).kind, c.item(2).typed], ["text", "nice\nThis is the cafe near the office"]);
});

test("a recording that only the PC heard as private becomes private here too", async () => {
  const c = chat({ ai: { hear: () => "" } });
  await c.send(voice());
  await c.pc("POST private", { ids: [1, "1", 99] });
  const { private: hidden, quick, status, updated_at } = c.item(1);
  assert.deepEqual([hidden, quick, status], [1, "", "waiting"]);
  await c.pc("POST private", { ids: [1] });
  assert.equal(c.item(1).updated_at, updated_at, "a second time changes nothing");
});

test("what was said about a recording becomes private with it when the PC heard private, and so does its album", async () => {
  const c = chat({ QUICK_LOOK: "off" });
  await c.send(voice({}, 300));
  await c.send("this is about my salary talk with Raj");
  assert.equal(c.item(2).about, 1);
  await c.take();
  await c.pc("POST private", { ids: [1] });
  assert.deepEqual(c.sql("SELECT private, about, status FROM items"), Array(2).fill({ private: 1, about: 0, status: "waiting" }));
  assert.equal(await c.press("split:2"), "Already decided.");
  assert.match((await c.reply(2, "and my bonus is 5 lakh")).text, /privately/);

  const album = chat({ QUICK_LOOK: "off" }), song = { audio: { file_id: "a", file_size: 9 }, media_group_id: "g" };
  for (let i = 0; i < 2; i++) await album.send(song);
  album.older();
  assert.equal((await album.take()).length, 2);
  await album.pc("POST private", { ids: [1] });
  const again = await album.take();
  assert.deepEqual(again.map((i) => [i.id, i.private]), [[1, 1], [2, 1]]);
  await album.pc("POST private", { ids: [1] });
  assert.deepEqual(await album.items(), [], "a second time changes nothing");
});

test("a photo that the other server took while this one was down is kept if you said so", async () => {
  const other = chat(), c = chat();
  await other.send(photo({ caption: "keep this photo" }));
  await other.send(photo({ caption: "a menu" }));
  await c.pc("POST import", { items: [other.item(1), other.item(2)] });
  assert.deepEqual([c.item(1).keep, c.item(2).keep], [1, 0]);
  const { message_id, chat: place, from, date } = JSON.parse(other.item(2).raw);
  const said = toItem({ message_id: message_id + 1, chat: place, from, date: date + 5, text: "keep this photo" });
  await c.pc("POST import", { items: [{ ...said, created_at: other.item(2).created_at }] });
  assert.deepEqual([c.item(2).keep, c.item(3)], [1, undefined], "also as a message of its own");
});

test("a search shows what is in a photo next to your own words about it", async () => {
  const c = chat({ ai: { see: () => '{"shows": "a menu of Lotus Cafe", "text": "idli"}', think: () => '{"about": true}' } });
  await c.send(photo());
  await c.send("I want to go there");
  c.ai.think = () => "{}";
  assert.match((await c.pc("POST ask", { question: "lotus idli" })).answer, /- I want to go there \(a menu of Lotus Cafe\) \| /);
});
