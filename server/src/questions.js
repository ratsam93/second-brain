// The PC asks what you want with something it could not make sense of. You answer, say or press Skip, and the PC
// files it with that on its next run.

import { addCommand, dropCommand } from "./cards.js";
import { key } from "./graph.js";
import { local, notOwn } from "./message.js";
import { unlearn } from "./memory.js";
import { ALBUM_PRIVATE } from "./store.js";
import { markup, sendMessage } from "./telegram.js";

const MOST_OPEN = 3;
const NAMES = { text: "note", link: "link", photo: "photo", voice: "recording", video: "video", file: "file", place: "place", other: "message" };
export const nameOf = (kind) => NAMES[kind] ?? "note";

const line = (value, most) => {
  const all = String(value ?? "").replace(/\s+/g, " ").trim();
  return all.length > most ? `${all.slice(0, most - 3).toWellFormed()}...` : all;
};

const buttons = (id) => markup([[{ text: "Answer", callback_data: `question:answer:${id}` }, { text: "Skip", callback_data: `question:skip:${id}` }]]);

// Which item it is about, because the answer may come hours later.
function about({ kind, typed, quick, file_name, url, raw, created_at }, zone) {
  const { date } = JSON.parse(raw), words = line(typed || quick.split("\n")[0] || file_name || url, 60);
  const day = local(date ? new Date(date * 1000).toISOString() : created_at, zone).slice(0, 10);
  return `This is about your ${nameOf(kind)} of ${day}${words && `: ${words}`}`;
}

const itemOf = (db, user, id) => db.prepare(
  `SELECT i.*, ${ALBUM_PRIVATE} AS hidden FROM items i WHERE i.user_id = ? AND i.id = ?`).bind(user, id).first();

const isOpen = (item) => item?.question_status === "open" && !item.hidden;

// Every message that asks is remembered, because you may answer an older one that is still in the chat.
async function send(env, user, item, zone) {
  const { message_id } = await sendMessage(env, user, { text: `${item.question}\n\n${about(item, zone)}`, ...buttons(item.id) });
  await env.DB.prepare("UPDATE items SET question_message = ?1, asked_in = json_insert(asked_in, '$[#]', ?1) WHERE user_id = ?2 AND id = ?3 AND question_status = 'open'")
    .bind(message_id, user, item.id).run();
}

// From the PC. False: it is not asked, and the PC files the item without an answer.
export async function ask(env, user, given, zone) {
  const { DB: db } = env, text = line(given.text, 500), guess = line(given.guess, 200);
  const item = Number.isInteger(given.item) ? await itemOf(db, user, given.item) : null;
  if (!text || !item || item.hidden || ["answered", "skipped"].includes(item.question_status)) return false;
  const question = text + (guess && `\n\nIf you skip, I save it as: ${guess}`);
  if (item.question_status === "open" && item.question === question && item.question_message) return true;
  const open = await db.prepare(
    `UPDATE items SET question = ?1, question_status = 'open', question_message = 0 WHERE user_id = ?2 AND id = ?3
       AND (SELECT COUNT(*) FROM items WHERE user_id = ?2 AND question_status = 'open' AND id <> ?3) < ${MOST_OPEN} RETURNING id`)
    .bind(question, user, item.id).first();
  if (!open) return false;
  // If this fails, the PC asks again, and the missing number says that nothing was sent.
  await send(env, user, { ...item, question }, zone);
  return true;
}

export const countOpen = async (db, user) => (await db.prepare(
  "SELECT COUNT(*) AS n FROM items WHERE user_id = ? AND question_status = 'open'").bind(user).first()).n;

// /review shows them again. Returns how many.
export async function askAgain(env, user, zone) {
  const { results } = await env.DB.prepare(
    `SELECT i.* FROM items i WHERE i.user_id = ? AND i.question_status = 'open' AND NOT ${ALBUM_PRIVATE} ORDER BY i.id LIMIT ${MOST_OPEN}`,
  ).bind(user).all();
  for (const item of results) await send(env, user, item, zone);
  return results.length;
}

// The item whose question, or whose "Type or say your answer.", is this message.
export const at = async (db, user, message) => (message ? await db.prepare(
  `SELECT i.*, ${ALBUM_PRIVATE} AS hidden FROM items i WHERE i.user_id = ?1 AND i.question_status <> ''
     AND ?2 IN (SELECT value FROM json_each(i.asked_in))`).bind(user, message).first() : null);

