// One person's chat with the server, for the tests: chat({ai}) -> what to send, press and look at.
// `ai`: {see, hear, think}, each gets what the model gets and returns what it says. A missing one fails.
import worker from "../src/index.js";
import { bucket, database, receipt, telegram } from "./fakes.js";

const DAY = 24 * 3600;

export function chat({ ai = {}, guest = false, ...settings } = {}) {
  console.log = () => {};
  const id = guest ? 8 : 7, tg = telegram(), asked = [];
  const env = { DB: database(), FILES: bucket(), TELEGRAM_BOT_TOKEN: "t", WEBHOOK_SECRET: "h", PC_KEY: "k", OWNER_ID: "7", CHAT_MODEL: "chat", ...settings };
  env.AI ??= { run: async (model, given) => {
    const kind = given.audio ? "hear" : Array.isArray(given.messages[0].content) ? "see" : "think";
    asked.push({ kind, model, given, prompt: given.messages?.[0].content });
    if (!ai[kind]) throw new Error("no model");
    const said = await ai[kind](kind === "hear" ? given.audio : given.messages[0].content);
    return kind === "hear" ? { text: said } : kind === "see" ? { choices: [{ message: { content: said } }] } : { response: said };
  } };
  globalThis.fetch = tg.fetch;
  const sql = (text, ...values) => env.DB.sqlite.prepare(text).all(...values).map((row) => ({ ...row }));
  if (guest) {
    sql(`INSERT INTO people (user_id, name, created_at, agreed_at, pc_key_hash) VALUES ('8', 'Ravi', 'x', 'x', ?) RETURNING 1`, "2c70e12b7a0646f92279f427c7b38e7334d8e5389cff167a1dc30e73f826b683"); // of "key"
  }
  const now = Math.floor(Date.now() / 1000), c = { env, tg, ai, asked, sql, id, now, number: 0 };
  c.post = async (update) => {
    const later = [], before = tg.calls.length;
    const response = await worker.fetch(new Request("https://s.example/telegram", { method: "POST",
      headers: { "x-telegram-bot-api-secret-token": "h" }, body: JSON.stringify(update) }), env, { waitUntil: (p) => later.push(p) });
    const text = await response.text();
    await Promise.all(later);
    return { status: response.status, ...(text.startsWith("{") ? JSON.parse(text) : receipt(env.DB, tg, before) ?? { text }) };
  };
  c.send = (message, type = "message") => c.post({ [type]: { message_id: ++c.number, date: now, chat: { id }, from: { id },
    ...(typeof message === "string" ? { text: message } : message) } });
  c.edit = (message) => c.send(message, "edited_message");
  c.reply = (to, message) => c.send({ reply_to_message: { message_id: to }, ...(typeof message === "string" ? { text: message } : message) });
  c.press = async (data, message = { message_id: 1, chat: { id } }) => {
    await c.post({ callback_query: { id: "1", from: { id }, data, message } });
    return tg.calls.filter((call) => call.method === "answerCallbackQuery").at(-1)?.text;
  };
  c.pc = async (route, body) => {
    const [method, path] = route.split(" ");
    const response = await worker.fetch(new Request(`https://s.example/pc/${path}`, { method,
      headers: { authorization: `Bearer ${guest ? "key" : "k"}` }, body: body && JSON.stringify(body) }), env, {});
    return response.json();
  };
  c.sent = () => tg.calls.filter((call) => call.method === "sendMessage");
  c.last = () => c.sent().at(-1);
  c.lastNumber = () => 1000 + tg.calls.findLastIndex((call) => call.method === "sendMessage") + 1; // as fakes.js counts
  c.buttons = (call) => (call.reply_markup?.inline_keyboard ?? []).flat();
  c.items = async () => (await c.pc("GET items")).items;
  c.commands = async () => (await c.pc("GET commands")).commands;
  c.older = (days = 1) => sql("UPDATE items SET created_at = ?, raw = json_set(raw, '$.date', ?) RETURNING 1",
    new Date((now - days * DAY) * 1000).toISOString(), now - days * DAY);
  c.take = async (done = true) => {
    const items = await c.items();
    for (const i of items) await c.pc("POST collected", i);
    if (done) await c.pc("POST done", { ids: items.map((i) => i.id) });
    return items;
  };
  c.item = (n) => sql("SELECT * FROM items WHERE id = ?", n)[0];
  c.hour = () => worker.scheduled({ cron: "17 * * * *" }, env);
  return c;
}

export const photo = (extra) => ({ photo: [{ file_id: "small" }, { file_id: "p", file_size: 9 }], ...extra });
export const voice = (extra, duration = 5) => ({ voice: { file_id: "v", duration, file_size: 2000 }, ...extra });
