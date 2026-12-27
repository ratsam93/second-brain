// The always-on part: Telegram -> save -> receipt, and a door for the PC to collect from.
// With VPS_URL set, your own server words the answers and this one is the backup for that.
//
// The same code runs without Cloudflare too: home/main.js gives it HOME = true, fetches the messages from Telegram and
// has no env.AI. Then only the free AIs in providers.js with a key are there, and nobody can be invited.
//
// Secrets: TELEGRAM_BOT_TOKEN, WEBHOOK_SECRET, PC_KEY, OWNER_ID. Optional: VPS_KEY, for your own server,
// and MCP_KEY, for Claude. The setting SPOKEN_QUESTIONS = "off" keeps recordings from Cloudflare's speech model, and
// QUICK_LOOK = "off" keeps photos from its free AI and forwarded or long recordings from the speech model.
// DB is required. FILES (file storage) is optional: without it, files stay at Telegram and
// are passed through when the PC asks for them.

import { MAX_FILE, asksAloud, firstUrl, isFiling, isSpoken, isWish, local, notOwn, saysPrivate, toItem } from "./message.js";
import * as store from "./store.js";
import { owner } from "./store.js";
import * as graph from "./graph.js";
import * as cards from "./cards.js";
import * as asked from "./asked.js";
import { LIMIT, able, answer, think, withUnread, within, wordsOf } from "./ask.js";
import * as quick from "./quick.js";
import * as memory from "./memory.js";
import * as questions from "./questions.js";
import * as joins from "./join.js";
import * as reminders from "./reminders.js";
import { markup, openAtTelegram, sendMessage, telegram, tellTelegram, whileTyping } from "./telegram.js";
import { listAnswer, page } from "./lists.js";
import { checkAlerts, checkGuests, lastRun, saveReport } from "./alerts.js";
import { app } from "./app.js";
import { mcp } from "./mcp.js";
import * as people from "./people.js";
import { without } from "./providers.js";
import { matches, whoIs } from "./people.js";

const json = (data, status = 200) => Response.json(data, { status });

async function copyFile(env, item) {
  const response = await openAtTelegram(env, item.file_id);
  const key = `items/${item.id}`;
  await env.FILES.put(key, response.body, { httpMetadata: { contentType: item.mime } });
  await store.setFileKey(env.DB, item.id, item.file_id, key);
}

const zone = (env) => env.TIMEZONE || "Asia/Kolkata";
const today = (env) => local(new Date().toISOString(), zone(env)).slice(0, 10);
const NAMES = { text: "note", other: "message", voice: "audio" };

// `seen`: what the quick look saw or heard.
async function receipt(env, user, id, item, seen = "") {
  if (item.album && await store.earlierInAlbum(env.DB, user, item.album, id)) return null;
  const what = item.album ? "album" : NAMES[item.kind] ?? item.kind;
  if (item.issue) return `Saved your ${what}, but: ${item.issue}.`;
  if (item.private) return `Saved your ${what} privately. No AI will read it.`;
  const before = item.url && await store.earlierWithUrl(env.DB, user, item.url, id);
  return `Saved your ${what}.` + seen + (before ? ` You also saved this link on ${local(before.created_at, zone(env)).slice(0, 10)}.` : "");
}

async function status(env, user) {
  const n = await store.counts(env.DB, user);
  const notes = await graph.noteCounts(env.DB, user);
  const changes = (await cards.waitingCommands(env.DB, user)).length;
  const run = await lastRun(env.DB, user, zone(env)), asks = await questions.countOpen(env.DB, user);
  const later = await reminders.count(env.DB, user);
  const text = `Waiting for your PC: ${n.waiting ?? 0}\nOn your PC, not finished: ${n.collected ?? 0}\nFinished: ${n.done ?? 0}\n`
    + (changes ? `Changes waiting for your PC: ${changes}\n` : "")
    + (asks ? `Waiting for your answer: ${asks} (send /review)\n` : "")
    + (later ? `Reminders: ${later} (send /reminders)\n` : "")
    + `Notes read: ${notes.read}\nSaved, but could not be read: ${notes.failed}\n`
    + `Warnings: ${notes.warnings}\nWaiting for your decision: ${notes.decisions}${notes.decisions ? " (send /review)" : ""}\n`
    + `PC last seen: ${n.pc_at ? local(n.pc_at, zone(env)) : "never"}${run && `\n\n${run}`}`;
  return { text, ...(notes.failed && !env.STANDBY && { reply_markup: { inline_keyboard: [[
    { text: "Try again", callback_data: "retry:all" }]] } }) };
}