const SKIPS = new Set(["skip", "leave", "don't know", "dont know", "do not know", "i don't know", "i dont know", "i do not know", "idk", "dunno",
  "no idea", "not sure", "later", "pata nahi", "pata nahin", "pata nhi", "pta nahi", "pta nhi", "nahi pata", "nhi pta", "baad me", "baad mein",
  "chhodo", "chodo", "rehne do", "छोड़ो", "छोड़ दो", "पता नहीं", "नहीं पता", "बाद में", "रहने दो"].map(key));
const FILLS = / (it|this|please|pls|kar do|kardo|karo|करो|कर दो)(?= |$)/g;
const skipsIt = (words) => SKIPS.has(` ${key(words).replace(/\.+$/, "")}`.replace(FILLS, "").trim());
// "Which photo?" is no answer.
const ASKS_BACK = /^(which|what|kaun|kaunsa|kaunsi|konsa|konsi|kya|kis|कौन|कौनसा|कौनसी|क्या|किस)( [^ ]+){0,5}$/;
const THANKS = "Thank you. Your PC files it with that on its next run.", SKIPPED = "Fine. I'll save it with my best guess.";

// The command comes first: if this is stopped in between, the question is still open and the same answer may come again.
async function settle(db, user, item, { words, message = 0, day }, now) {
  const skips = !words || skipsIt(words);
  await addCommand(db, user, { kind: skips ? "skip" : "answer", path: String(item), text: skips ? "" : words, sent: day, message }, now);
  await db.prepare("UPDATE items SET question_status = ? WHERE user_id = ? AND id = ?").bind(skips ? "skipped" : "answered", user, item).run();
  return skips ? SKIPPED : THANKS;
}

const given = (db, user, message) => db.prepare(
  "SELECT path FROM commands WHERE user_id = ? AND message_id = ? AND kind IN ('answer', 'skip')").bind(user, message).first();

// Your own words as a reply to a question. Returns what to say, or null if they are not an answer.
export async function answer(env, user, message, words, { day, now, zone }) {
  const { DB: db } = env, item = words && !notOwn(message) && await at(db, user, message.reply_to_message?.message_id);
  if (!item) return null;
  // Telegram sent it a second time.
  if (!isOpen(item)) return await given(db, user, message.message_id) ? (item.question_status === "skipped" ? SKIPPED : THANKS) : null;
  // "private ..." is saved for yourself, and "?" in front always asks.
  if (/^(private\b|\?)/i.test(words)) return null;
  if (/[?？]$/.test(words) && ASKS_BACK.test(key(words))) return `${about(item, zone)}\n\nPlease reply again, with your answer or with skip.`;
  return settle(db, user, item.id, { words, message: message.message_id, day }, now);
}

// You edited an answer. It takes the place of the old one, also if the PC has used that already.
export async function edited(env, user, message, words, { day, now }) {
  const { DB: db } = env, old = await given(db, user, message.message_id), item = Number(old?.path);
  if (!item || !await itemOf(db, user, item)) return null;
  if (!/^private\b/i.test(words)) return words ? settle(db, user, item, { words, message: message.message_id, day }, now) : null;
  await unlearn(db, user, item);
  if (await dropCommand(db, user, message.message_id)) {
    return "Your PC has already used that answer, so its words may be in your note and are not private. "
      + "To delete that note, reply to its card with the word forget.";
  }
  await db.prepare("UPDATE items SET question_status = 'open' WHERE user_id = ? AND id = ? AND question_status IN ('answered', 'skipped')")
    .bind(user, item).run();
  return words.length > 8 ? null : "Taken back. The question is open again.";
}

// The two buttons. Returns [what to say, whether the buttons go].
export async function pressed(env, user, verb, id, { day, now }) {
  const item = await itemOf(env.DB, user, id);
  if (!isOpen(item)) return ["This question is closed.", true];
  if (verb === "skip") return [await settle(env.DB, user, id, { words: "", day }, now), true];
  if (verb !== "answer") return ["", false];
  const { message_id } = await sendMessage(env, user, { text: "Type or say your answer.", reply_markup: { force_reply: true } });
  await env.DB.prepare("UPDATE items SET asked_in = json_insert(asked_in, '$[#]', ?) WHERE user_id = ? AND id = ?").bind(message_id, user, id).run();
  return ["", false];
}
