// The card that shows what became of something you saved, what you answer to it, and what the PC has to do then.

import { deleteMessages, key, titleOf } from "./graph.js";
import { local } from "./message.js";
import { ALBUM_PRIVATE, FILE_DAYS, filesToGo } from "./store.js";

const text = (value, most) => {
  const all = String(value ?? "").replace(/\s+/g, " ").trim();
  return all.length > most ? `${all.slice(0, most - 1).toWellFormed()}…` : all;
};
const list = (value) => (Array.isArray(value) ? value : []);
const DIGEST = 20;

// Every request of yours that the PC still has to carry out.
export async function waitingCommands(db, user) {
  const { results } = await db.prepare(
    "SELECT id, kind, path, text, sent FROM commands WHERE user_id = ? AND status = 'waiting' ORDER BY id LIMIT 50",
  ).bind(user).all();
  return results;
}

// `message`: the number of your message. Edited, it takes the place of what it said before, under a new
// number, so that the PC cannot report the older words as done.
export async function addCommand(db, user, { kind, path, text: words = "", sent, message = 0 }, now) {
  await db.batch([
    db.prepare("DELETE FROM commands WHERE user_id = ? AND message_id = ? AND message_id <> 0 AND (text <> ? OR path <> ?)")
      .bind(user, message, words, path),
    db.prepare(`INSERT INTO commands (user_id, kind, path, text, sent, created_at, message_id) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
       WHERE NOT EXISTS (SELECT 1 FROM commands WHERE user_id = ?1 AND kind = ?2 AND path = ?3 AND text = ?4 AND status = 'waiting')
       ON CONFLICT DO NOTHING`).bind(user, kind, path, words, sent, now, message),
  ]);
}

export const isCorrection = async (db, user, message) => Boolean(await db.prepare(
  "SELECT 1 FROM commands WHERE user_id = ? AND message_id = ?").bind(user, message).first());

// Takes a correction back. Returns the note if the PC was faster: then only the words here can go.
export async function dropCommand(db, user, message) {
  const [, { results: [late] }] = await db.batch([
    db.prepare("DELETE FROM commands WHERE user_id = ? AND message_id = ? AND status = 'waiting'").bind(user, message),
    db.prepare("UPDATE commands SET text = '', result = '' WHERE user_id = ? AND message_id = ? RETURNING path").bind(user, message),
  ]);
  return late?.path ?? "";
}

// "Try again" for everything that could not be read. Returns how many.
export async function retryAll(db, user, sent, now) {
  const { results } = await db.prepare(
    `INSERT INTO commands (user_id, kind, path, sent, created_at)
     SELECT ?1, 'retry', path, ?2, ?3 FROM notes n WHERE user_id = ?1 AND type = 'unread' AND status = 'current'
       AND NOT EXISTS (SELECT 1 FROM commands c WHERE c.user_id = ?1 AND c.kind = 'retry' AND c.path = n.path
         AND c.status = 'waiting') RETURNING id`).bind(user, sent, now).all();
  return results.length;
}

