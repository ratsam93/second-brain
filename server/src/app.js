// The app inside Telegram: one page (src/page.js) and the calls it makes. Telegram signs who opened it,
// so there is no password: https://core.telegram.org/bots/webapps

import * as graph from "./graph.js";
import { addCommand } from "./cards.js";
import { local } from "./message.js";
import page from "./page.js";
import { limited, whoIs } from "./people.js";

const MAX_AGE = 24 * 3600;
// Telegram's public key, from the page above. Only Telegram can sign for it, but whoever has the bot token,
// such as your own server, could make the "hash".
const TELEGRAM_KEY = "e7bf03a2fa4602af4580703d88dda5bb59f32ed8b02a56c187fe7d34caed242d";
export const PAGE = 20;

const json = (data, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });
const text = (value, most = 200) => String(value ?? "").trim().slice(0, most);

// The number of the person, when Telegram signed this for our bot, today. Else "".
export async function signedBy(initData, token, telegramKey = TELEGRAM_KEY) {
  const fields = new URLSearchParams(initData);
  const hash = fields.get("hash") ?? "";
  if (!token || !/^[0-9a-f]{64}$/.test(hash)) return "";
  fields.delete("hash");
  const signed = [...fields].map(([name, value]) => `${name}=${value}`).sort().join("\n");
  const bytes = (value) => new TextEncoder().encode(value);
  const hmac = (secret, use) => crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, [use]);
  const secret = await crypto.subtle.sign("HMAC", await hmac(bytes("WebAppData"), "sign"), bytes(token));
  const fromHex = (hex) => Uint8Array.from(hex.match(/../g), (pair) => parseInt(pair, 16));
  if (!await crypto.subtle.verify("HMAC", await hmac(secret, "verify"), fromHex(hash), bytes(signed))) return "";
  const signature = fields.get("signature") ?? "";
  if (!/^[\w-]{86}(==)?$/.test(signature)) return "";
  fields.delete("signature");
  const checked = [`${token.split(":")[0]}:WebAppData`, ...[...fields].map(([name, value]) => `${name}=${value}`).sort()].join("\n");
  const theirs = await crypto.subtle.importKey("raw", fromHex(telegramKey), { name: "Ed25519" }, false, ["verify"]);
  const seal = Uint8Array.from(atob(signature.slice(0, 86).replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
  if (!await crypto.subtle.verify("Ed25519", theirs, seal, bytes(checked))) return "";
  if (!(Date.now() / 1000 - Number(fields.get("auth_date")) <= MAX_AGE)) return "";
  try {
    return String(JSON.parse(fields.get("user")).id ?? "");
  } catch {
    return "";
  }
}

// What a search may ask for. Claude (src/mcp.js) uses the same.
export const matches = (db, user, asked) => graph.listMatches(db, user, {
  list: text(asked.list), type: text(asked.type), city: text(asked.city), diet: text(asked.diet),
  from: text(asked.from), to: text(asked.to), words: text(asked.words).split(/\s+/).filter(Boolean),
  offset: Math.max(0, Math.floor(Number(asked.offset)) || 0), limit: PAGE });

// What the first screen needs, in one call.
async function start(db, user) {
  const values = (column) => db.prepare(`SELECT ${column} AS value FROM notes
    WHERE user_id = ? AND status = 'current' AND ${column} <> '' GROUP BY 1 ORDER BY COUNT(*) DESC LIMIT 100`).bind(user);
  const [lists, issues, [types, cities]] = await Promise.all([
    graph.allLists(db, user), graph.openIssues(db, user, 0), db.batch([values("type"), values("city")])]);
  return { lists, issues: issues.total, types: types.results.map((r) => r.value),
    cities: cities.results.map((r) => r.value).sort((a, b) => a.localeCompare(b)) };
}

const gone = { error: "This note is no longer there." };

const calls = {
  start: (db, user) => start(db, user),
  search: (db, user, asked) => matches(db, user, asked),
  list: async (db, user, { key }) => await graph.listHistory(db, user, text(key)) ?? { error: "This list is no longer there." },
  note: async (db, user, { path }) => await graph.noteOf(db, user, text(path, 1000)) ?? gone,
  issues: (db, user, { offset }) => graph.openIssues(db, user, Math.max(0, Math.floor(Number(offset)) || 0)),
  decide: async (db, user, { id, archive }, { today }) => ({ done: await graph.decide(db, user, Number(id), archive === true, today) }),
  async archive(db, user, { path, archived }, { today }) {
    if (!await graph.noteOf(db, user, text(path, 1000))) return gone;
    await (archived === true ? graph.archiveNote : graph.unarchiveNote)(db, user, text(path, 1000), today);
    return { done: true };
  },
  async forget(db, user, { path }, { forget }) {
    if (!await graph.noteOf(db, user, text(path, 1000))) return gone;
    await forget(text(path, 1000));
    return { done: true };
  },
  // The PC changes the note on its next run and sends it back.
  async correct(db, user, { path, words }, { today }) {
    if (!text(words)) return { error: "Write what should change." };
    if (!await graph.noteOf(db, user, text(path, 1000))) return gone;
    await addCommand(db, user, { kind: "correct", path: text(path, 1000), text: text(words, 4000), sent: today },
      new Date().toISOString());
    return { done: true };
  },
};

function show() {
  const nonce = crypto.randomUUID();
  return new Response(page.replaceAll("NONCE", nonce), { headers: {
    "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
    // Telegram on the web shows the page in a frame. Nobody else may.
    "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}' https://telegram.org/js/telegram-web-app.js; `
      + `style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; `
      + "frame-ancestors https://web.telegram.org https://*.web.telegram.org" } });
}

// `forget` deletes a note everywhere, as the button under a card does.
export async function app(request, env, path, zone, forget) {
  if (path === "/app" && request.method === "GET") return show();
  const name = path.replace("/app/api/", "");
  if (request.method !== "POST" || !Object.hasOwn(calls, name)) return json({ error: "Not found." }, 404);
  const signed = request.headers.get("authorization")?.replace(/^tma /, "") ?? "";
  const id = await signedBy(signed, env.TELEGRAM_BOT_TOKEN, env.TEST_TELEGRAM_KEY);
  const me = id ? await whoIs(env, { chat: id }) : null, user = me?.id;
  if (!user) {
    return json({ error: "Telegram could not confirm that it is you. Close this and open it again from your bot." }, 403);
  }
  if (!me.owner) {
    request = await limited(request, env, user, zone);
    if (request instanceof Response) return request;
  }
  const asked = await request.json().catch(() => null);
  if (!asked || typeof asked !== "object") return json({ error: "Not understood." }, 400);
  const answer = await calls[name](env.DB, user, asked,
    { today: local(new Date().toISOString(), zone).slice(0, 10), forget: (note) => forget(user, note) });
  return json(answer, answer.error ? 422 : 200);
}