// The VPS gets most of the time. The rest is for the plain search here, in case it does not answer.
async function askVps(env, user, question, previous, until, rules) {
  // Without the database there is no mark, and an answer from any copy is better than none.
  const graph_at = await graph.mark(env.DB, user).catch(() => undefined);
  const left = Math.max(until - Date.now() - 3000, 1000);
  const response = await fetch(`${env.VPS_URL}/pc/ask`, {
    method: "POST", signal: AbortSignal.timeout(left),
    headers: { authorization: `Bearer ${env.VPS_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ question, graph_at, seconds: Math.max(left / 1000 - 2, 1), memory: rules,
      previous: previous && { question: previous.question, answer: previous.answer, notes: previous.notes } }),
  });
  if (!response.ok) throw new Error("the VPS refused");
  const { answer: text, notes = [], found = [] } = await response.json();
  return { text, notes, found };
}

// Guests agreed to Cloudflare alone, so nothing of theirs may reach another AI. Set where a request comes in, for every use.
const forGuest = without;

const PAGE = 20, ROOM = 3300; // rows and characters, so that a page fits in one message

// text: the answer alone. shown: with the items that are not notes yet, which are not stored with the answer.
// rules: what the owner's own server was given with the question, because it has no copy of them.
async function respond(env, user, question, { previous, rules, until = Date.now() + LIMIT, limit = 200, room = Infinity } = {}) {
  // The owner's own server and other free AIs do nothing for guests. They were told that Cloudflare answers.
  // Their PC may send words of any length, and Telegram takes 4,096.
  if (user !== owner(env)) {
    env = { ...forGuest(env), GUEST: true, VPS_URL: "" };
    question = question.slice(0, 4000);
    previous &&= { ...previous, question: String(previous.question).slice(0, 4000), answer: String(previous.answer).slice(0, 4000) };
  }
  const done = await findAnswer(env, user, question, previous, until, limit, room, rules);
  // Your own server has only the graph. The new items and what you told the bot are here.
  if (env.STANDBY) return { ...done, shown: done.text };
  const shown = await withUnread(env, user, question, done.text, zone(env));
  return { ...done, shown: await memory.withTold(env.DB, user, question, done.text, shown).catch(() => shown) };
}

async function findAnswer(env, user, question, previous, until, limit, room, rules) {
  const today = local(new Date().toISOString(), zone(env)).slice(0, 10);
  const list = await listAnswer(env.DB, user, question, today, previous, limit, room).catch((error) => {
    console.log(`listing failed: ${error?.name}`);
    return {};
  });
  if (list.text) return list;
  if (!env.STANDBY) rules = await memory.texts(env.DB, user).catch(() => []);
  if (env.VPS_URL) {
    try {
      return await askVps(env, user, question, previous, until, rules);
    } catch (error) {
      console.log(`the VPS did not answer: ${error?.name}`);
    }
  }
  return answer(env, user, question, { previous, all: list.all, until, rules });
}

const answerButtons = (id, more, note) => {
  const rows = [
    more ? [{ text: "More", callback_data: `more:${id}:${more}` }] : [],
    [...(note ? [{ text: "Save as a note instead", callback_data: `note:${note}` }] : []),
      ...(id ? [{ text: "Wrong", callback_data: `wrong:${id}` }] : [])],
  ].filter((row) => row.length);
  return rows.length ? { reply_markup: { inline_keyboard: rows } } : {};
};

// item: the message that asked. note: offer to make it a note. heard: it was spoken. about: the note it is about.
async function reply(env, user, question, { item, note, heard, repliedTo, about, until }) {
  const now = new Date().toISOString();
  let done, id = null;
  try {
    const previous = about ? { question: graph.titleOf(about), answer: "", notes: [about] } : env.STANDBY ? null
      : await asked.before(env.DB, user, wordsOf(question).join(" "), repliedTo, now).catch(() => null);
    done = await respond(env, user, question, { previous, until, ...(!env.STANDBY && { limit: PAGE, room: ROOM }) });
    // Your own server has no buttons, because its numbers mean nothing once Cloudflare is back.
    if (!env.STANDBY) {
      id = await asked.remember(env.DB, user, item, question, done, now).catch((error) => {
        console.log(`the answer was not stored: ${error?.name}`);
        return null;
      });
    }
  } catch (error) {
    console.log(`answering failed: ${error?.name}`);
    done = { shown: "Something went wrong while I looked. Please ask again." };
  }
  const sent = await sendMessage(env, user, { text: (heard ? `I heard: "${question}"\n\n` : "") + done.shown,
    ...answerButtons(id, id && done.more, note && item) });
  if (id && sent?.message_id) await asked.sentAs(env.DB, id, sent.message_id).catch(() => {});
}

async function morePages(env, user, id, offset) {
  const row = await asked.askedBefore(env.DB, user, id);
  const next = row?.filter && await page(env.DB, user, row.filter, offset, PAGE, ROOM);
  if (!next?.text) return false;
  await sendMessage(env, user, { text: next.text, ...answerButtons(id, next.more) });
  return true;
}

const choices = (id) => [[{ text: "Keep", callback_data: `keep:${id}` },
  { text: "Archive", callback_data: `archive:${id}` }]];

async function review(env, user) {
  const list = await graph.reviewList(env.DB, user);
  for (const issue of list) {
    await sendMessage(env, user, { text: `${issue.title}\n${issue.text}`, ...markup(choices(issue.id)) });
  }
  return list.length;
}

async function whatGoes(env, user, path) {
  const n = await graph.countMessages(env.DB, user, path);
  return n > 1 ? `This note was made from ${n} of your messages. The note, its files and all ${n} messages are deleted.`
    : "The note, its file and your message are deleted.";
}

// Answers to a card. Returns what to say, "" for nothing, or null if it is a message like any other. An object
// is also saved like one: {question, path} asks about that note, {saved} is what to say after saving.
async function replyToCard(env, user, message) {
  const to = message.reply_to_message?.message_id, said = message.text?.trim();
  // A picture or a recording as an answer is saved as always. So is what starts with "private" or has a link.
  if (env.STANDBY || !to || !said) return null;
  const shown = await cards.cardsAt(env.DB, user, to);
  if (!shown.length) return null;
  if (/^private\b/i.test(said)) {
    const used = await cards.dropCommand(env.DB, user, message.message_id);
    if (used) {
      return `Your PC has already used that correction, so its words may be in the note "${graph.titleOf(used)}" and are `
        + "not private. To delete that note, reply to its card with the word forget.";
    }
    return said.length > 8 ? null : "To make it private, edit your own message and put the word private in front. "
      + "To have it deleted, reply to the card with the word forget.";
  }
  if (cards.isThanks(said)) return "";
  // Only your own words may start work, and then a link belongs to it.
  const works = !notOwn(message) && joins.isWork(said);
  if (firstUrl(message, said) && !works) return null;
  const meant = cards.pick(shown, said);
  if (meant?.ask) return meant.ask;
  // "Find a new job" answers what a card asked. Only a question mark makes it a question then.
  const answers = meant && cards.asked(message, meant.pos) && !/^\s*\?|[?？]\s*$/.test(meant.words);
  if (!((works || answers) && meant) && toItem({ ...message, text: meant?.words ?? said }).kind === "question") {
    return meant?.path ? { question: meant.words.replace(/^\?\s*/, ""), path: meant.path } : null;
  }
  if (!meant) return { saved: "Saved as a new note. To correct one of these, start your reply with its number, such as: 2 this is veg." };
  const { path, words } = meant, now = new Date().toISOString();
  if (!path) return "That note was already forgotten, so nothing was changed.";
  const day = joins.dayOf(message, now, zone(env));
  const items = JSON.parse(meant.items ?? "[]");
  if (!notOwn(message) && (joins.isKeep(words) || (joins.keepsIt(words) && await store.haveFile(env.DB, user, items)))) {
    return joins.keep(env, user, items, path, message, { day, now });
  }
  const wish = cards.wish(words), title = graph.titleOf(path);
  if (!wish) {
    await cards.addCommand(env.DB, user, { kind: "correct", path, text: words, message: message.message_id, sent: day }, now);
    return works ? "Understood. Your PC works on it on its next run and sends you the result here."
      : `Understood. Your PC corrects "${title}" on its next run.`;
  }
  const sent = await sendMessage(env, user, wish === "undo"
    ? { text: `Take "${title}" out of your answers? The note itself is kept.`, ...markup(cards.BUTTONS.undo) }
    : { text: `Forget "${title}" for good? ${await whatGoes(env, user, path)}`, ...markup(cards.BUTTONS.sure) });
  await cards.remember(env.DB, user, sent.message_id, [{ pos: 0, path, items: "[]", mark: "" }], now);
  return "";
}

async function cardPressed(env, user, verb, message) {
  const say = (text, rows) => ({ text, rows });
  const path = message && (await cards.cardsAt(env.DB, user, message.message_id))[0]?.path;
  if (!path) return say("That note is already gone.", []);
  if (verb === "archive") {
    await graph.archiveNote(env.DB, user, path, today(env));
    return say(await graph.countMessages(env.DB, user, path) > 1
      ? "Taken back. The whole note, with what you saved in it before, is kept but no longer used in answers."
      : "Taken back. The note is kept, but no longer used in answers.", cards.BUTTONS.archived);
  }
  if (verb === "restore") {
    await graph.unarchiveNote(env.DB, user, path);
    return say("It is back.", cards.BUTTONS.saved);
  }
  if (verb === "forget") return say(`${await whatGoes(env, user, path)} Are you sure?`, cards.BUTTONS.sure);
  if (verb === "keep") return say("Kept.", cards.BUTTONS.saved);
  if (verb !== "sure") return null;
  await sendMessage(env, user, { text: graph.forgotten(await forgetNote(env, user, path), env.HOME) });
  return say("Forgotten.");
}

// Returns how many messages went with it.
async function forgetNote(env, user, path) {
  const shown = await cards.messagesOf(env.DB, user, path);
  const messages = await graph.requestForget(env.DB, user, path, today(env));
  await store.deleteGoneFiles(env).catch(() => console.log("a file will be deleted later"));
  // The cards hold the title and the summary, so they go as well.
  for (const id of shown) {
    await tellTelegram(env, "editMessageText", { chat_id: user, message_id: id, text: "Forgotten." });
  }
  return messages;
}

// Takes the door away first and then everything that was stored. Null: there is no such guest.
// `links`: also the unused invitations. Returns {links}, how many of those there were.
async function removeGuest(env, id, links) {
  const them = await whoIs(env, { chat: id });
  if (!them || them.owner) return null;
  const gone = await people.remove(env.DB, them.id, links);
  await store.deleteGoneFiles(env).catch(() => console.log("a file will be deleted later"));
  return { links: gone };
}
const DELETED = "Everything you saved here is deleted: messages, notes, questions, copies of files and your keys. "
  + "Cloudflare's own history keeps a copy for up to 7 days more. What you see in this chat stays until you delete it "
  + "yourself, and so does what is on your own PC.";

// The two buttons that only make sense for one side: people the owner removes, and guests who delete themselves.
async function peoplePressed(env, me, action, verb, id) {
  if (verb === "keep") return "Nothing was changed.";
  if (action === "me") {
    if (verb !== "sure" || !await removeGuest(env, me.id)) return "Nothing was changed.";
    await tellTelegram(env, "sendMessage", { chat_id: me.id, text: DELETED });
    return "Deleted.";
  }
  const name = await people.nameOf(env.DB, id);
  if (!name) return "This person is already removed.";
  if (verb === "remove") {
    await sendMessage(env, me.id, { text: `Remove ${name}? They can no longer use this bot, and everything they saved here is deleted for good.`,
      ...markup([[{ text: "Yes, remove", callback_data: `person:sure:${id}` }, { text: "No, keep", callback_data: "person:keep" }]]) });
    return "";
  }
  const gone = verb === "sure" && await removeGuest(env, id, true);
  if (!gone) return "Nothing was changed.";
  await tellTelegram(env, "sendMessage", { chat_id: id, text: `The owner of this bot has ended your access. ${DELETED}` });
  await sendMessage(env, me.id, { text: `${name} is removed and everything they saved here is deleted.${
    gone.links ? " Invitation links that nobody has used yet no longer work, for anyone, so that none of them brings them back." : ""}` });
  return "Removed.";
}

const showButtons = (env, message, rows) => message && tellTelegram(env, "editMessageReplyMarkup",
  { chat_id: message.chat.id, message_id: message.message_id, ...(rows?.length && markup(rows)) });

async function pressed(env, me, button) {
  const [action, id, offset] = String(button.data).split(":");
  if (!["keep", "archive", "undo", "note", "card", "retry", "wrong", "more", "agree", "memory", "question", "split", "remind", me.owner ? "person" : "me"].includes(action)) return;
  if (env.STANDBY) return later(env, button);
  const user = me.id, now = new Date().toISOString();
  const show = (rows) => showButtons(env, button.message, rows);
  if (action === "agree" || action === "person" || action === "me") {
    const text = action === "agree" ? "You can already use this bot." : await peoplePressed(env, me, action, id, offset);
    await tellTelegram(env, "answerCallbackQuery", { callback_query_id: button.id, text });
    // The list of people keeps its buttons.
    return id === "remove" ? undefined : show();
  }
  if (action === "card") {
    const result = await cardPressed(env, user, id, button.message);
    await tellTelegram(env, "answerCallbackQuery", { callback_query_id: button.id, text: result?.text });
    if (result?.rows) await show(result.rows);
    return;
  }
  if (action === "memory" || action === "question") {
    const number = Number(offset) || 0; // "memory:undo:5"
    const [text, gone] = action === "question" ? await questions.pressed(env, user, id, number, { day: today(env), now })
      : [await memory.pressed(env, user, id, number, now, (rule) => saveRule(env, user, rule)), true];
    await tellTelegram(env, "answerCallbackQuery", { callback_query_id: button.id, text });
    if (!gone) return;
    // The list of rules keeps its other buttons.
    return show(id === "forget" ? withoutButton(button) : []);
  }
  if (action === "remind") {
    const number = Number(offset) || 0;
    if (id === "drop") {
      await tellTelegram(env, "answerCallbackQuery", { callback_query_id: button.id, text: await reminders.drop(env, user, number) });
      return show(withoutButton(button));
    }
    const done = await reminders.pressed(env, user, id, number, button.message?.message_id, zone(env));
    await tellTelegram(env, "answerCallbackQuery", { callback_query_id: button.id, text: done.said });
    if (done.text && button.message) {
      await tellTelegram(env, "editMessageText", { chat_id: user, message_id: button.message.message_id, text: done.text, ...markup(done.rows) });
    } else if (done.rows) await show(done.rows);
    return;
  }
  if (action === "retry") {
    const n = await cards.retryAll(env.DB, user, today(env), now);
    await tellTelegram(env, "answerCallbackQuery", { callback_query_id: button.id, text: n
      ? `Your PC tries again on its next run: ${n}.` : "Your PC already knows that it should try again." });
    return show();
  }
  const done = action === "split" ? await joins.split(env.DB, user, Number(id), now)
    : action === "note" ? await store.makeNote(env.DB, user, Number(id), now)
    : action === "wrong" ? await asked.markWrong(env.DB, user, Number(id))
    : action === "more" ? await morePages(env, user, Number(id), Number(offset) || 0)
    : action === "undo" ? await graph.undecide(env.DB, user, Number(id))
    : await graph.decide(env.DB, user, Number(id), action === "archive", today(env));
  const failed = action === "more" ? "That list is no longer stored. Please ask again." : "Already decided.";
  await tellTelegram(env, "answerCallbackQuery", { callback_query_id: button.id,
    text: !done ? failed : { more: "", keep: "Kept.", note: "Saved as a note.", split: "Saved as a separate note.", wrong: "Marked as wrong.",
      undo: "It is back.", archive: "Archived. It is kept, but no longer used in answers." }[action] });
  if (["keep", "archive", "undo"].includes(action)) {
    return show(done && { archive: [[{ text: "Undo", callback_data: `undo:${id}` }]], undo: choices(id) }[action]);
  }
  // Under an answer the other buttons still make sense.
  await show(withoutButton(button));
}

const withoutButton = (button) => (button.message?.reply_markup?.inline_keyboard ?? [])
  .map((row) => row.filter((b) => b.callback_data !== button.data)).filter((row) => row.length);

// The words of a rule that you undid. The message itself was not saved, so it is made again from them.
async function saveRule(env, user, { text, message_id, created_at }) {
  const item = toItem({ message_id, date: Math.floor(Date.parse(created_at) / 1000), chat: { id: Number(user) }, text });
  if (item.kind === "question") item.kind = "text";
  await store.saveItem(env.DB, user, item, new Date().toISOString());
}

const later = (env, button) => tellTelegram(env, "answerCallbackQuery", { callback_query_id: button.id,
  text: "Cloudflare is down. Please try again later." });

// Someone who is not known here. Without a valid invitation they are ignored.
async function stranger(env, id, { button, message }, say) {
  const ignored = new Response("ok"), user = String(id), now = new Date().toISOString();
  if (env.STANDBY) {
    if (!(await graph.guests(env.DB)).includes(user)) return ignored;
    // Telegram keeps a press for only 150 seconds, but a message for a day. It sends that again, at most two
    // minutes apart. Each chat has its own queue there, so the owner's messages do not wait for it.
    if (!button) return new Response("try again later", { status: 503 });
    await later(env, button);
    return ignored;
  }
  if (button) {
    if (button.data !== "agree") return ignored;
    const name = await people.agree(env.DB, user, now);
    await tellTelegram(env, "answerCallbackQuery", { callback_query_id: button.id,
      text: name ? "Welcome." : "This invitation is no longer valid. Please ask for a new one." });
    await showButtons(env, button.message);
    if (name) await sendMessage(env, user, { text: `Welcome, ${name}. ${HELP}\n\n${people.HELP}` }).catch(() => {});
    return ignored;
  }
  // Only a person: a group has a number below zero.
  const code = id > 0 && message.text?.trim().match(/^\/start ([\w-]{32})$/)?.[1];
  const name = code && await people.openInvite(env.DB, user, code, now);
  if (!name) return ignored;
  return say(people.notice(name, { copies: Boolean(env.FILES), listens: Boolean(env.AI) && env.SPOKEN_QUESTIONS !== "off",
    second: Boolean(env.VPS_URL) }),
    markup([[{ text: "Agree", callback_data: "agree" }]]));
}

// Commands about people. Returns what to say and the buttons, or null if it is none of these.
async function ownerCommand(env, typed) {
  const [, command, name = ""] = typed.match(/^\/(invite|people)(?:\s+([^]*))?$/i) ?? [];
  if (!command) return null;
  if (env.STANDBY) return ["Cloudflare is down. Please try again later."];
  if (command.toLowerCase() === "invite") {
    if (env.HOME) return ["Inviting other people only works when the server is at Cloudflare."];
    const called = name.replace(/\s+/g, " ").trim().slice(0, 60).toWellFormed();
    if (!called) return ["Please add a name, such as: /invite Ravi"];
    const { username } = await telegram(env, "getMe", {});
    const { code, replaced } = await people.invite(env.DB, called, new Date().toISOString());
    return [`Send this link to ${called}. It works for 24 hours and for one person, the first who opens it.${
      replaced ? ` An older link for ${called} no longer works.` : ""}\n\nhttps://t.me/${username}?start=${code}`];
  }
  const list = await people.list(env.DB);
  if (!list.length) return ["Nobody else uses this bot. To invite someone, send: /invite Ravi"];
  return [list.map((p, i) => `${i + 1}. ${p.name}, since ${local(p.agreed_at, zone(env)).slice(0, 10)}, ${
    p.pc ? "has a key for their own PC" : "no PC yet"}`).join("\n"),
  markup(list.map((p) => [{ text: `Remove ${p.name}`, callback_data: `person:remove:${p.id}` }]))];
}

async function guestCommand(env, user, command, address) {
  if (command === "/connect") return [people.pcKeyText(address, await people.newKey(env.DB, user, "pc"))];
  if (command === "/claude") return [people.claudeKeyText(address, await people.newKey(env.DB, user, "mcp"))];
  if (command === "/deleteme") {
    return ["Delete everything you saved here, for good? You can no longer use this bot after that. To keep a copy, send /export first.",
      markup([[{ text: "Yes, delete everything", callback_data: "me:sure" }, { text: "No, keep it", callback_data: "me:keep" }]])];
  }
  if (command === "/export") {
    const now = new Date().toISOString(), form = new FormData();
    form.set("chat_id", user);
    form.set("caption", "All your data, as one file. Files and pictures you sent are not in it; they are in this chat.");
    try {
      form.set("document", new Blob(await people.exported(env.DB, user, now), { type: "application/json" }),
        `second-brain-${now.slice(0, 10)}.json`);
      await telegram(env, "sendDocument", form);
      return [""];
    } catch (error) {
      console.log(`an export failed: ${error?.name}`);
      return ["The export did not work. Please try again later. If it goes on, tell the owner of this bot."];
    }
  }
  return /^\/(invite|people)( |$)/.test(command ?? "") ? ["Only the owner of this bot can do that."] : null;
}

const HELP = "Send me anything: links, photos, voice, videos, files or notes. "
  + "Start with 'private' to keep it away from AI. "
  + "To ask, end with a question mark or start with show, find, which or 'I remember there was'. "
  + "/status shows what is waiting and /review what needs a decision.\n\n"
  + "Say 'remember that ...' or 'always ...' to teach me a rule. /memory shows them all.\n"
  + "Say 'remind me to call Raj on Friday at 5' and I write to you then. /reminders shows what is waiting.\n"
  + "What you write right after a photo, file or link, or as a reply to it, is added to it.\n"
  + "Photos and recordings are deleted after 10 days, their notes stay. To keep one, reply: keep this photo.\n"
  + "Reply to a note I sent you with 'compare', 'research' or 'translate', and your PC does it.";

async function webhook(request, env, ctx) {
  if (!await matches(request.headers.get("x-telegram-bot-api-secret-token"), env.WEBHOOK_SECRET)) {
    return new Response("forbidden", { status: 403 });
  }
  const until = Date.now() + LIMIT;
  const update = await request.json().catch(() => null);
  const button = update?.callback_query, message = update?.message ?? update?.edited_message;
  if (button ? !button.from || !env.OWNER_ID : !message?.chat || !message.message_id) return new Response("ok");

  // Telegram sends a message found in the answer to its own call.
  const chat = button ? button.from.id : message.chat.id;
  const say = (text, extra) => (text ? json({ method: "sendMessage", chat_id: chat, text, ...extra }) : new Response("ok"));
  if (!env.OWNER_ID) return say(`Your ID is ${chat}. Nothing was saved. Enter it as OWNER_ID.`);
  const me = await whoIs(env, { chat });
  if (!me) return stranger(env, chat, { button, message }, say);
  if (!me.owner) env = forGuest(env);
  const user = me.id, command = message?.text?.trim().toLowerCase();
  // An export reads everything, so it counts as many calls. Leaving is always possible.
  if (!me.owner && (button ? !String(button.data).startsWith("me:") : command?.startsWith("/") && command !== "/deleteme")
    && !await people.spend(env.DB, user, "calls", command === "/export" ? 300 : 1, today(env))) {
    return say(people.reached("calls", zone(env)));
  }
  if (button) {
    await pressed(env, me, button);
    return new Response("ok");
  }

  const special = command?.startsWith("/") && (me.owner ? await ownerCommand(env, message.text.trim())
    : await guestCommand(env, user, command, new URL(request.url).origin));
  if (special) return say(...special);
  if (command === "/status") {
    const { text, ...button } = await status(env, user);
    return say(text, button);
  }
  // With a code: someone who is in already opened an invitation.
  if (command === "/help" || /^\/start( [\w-]{32})?$/.test(command)) return say(me.owner ? HELP : `${HELP}\n\n${people.HELP}`);
  if (command === "/review" && env.STANDBY) return say("Cloudflare is down. Please try again later.");
  if (command === "/review") return say(await review(env, user) + await questions.askAgain(env, user, zone(env)) ? "" : "Nothing needs a decision.");
  if (command === "/memory") return say(env.STANDBY ? "Cloudflare is down. Please try again later." : await memory.tellAll(env, user));

  if (command === "/reminders") return say(env.STANDBY ? "Cloudflare is down. Please try again later." : await reminders.tellAll(env, user, zone(env)));

  if (!me.owner) {
    const saved = await store.isSaved(env.DB, user, message.message_id);
    if (update.message && saved) return new Response("ok");
    // Making private what is already here always works.
    const hides = !update.message && /^\s*private\b/i.test(message.text ?? message.caption ?? "")
      && (saved || await usedBefore(env, user, message.message_id));
    if (!hides && !await people.spend(env.DB, user, "messages", 1, today(env))) return say(people.reached("messages", zone(env)));
  }
  // What you reply to something private is private too, and so nothing else is done with it.
  const given = await aboutPrivate(env, user, message) ? asPrivate(message) : message;
  const now = new Date().toISOString(), words = given.text?.trim() ?? "";
  const when = { day: joins.dayOf(message, now, zone(env)), now, zone: zone(env) };
  // Answers, corrections, rules and "keep this photo" are used and not saved. The order matters.
  const told = await used(env, me, given, words, when, !update.message);
  if (typeof told === "string") return say(told);

  // Saved before Telegram is told "ok". If this throws, Telegram sends the message again.
  const item = { ...toItem(given), raw: JSON.stringify(message) };
  if (told?.question) item.kind = "question";
  if (told?.reminder && item.kind === "question") item.kind = "text";
  // A button from your own server would point at the wrong item once Cloudflare is back. So there a
  // question has no button, and one without its mark stays a note.
  const later = Boolean(env.STANDBY) && reminders.isOne(message, words || (message.caption ?? ""), zone(env));
  if (env.STANDBY && item.kind === "question" && (later || !/^\?|[?？]$/.test(item.typed))) item.kind = "text";
  // A recording that was an answer or a rule is not saved, so nothing else shows that Telegram sent it before.
  if (update.message && !env.STANDBY && item.kind === "voice" && await usedBefore(env, user, message.message_id)) return new Response("ok");
  const change = update.message ? null : await store.editItem(env.DB, user, item, now);
  let id = change?.id ?? await store.saveItem(env.DB, user, item, now);
  // At home the server can be stopped while it answers. Then Telegram gives it the question once more.
  if (id === null && env.HOME && update.message && ["question", "voice"].includes(item.kind)) {
    const open = await asked.unanswered(env.DB, user, message.message_id);
    if (open) Object.assign(item, { kind: "question", typed: open.typed });
    id = open?.id ?? null;
  }
  if (id === null) return new Response("ok");
  if (change && item.private) {
    await graph.dropPrivate(env.DB, user).catch(() => console.log("the PC will take the private note back"));
  }

  if (env.FILES && item.file_id && item.size <= MAX_FILE) {
    ctx.waitUntil(copyFile(env, { ...item, id }).catch(() => console.log("file copy will be retried")));
  }
  // An answer to the old words would only confuse a later question.
  if (change) await asked.forgetQuestion(env.DB, user, id).catch(() => {});
  // "Keep this photo" counts too when you edited it in.
  if (change && !env.STANDBY && !item.private && !notOwn(message) && joins.keepsIt(item.typed)) {
    const kept = await (joins.keep(env, user, [change.about || id], "", message, when)
      .then((text) => text ?? joins.keepIt(env, user, message, item.typed, id, when))).catch(() => console.log("a file was not marked to be kept"));
    if (kept) return say(kept);
  }
  if (change?.about) return say("Updated.");
  if (later) return say("Saved. Cloudflare is down, so I set the reminder once it works again. If it is for soon, please set an alarm yourself.");
  return afterSaving({ env, ctx, me, message, item, id, told, words, when, until, say, edited: Boolean(change) });
}

const aboutPrivate = async (env, user, message) => (env.STANDBY || !message.reply_to_message ? false
  : await store.isPrivateAt(env.DB, user, message.reply_to_message.message_id) || reminders.isPrivateAt(env.DB, user, message.reply_to_message.message_id));
const asPrivate = (message) => (message.text === undefined ? { ...message, caption: `private ${message.caption ?? ""}` }
  : { ...message, text: `private ${message.text}` });

// What your words do besides being saved. A text: that is all, and it is what to say. Null: nothing. An object: they
// are saved too, see replyToCard and memory.heed. Your own server does none of this, it only saves.
async function used(env, me, message, words, when, edited) {
  if (env.STANDBY) return null;
  const later = await reminders.heed(env, me, message, words || (message.caption?.trim() ?? ""), when, edited);
  if (later !== null) return later;
  if (!edited) {
    return await questions.answer(env, me.id, message, words, when) ?? await replyToCard(env, me.id, message)
      ?? await memory.heed(env, me, message, words, when) ?? await joins.wanted(env, me.id, message, words, undefined, when)
      ?? await joins.meant(env.DB, me.id, message, words);
  }
  return await questions.edited(env, me.id, message, words, when) ?? await replyToCard(env, me.id, message)
    ?? await memory.edited(env, me.id, message, words, when.now);
}

const usedBefore = async (env, user, message) => await cards.isCorrection(env.DB, user, message)
  || await memory.taught(env.DB, user, message) || reminders.known(env.DB, user, message);

// Says it in a message of its own and keeps the number of that, so that a reply to it is understood. As an answer to
// Telegram's call it would have no number.
async function tell({ env, me, id, say }, text, extra) {
  if (!text || env.STANDBY) return say(text, extra);
  const sent = await sendMessage(env, me.id, { text, ...extra }).catch(() => null);
  if (!sent) return say(text, extra);
  await store.setReceipt(env.DB, me.id, id, sent.message_id ?? 0).catch(() => console.log("the number of a receipt was not stored"));
  return say("");
}

// The item is safe now. Whatever fails from here on must not make Telegram send it again.
async function afterSaving(given) {
  const { env, ctx, me, message, item, id, told, words, when, until, say, edited } = given, user = me.id;
  let question = told?.question ? told.question : item.kind === "question" ? item.typed.replace(/^\?\s*/, "") : "";
  let heard = "", seen = "", unheard = "";
  if (item.kind === "voice" && !edited && !env.STANDBY) {
    const spoken = await listen(given);
    if (spoken.said !== undefined) return spoken.saved ? tell(given, spoken.said, spoken.extra) : say(spoken.said);
    ({ heard = "", unheard = "" } = spoken);
    if (spoken.question) question = heard;
    seen = quick.may(env, me, item) ? quick.heardText(heard) : "";
  }
  if (!edited && !env.STANDBY && !told && !item.private) {
    const joined = await joins.join(env, me, message, { id, kind: item.kind, words: item.kind === "voice" ? "" : words, now: when.now }).catch((error) => {
      console.log(`joining failed: ${error?.name}`);
      return null;
    });
    if (joined) return tell(given, joined.text, { reply_markup: joined.reply_markup });
  }
  if (question || item.kind === "question") {
    const offer = Boolean(heard) || (!env.STANDBY && !item.typed.startsWith("?"));
    if (!me.owner && !await people.spend(env.DB, user, "questions", 1, today(env))) {
      return say(people.reached("questions", zone(env)), answerButtons(null, 0, offer && id));
    }
    // Work left for after the response is stopped at 30 seconds, so this waits for the answer.
    // If Telegram gives up and sends the question again, it is already saved and is not asked twice.
    const work = whileTyping(env, user, () => reply(env, user, question, { item: id, note: offer, heard: Boolean(heard), until, about: told?.path,
      repliedTo: message.reply_to_message?.message_id }))
      .catch((error) => console.log(`answer not sent: ${error?.name}`));
    ctx.waitUntil(work);
    await work;
    return new Response("ok");
  }
  if (item.kind === "photo" && !edited && quick.may(env, me, item)) seen = await lookAt(given);
  if (!edited && item.file_id && (notOwn(message) ? !env.STANDBY && await joins.keepSaid(env.DB, user, message).catch(() => false)
    : joins.keepsIt(item.typed))) {
    await store.keepFiles(env.DB, user, [id], when.now).then(() => { seen = ` I will not delete it.${seen}`; })
      .catch(() => console.log("a file was not marked to be kept"));
  }
  if (edited) return say("Updated.");
  const comment = env.STANDBY || item.private ? null : await joins.comment(env, user, message, id, new Date().toISOString()).catch(() => null);
  if (comment) unheard += " What you wrote with it is added to it.";
  const text = told?.saved ?? await receipt(env, user, id, item, seen).then((said) => said && said + unheard).catch(() => "Saved.");
  return tell(given, text, comment);
}

// What the receipt says about a photo. Of an album every picture is looked at, but only the first one waits for it.
async function lookAt({ env, ctx, me, item, id, until }) {
  const work = quick.look(env, me.id, id, item, until).catch((error) => {
    console.log(`the photo was not looked at: ${error?.name}`);
    return "";
  });
  ctx.waitUntil(work);
  if (item.album && await store.earlierInAlbum(env.DB, me.id, item.album, id).catch(() => null)) return "";
  return quick.sawText(await within(work, 12_000).catch(() => ""));
}

// A recording: heard once, and then taken like typed words. Returns {said} if nothing more is to be done, else {heard, question, unheard}.
async function listen({ env, ctx, me, message, item, id, when, until }) {
  const user = me.id, own = !notOwn(message), short = isSpoken(message) && !item.typed;
  // The sender's app says how long a recording is and may be wrong. Telegram itself says how large it is, and a second
  // of a voice note takes up to about 4,000 bytes. A guest's may be at most twice as large as a minute of that.
  const seconds = Math.ceil(Math.max(message.voice?.duration ?? 0, 1, item.size / 4000));
  let unheard = "";
  const may = able(env, "hears") && env.SPOKEN_QUESTIONS !== "off" && message.voice && !item.private && item.size <= 1_000_000
    && (me.owner ? short || quick.may(env, me, item) : short && item.size && item.size <= 480_000
      && (await people.spend(env.DB, user, "speech", seconds, today(env)) || !(unheard = ` ${people.reached("speech", zone(env))}`)));
  const work = !may ? "" : whileTyping(env, user, () => quick.listen(env, item, Math.min(until, Date.now() + 10_000))).catch((error) => {
    console.log(`the voice note was not understood: ${error?.name}`);
    return "";
  });
  if (may) ctx.waitUntil(work);
  const heard = await work;
  try {
    if (own && saysPrivate(heard)) {
      await store.makePrivate(env.DB, user, id, new Date().toISOString());
      return { saved: true, said: `Saved your audio privately. ${env.HOME || able({ ...env, AI: null }, "hears") ? "A" : "Cloudflare's"} speech model heard it once. No AI will hear it again.` };
    }
    if (!own) {
      if (heard && quick.may(env, me, item)) await store.setQuick(env.DB, user, id, item.file_id, heard);
      return { heard, unheard };
    }
    const to = message.reply_to_message?.message_id;
    if (!heard) {
      const asks = to && (await questions.at(env.DB, user, to))?.question_status === "open";
      return asks ? { saved: true, said: `I could not hear your answer, so please type it. The recording is saved as a note of its own.${unheard}` } : { unheard };
    }
    if (short) {
      // A recording as a reply to a card is saved as always, unless the card asked something or it says where to file it.
      const card = to && (await cards.cardsAt(env.DB, user, to)).length;
      const forCard = card && (isFiling(heard) || (cards.asked(message) && !isWish(heard) && !/[?？]\s*$/.test(heard)));
      const told = await reminders.heed(env, me, { ...message, voice: undefined, text: heard }, heard, when) ?? (card ? (forCard ? await replyToCard(env, user, { ...message, voice: undefined, text: heard }) : null) : await questions.answer(env, user, message, heard, when) ?? await memory.heed(env, me, message, heard, when)
        ?? await joins.wanted(env, user, message, heard, id, when));
      if (typeof told === "string") {
        await store.dropItem(env.DB, user, id);
        await store.deleteGoneFiles(env).catch(() => console.log("a file will be deleted later"));
        return { said: told };
      }
      if (told?.saved) unheard = ` ${told.saved}`;
    }
    if (!item.typed) {
      const joined = await joins.join(env, me, message, { id, kind: "voice", words: heard, now: when.now });
      if (joined) return { saved: true, said: joined.text, extra: { reply_markup: joined.reply_markup } };
    }
    if (short && asksAloud(heard) && await store.heardQuestion(env.DB, user, id, heard, new Date().toISOString())) return { heard, question: true };
    if (heard && quick.may(env, me, item)) await store.setQuick(env.DB, user, id, item.file_id, heard);
  } catch (error) {
    console.log(`the words of a voice note were not used: ${error?.name}`);
  }
  return { heard, unheard };
}

// All that your own server needs. Its key opens nothing else, so whoever breaks into it cannot read your messages.
function openToVps(env, route, url) {
  if (route === "POST /pc/ask") return Boolean(env.STANDBY);
  if (route === "GET /pc/backup") return !["items", "memory", "reminders"].includes(url.searchParams.get("table"));
  return ["GET /pc/health", "POST /pc/think", "POST /pc/import"].includes(route);
}

// All that a guest's PC may ask for, always about its own person. The rest is for the owner alone.
const FOR_GUESTS = ["GET /pc/items", "POST /pc/collected", "POST /pc/done", "POST /pc/report", "POST /pc/message",
  "GET /pc/commands", "POST /pc/commands", "POST /pc/cards", "GET /pc/graph", "POST /pc/graph", "POST /pc/ask",
  "GET /pc/asked", "GET /pc/backup", "POST /pc/question", "GET /pc/memory", "POST /pc/memory", "POST /pc/expired",
  "POST /pc/private"];

async function pc(request, env, path) {
  const key = request.headers.get("authorization")?.replace(/^Bearer /, "");
  const url = new URL(request.url);
  const route = `${request.method} ${path}`;
  const me = await whoIs(env, { pcKey: key, vpsKey: openToVps(env, route, url) && key });
  if (!me) return new Response("forbidden", { status: 403 });
  if (!me.owner && !FOR_GUESTS.includes(route) && !route.startsWith("GET /pc/files/")) {
    return json({ error: "Only the owner of this server can do that." }, 403);
  }
  const user = me.id;
  if (!me.owner) {
    env = forGuest(env);
    request = await people.limited(request, env, user, zone(env));
    if (request instanceof Response) return request;
  }

  if (route === "POST /pc/connect" && env.HOME) {
    await telegram(env, "deleteWebhook", {}); // home/main.js fetches the messages
    // The app needs an address that the phone can reach.
    await tellTelegram(env, "setChatMenuButton", { menu_button: env.PUBLIC_URL
      ? { type: "web_app", text: "Browse", web_app: { url: `${env.PUBLIC_URL}/app` } } : { type: "default" } });
    return json({ connected: true });
  }
  if (route === "POST /pc/connect") {
    await telegram(env, "setWebhook", {
      url: `${url.origin}/telegram`, secret_token: env.WEBHOOK_SECRET,
      allowed_updates: ["message", "edited_message", "callback_query"],
    });
    // The button next to the message field. The app itself lets only the owner in.
    await tellTelegram(env, "setChatMenuButton", {
      menu_button: { type: "web_app", text: "Browse", web_app: { url: `${url.origin}/app` } } });
    return json({ connected: true });
  }
  if (!user) return json({ error: "OWNER_ID is not set" }, 409);
  if (route === "GET /pc/items") {
    const after = Number(url.searchParams.get("after")) || 0;
    return json({ items: await store.waiting(env.DB, user, after, new Date().toISOString(),
      url.origin, zone(env), url.searchParams.get("joined") === "1") });
  }
  if (route === "POST /pc/collected") {
    const { id, updated_at } = await request.json();
    return json({ collected: await store.collected(env.DB, user, Number(id), String(updated_at)) });
  }
  if (route === "POST /pc/done") {
    const { ids } = await request.json();
    return json({ done: await store.finished(env.DB, user, Array.isArray(ids) ? ids : []) });
  }
  // A recording began with the word private, and only the PC could hear it. The PC gets it again as a private item.
  if (route === "POST /pc/private") {
    const { ids } = await request.json(), given = (Array.isArray(ids) ? ids : []).filter(Number.isInteger).slice(0, 10);
    for (const id of given) await store.makePrivate(env.DB, user, id, new Date().toISOString());
    return json({ private: true });
  }
  if (route === "POST /pc/report") {
    await saveReport(env.DB, user, await request.json(), new Date().toISOString());
    return json({ saved: true });
  }
  if (route === "POST /pc/message") {
    const { text } = await request.json();
    await sendMessage(env, user, { text: String(text).slice(0, me.owner ? undefined : 4000) });
    return json({ sent: true });
  }
  if (route === "GET /pc/health") {
    return json(await graph.health(env.DB, user, new Date().toISOString(), url.origin));
  }
  if (route === "POST /pc/think") return json({ text: await think(env, String((await request.json()).prompt)) });
  if (route === "POST /pc/import") {
    // What your own server saved while this one was down. A newer message replaces the older words.
    const now = new Date().toISOString();
    const { items } = await request.json(), set = await reminders.knownOf(env.DB, user, items.map((item) => item.message_id));
    for (const item of items) {
      const raw = JSON.parse(item.raw), hidden = await aboutPrivate(env, user, raw), given = hidden ? asPrivate(raw) : raw;
      const words = (given.text ?? given.caption ?? "").trim();
      const edit = Boolean(raw.edit_date);
      const later = set.has(raw.message_id) || (reminders.isOne(raw, words, zone(env)) && (edit || !await store.isSaved(env.DB, user, raw.message_id)))
        ? await reminders.heed(env, me, given, words, { zone: zone(env) }, edit) : null;
      if (typeof later === "string" && later) await sendMessage(env, user, { text: later });
      if (typeof later === "string") continue;
      if (hidden) Object.assign(item, { private: 1, kind: item.kind === "question" ? "text" : item.kind });
      // It does not know the cards, so an answer to one was saved there like any message.
      const told = raw.reply_to_message && !item.private ? await replyToCard(env, user, raw) : null;
      const said = told?.saved ?? told;
      if (said && typeof said === "string") await sendMessage(env, user, { text: said });
      if (typeof told === "string") continue;
      if (!item.private && !item.file_id
        && await joins.keepIt(env, user, raw, item.typed, Number.MAX_SAFE_INTEGER, { day: joins.dayOf(raw, now, zone(env)), now })) continue;
      const id = await store.saveItem(env.DB, user, item, item.created_at, now)
        ?? (await store.editItem(env.DB, user, item, now, true))?.id;
      if (id && !item.private && item.file_id && !notOwn(raw) && joins.keepsIt(item.typed)) await store.keepFiles(env.DB, user, [id], now);
    }
    await graph.dropPrivate(env.DB, user);
    return json({ imported: true });
  }
  if (route === "GET /pc/commands") return json({ commands: await cards.waitingCommands(env.DB, user) });
  if (route === "POST /pc/commands") {
    const done = await cards.finishCommands(env.DB, user, (await request.json()).done, (text) => sendMessage(env, user, { text }));
    await store.deleteGoneFiles(env).catch(() => console.log("a file will be deleted later"));
    return json({ done });
  }
  if (route === "POST /pc/cards") {
    const data = await request.json(), refused = me.owner ? null : await people.mayWrite(env, user, data, zone(env));
    if (refused) return refused;
    const sent = await cards.sendCards(env.DB, user, data.cards,
      (message) => sendMessage(env, user, message), new Date().toISOString(), zone(env));
    return json({ sent });
  }
  if (route === "GET /pc/graph") {
    // The PC asks for this before it asks Claude. So once nothing more may be written, Claude is not asked for nothing.
    if (!me.owner && !await people.spend(env.DB, user, "written", 0, today(env))) {
      return json({ error: people.reached("written", zone(env)) }, 429);
    }
    const [words, own] = ["for", "own"].map((name) => JSON.parse(url.searchParams.get(name) || "null"));
    return json(await graph.readGraph(env.DB, user, Array.isArray(words) ? words : null, own ?? []));
  }
  if (route === "POST /pc/graph") {
    const now = new Date().toISOString(), data = await request.json();
    const refused = me.owner ? null : await people.mayWrite(env, user, data, zone(env));
    return refused ?? json(await graph.saveGraph(env.DB, user, data, now, today(env)));
  }
  if (route === "POST /pc/ask") {
    const { question, graph_at, previous, seconds, memory: rules } = await request.json();
    // An old copy may lack what was just saved, or still name what was just made private.
    if (env.STANDBY && graph_at !== undefined && await graph.copied(env.DB) !== `mark:${graph_at}`) {
      return json({ error: "this copy is out of date" }, 409);
    }
    if (!me.owner && !await people.spend(env.DB, user, "questions", 1, today(env))) {
      return json({ answer: people.reached("questions", zone(env)), notes: [], found: [] });
    }
    const { shown, notes, found } = await respond(env, user, String(question),
      { previous, until: Date.now() + Math.min(seconds * 1000 || LIMIT, LIMIT),
        rules: Array.isArray(rules) ? rules.map(String) : [] });
    return json({ answer: shown, notes, found });
  }
  if (route === "POST /pc/question") return json({ sent: await questions.ask(env, user, await request.json(), zone(env)) });
  if (route === "GET /pc/memory") return json({ rules: await memory.active(env.DB, user) });
  if (route === "POST /pc/memory") {
    const data = await request.json(), now = new Date().toISOString();
    await memory.changed(env.DB, user, data, today(env), now);
    if (data.learned) await memory.learned(env, user, data.learned, today(env), now);
    return json({ rules: await memory.active(env.DB, user) });
  }
  if (route === "POST /pc/expired") {
    const { ids } = await request.json();
    const gone = await store.expire(env.DB, user, (Array.isArray(ids) ? ids : []).filter(Number.isInteger).slice(0, 200), today(env),
      new Date().toISOString());
    await store.deleteGoneFiles(env).catch(() => console.log("a file will be deleted later"));
    return json({ gone });
  }
  if (route === "GET /pc/asked") return json({ asked: await asked.wrongOnes(env.DB, user) });
  if (route === "GET /pc/backup") {
    const page = await graph.backupPage(env.DB, user, url.searchParams.get("table"),
      Number(url.searchParams.get("offset")) || 0, url.searchParams.get("after"));
    return page ? json(page) : json({ error: "no such table" }, 404);
  }
  if (route === "POST /pc/restore") {
    const { table, rows } = await request.json();
    const restored = await graph.restorePage(env.DB, user, table, rows);
    return restored === null ? json({ error: "no such table" }, 404) : json({ restored });
  }
  const wanted = route.match(/^GET \/pc\/files\/(\d+)$/);
  if (wanted) {
    const item = await store.fileOf(env.DB, user, Number(wanted[1]));
    if (!item?.file_id) return json({ error: "no file" }, 404);
    const own = env.FILES && item.file_key ? await env.FILES.get(item.file_key) : null;
    const body = own ? own.body : (await openAtTelegram(env, item.file_id)).body;
    return new Response(body, { headers: { "content-type": item.mime || "application/octet-stream" } });
  }
  return json({ error: "not found" }, 404);
}

export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    try {
      if (path === "/telegram" && request.method === "POST") return await webhook(request, env, ctx);
      if (path.startsWith("/pc/")) return await pc(request, env, path);
      if (!env.STANDBY && (path === "/app" || path.startsWith("/app/api/"))) {
        return await app(request, env, path, zone(env), (user, note) => forgetNote(env, user, note));
      }
      if (!env.STANDBY && path === "/mcp") {
        const key = request.headers.get("authorization")?.replace(/^Bearer /i, "");
        const me = await whoIs(env, { mcpKey: key });
        if (!me?.id) {
          return new Response("forbidden", { status: 401, headers: { "www-authenticate": "Bearer" } });
        }
        const kept = me.owner ? request : await people.limited(request, env, me.id, zone(env));
        return kept instanceof Response ? kept : await mcp(kept, env, me.id);
      }
      if (path === "/") return new Response("running", { headers: { "x-version": env.VERSION || "" } });
      return new Response("not found", { status: 404 });
    } catch (error) {
      // Never log the message: it can hold private words, or an address with the token in it.
      console.log(`failed: ${error?.name}`);
      return json({ error: "try again" }, 500);
    }
  },

  // Hourly: tell the owner what stopped, and copy files whose first copy failed.
  // Sunday morning in India: the weekly review.
  async scheduled(event, env) {
    // Every minute: the reminders whose time has come.
    if (event.cron === "* * * * *") return env.OWNER_ID && !env.STANDBY ? reminders.send(env, zone(env)) : undefined;
    if (event.cron === "30 4 * * SUN") {
      if (!env.OWNER_ID) return;
      await review(env, owner(env));
      if (env.STANDBY) return;
      for (const user of await graph.undecided(env.DB, owner(env))) {
        await review(env, user).catch((error) => console.log(`a weekly review failed: ${error?.name}`));
      }
      return;
    }
    if (env.OWNER_ID && !env.STANDBY) {
      // At home nothing is delivered to an address, so there is none to check.
      await checkAlerts(env, owner(env), zone(env), env.HOME ? async () => null : telegram, (text) => sendMessage(env, owner(env), { text }))
        .catch((error) => console.log(`checking for problems failed: ${error?.name}`));
    }
    if (env.OWNER_ID) await asked.clean(env.DB).catch(() => console.log("old answers were not cleaned"));
    if (env.OWNER_ID && !env.STANDBY) {
      await checkGuests(env, zone(env), (user, text) => sendMessage(env, user, { text }))
        .catch((error) => console.log(`checking for guests failed: ${error?.name}`));
      await store.dropSpoken(env.DB, new Date().toISOString()).catch(() => console.log("old spoken questions will be tried again"));
      await reminders.tidy(env.DB, new Date().toISOString()).catch(() => console.log("old reminders will be tried again"));
      await people.tidy(env.DB, new Date().toISOString()).catch(() => console.log("tidying up will be tried again"));
    }
    if (!env.FILES) return;
    await store.deleteGoneFiles(env).catch(() => console.log("a file will be deleted later"));
    for (const item of await store.uncopied(env.DB, 10, MAX_FILE)) {
      await copyFile(env, item).catch(() => console.log("file copy will be retried"));
    }
  },
};