// `tell` sends the owner a message. It comes before the result is stored, so that after a failure the PC
// reports again and nothing goes untold. What worked shows by itself: a new card, or a note that is gone.
export async function finishCommands(db, user, done, tell) {
  const given = new Map(list(done).map((d) => [Number(d.id), { status: d.ok ? "done" : "failed",
    result: text(d.result, 1000), items: list(d.items).filter(Number.isInteger) }]));
  const { results: open } = await db.prepare(
    `SELECT id, kind, path FROM commands WHERE user_id = ? AND status = 'waiting' AND id IN (SELECT value FROM json_each(?))`,
  ).bind(user, JSON.stringify([...given.keys()])).all();
  const results = open.map((c) => ({ ...c, ...given.get(c.id) }));
  const items = results.filter((c) => c.kind === "forget").flatMap((c) => c.items);
  if (items.length) await db.batch(deleteMessages(db, user, items));
  const why = (c) => (c.result ? `: ${c.result}` : ".");
  const said = results.flatMap((c) => (c.status === "done" ? (c.kind === "forget" && c.result) || [] : {
    forget: `Your PC could not delete the note "${titleOf(c.path)}"${why(c)}\nPlease delete it by hand in Obsidian: ${c.path}`,
    correct: `Your PC could not correct "${titleOf(c.path)}"${why(c)}`,
    answer: `Your PC could not use your answer${why(c)}`,
    skip: `Your PC could not file what you skipped${why(c)}`,
    keep: `Your PC could not mark that file to be kept${why(c)}`,
    retry: `Your PC could not try "${titleOf(c.path)}" again${why(c)}` }[c.kind] ?? []));
  if (said.length) await tell(said.join("\n\n"));
  // The path and the result of what was forgotten hold the title, so they are not kept.
  await db.prepare(
    `UPDATE commands SET status = v.value->>'status',
       result = CASE WHEN commands.kind = 'forget' AND v.value->>'status' = 'done' THEN '' ELSE v.value->>'result' END,
       path = CASE WHEN commands.kind = 'forget' AND v.value->>'status' = 'done' THEN '' ELSE commands.path END
     FROM json_each(?2) v WHERE commands.user_id = ?1 AND commands.id = v.value->>'id' AND commands.status = 'waiting'`,
  ).bind(user, JSON.stringify(results.map(({ id, status, result }) => ({ id, status, result })))).run();
  return results.length;
}

const FOOD = { veg: "veg", "non-veg": "non-veg", both: "veg and non-veg" };

function describe(card) {
  const lists = list(card.lists).slice(0, 10).map((l) => text(l, 80)).filter(Boolean);
  return [text(card.title, 200) || titleOf(card.path), text(card.summary, 500),
    [card.city && `City: ${text(card.city, 60)}`, FOOD[card.diet] && `Food: ${FOOD[card.diet]}`].filter(Boolean).join(". "),
    lists.length && `In your lists: ${lists.join(", ")}`,
    text(card.why, 200) && `Claude asks: ${text(card.why, 200)} To answer, reply to this message.`,
    card.added && "Added to a note you already had. The buttons are about the whole note, with everything in it.",
    ...list(card.warnings).slice(0, 5).map((w) => `Check: ${text(w, 200)}`)].filter(Boolean).join("\n");
}

const short = (card, n) => [`${n}. ${text(card.title, 90) || titleOf(card.path)}`,
  [card.city, FOOD[card.diet], ...list(card.lists)].filter(Boolean).map((v) => text(v, 30)).slice(0, 3).join(", ")]
  .filter(Boolean).join(" | ") + (card.added ? " (added to an older note)" : "")
  + (text(card.why, 200) ? ` (Claude asks: ${text(card.why, 120)})` : "")
  + (list(card.warnings).length ? " (check it)" : "") + (card.archived ? " (archived)" : "");

export const BUTTONS = {
  saved: [[{ text: "Undo save", callback_data: "card:archive" }, { text: "Forget", callback_data: "card:forget" }]],
  archived: [[{ text: "Bring it back", callback_data: "card:restore" }, { text: "Forget", callback_data: "card:forget" }]],
  sure: [[{ text: "Yes, forget it", callback_data: "card:sure" }, { text: "No, keep it", callback_data: "card:keep" }]],
  undo: [[{ text: "Undo save", callback_data: "card:archive" }]],
};

const digest = async (words) => [...new Uint8Array(await crypto.subtle.digest("SHA-256",
  new TextEncoder().encode(words)))].map((b) => b.toString(16).padStart(2, "0")).join("");

export const remember = (db, user, message, shown, now) => db.prepare(
  `INSERT OR REPLACE INTO cards (user_id, message_id, pos, path, items, mark, sent_at)
   SELECT ?1, ?2, value->>'pos', value->>'path', value->>'items', value->>'mark', ?3 FROM json_each(?4)`,
).bind(user, message, now, JSON.stringify(shown)).run();

// The photo or recording of a note is deleted some days after it was sent. Null if this note has none, or it is kept.
async function fileOf(db, user, card, zone) {
  if (!["photo", "audio"].includes(card.file)) return null;
  const [first] = await filesToGo(db, user, JSON.parse(card.items));
  return first ? { ...card, goes: local(new Date((first.sent + FILE_DAYS * 24 * 3600) * 1000).toISOString(), zone).slice(0, 10) } : null;
}
const goesText = ({ file, goes }) => `\nThe ${file} is deleted on ${goes}, the note stays. To keep it, reply: keep this ${file}.`;

// `send` sends one message and returns it. Each is written down at once, so that after a failure
// the PC can send the same cards again and only the missing ones go out.
export async function sendCards(db, user, given, send, now, zone) {
  const cards = await Promise.all(list(given).filter((c) => c?.path && !c.private).map(async (c) => {
    const said = describe(c);
    return { ...c, said, path: String(c.path), items: JSON.stringify(list(c.items).filter(Number.isInteger)), mark: await digest(said) };
  }));
  const asked = JSON.stringify(cards.map(({ path, items, mark }) => ({ path, items, mark })));
  const [{ results: old }, { results: hidden }, { results: archived }] = await db.batch([db.prepare(
    `SELECT path, mark FROM cards c WHERE user_id = ?1 AND sent_at > ?2 AND mark IN (SELECT value->>'mark' FROM json_each(?3))
       AND NOT EXISTS (SELECT 1 FROM commands x WHERE x.user_id = ?1 AND x.path = c.path AND x.created_at > c.sent_at)
     UNION SELECT path, '' FROM commands WHERE user_id = ?1 AND kind = 'forget' AND status <> 'done'`,
  ).bind(user, new Date(Date.parse(now) - 3600_000).toISOString(), asked),
  // Made private while the PC was busy with it.
  db.prepare(`SELECT DISTINCT v.value->>'path' AS path FROM json_each(?2) v, json_each(v.value->>'items') j
    JOIN items i ON i.id = j.value WHERE i.user_id = ?1 AND ${ALBUM_PRIVATE}`).bind(user, asked),
  db.prepare(`SELECT path FROM notes WHERE user_id = ?1 AND status = 'archived'
    AND path IN (SELECT value->>'path' FROM json_each(?2))`).bind(user, asked)]);
  const seen = new Set([...old.map((c) => c.path + c.mark), ...hidden.map((c) => c.path)]);
  const away = new Set(archived.map((n) => n.path));
  const fresh = cards.filter((c) => !seen.has(c.path + c.mark) && !seen.has(c.path))
    .map((c) => ({ ...c, archived: away.has(c.path) }));
  const row = (card, pos) => ({ pos, path: card.path, items: card.items, mark: card.mark });
  if (fresh.length <= 5) {
    for (const card of fresh) {
      const file = await fileOf(db, user, card, zone);
      const { message_id } = await send({ text: `${card.said}${
        card.archived ? "\nThis note is archived, so answers do not use it." : ""}${file ? goesText(file) : ""}\n\nSomething wrong? Reply to this message and say what.`,
        reply_markup: { inline_keyboard: card.archived ? BUTTONS.archived : BUTTONS.saved } });
      await remember(db, user, message_id, [row(card, 0)], now);
    }
  } else {
    for (let i = 0; i < fresh.length; i += DIGEST) {
      const part = fresh.slice(i, i + DIGEST);
      const { message_id } = await send({ text: `Filed ${part.length} things:\n${part.map((c, n) => short(c, n + 1)).join("\n")}`
        + (part.some((c) => ["photo", "audio"].includes(c.file)) ? `\n\nPhotos and recordings are deleted ${FILE_DAYS} days after you sent them, the notes stay. To keep one, reply such as: 2 keep this photo.` : "")
        + "\n\nSomething wrong? Reply with its number and say what, such as: 2 this is veg. Or: 2 undo. Or: 2 forget." });
      await remember(db, user, message_id, part.map((c, n) => row(c, n + 1)), now);
    }
  }
  return fresh.length;
}

export const cardsAt = async (db, user, message) => (await db.prepare(
  "SELECT pos, path, items FROM cards WHERE user_id = ? AND message_id = ? ORDER BY pos").bind(user, message).all()).results;

// Did the card that this message replies to ask something? `pos`: its number, if the card shows several notes.
export const asked = (message, pos) => String(message.reply_to_message?.text ?? "").split("\n")
  .some((line) => (pos ? line.startsWith(`${pos}. `) && line.includes("(Claude asks: ") : line.startsWith("Claude asks: ")));

export const messagesOf = async (db, user, path) => (await db.prepare(
  "SELECT message_id FROM cards WHERE user_id = ? AND path = ? AND pos = 0 ORDER BY message_id DESC LIMIT 10",
).bind(user, path).all()).results.map((c) => c.message_id);

const setOf = (words) => new Set(words.split(/\s+/).map(key));
const POLITE = setOf(`please pls it this that note the save card completely number and both isko ise isse yeh ye para na aur dono
  kar kr karo karna karke karde kardo kardena krdo krde krna do dena de dijiye
  इसे इसको यह ये कर करो करना दो देना दीजिए और`);
const WISHES = new Map([["undo", "undo"], ["cancel", "undo"], ...`forget delete remove erase hata hatao hatado hatana hatade
  hatadena mita mitao mitado mitana mitade हटा हटाओ हटाना हटादो मिटा मिटाओ मिटाना मिटादो डिलीट`
  .split(/\s+/).map((w) => [key(w), "forget"]),
  ...["nahi chahiye", "nahin chahiye", "नहीं चाहिए"].map((w) => [key(w), "forget"])]);

// "delete", "please forget this", "isko hata do". With anything more it is a correction.
export function wish(words) {
  const rest = key(words).split(" ").map((w) => w.replace(/\.+$/, "")).filter((w) => w && !POLITE.has(w));
  return WISHES.get(rest.join(" ")) ?? "";
}

const THANKS = setOf(`thanks thank you thankyou thx ty ok okay okk k cool super nice great perfect acha accha achha theek thik hai
  shukriya dhanyavad dhanyavaad धन्यवाद शुक्रिया ठीक है अच्छा`);
// "ok", "thanks" or only a smiley.
export const isThanks = (said) => key(said.replace(/[\uFE0E\uFE0F]/g, "")).split(" ")
  .every((w) => !w || THANKS.has(w.replace(/\.+$/, "")));

// Which note of the message is meant, and what is said about it: {path, items, words}. {ask}: what to ask back.
// Null: the message lists several and none was named.
export function pick(shown, words) {
  if (shown[0].pos === 0) return { path: shown[0].path, items: shown[0].items, words };
  const named = (number) => shown.find((c) => c.pos === Number(number));
  const numbers = words.match(/\d+/g) ?? [], order = words.replace(/#?\d+/g, " ");
  if (wish(order)) { // "2 forget", "forget 2"
    const card = numbers.length === 1 && named(numbers[0]);
    if (card) return { path: card.path, words: order };
    return { ask: numbers.length > 1 ? "One at a time, please. Nothing was changed."
      : "Which one? Please say its number too, such as: 2 forget. Nothing was changed." };
  }
  const [, number, rest] = words.match(/^#?(\d+)[\s.:,)-]+(\S[^]*)$/) ?? [];
  if (named(number)) return { pos: Number(number), path: named(number).path, items: named(number).items, words: rest };
  if (/^#?\d+\W*$/.test(words) && named(numbers[0])) {
    return { ask: `Please also say what is wrong, such as: ${numbers[0]} this is veg. Nothing was changed.` };
  }
  return null;
}
