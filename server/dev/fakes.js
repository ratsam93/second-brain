// Stand-ins for Cloudflare and Telegram. The database is real SQLite, which D1 is built on.
import { createHmac, generateKeyPairSync, sign } from "node:crypto";
export { database } from "../src/sqlite.js";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
export const TELEGRAM_KEY = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url").toString("hex");

// What Telegram gives the app when `id` opens it.
export function initData({ id = 7, token = "t", age = 0, ...extra } = {}) {
  const fields = { auth_date: String(Math.floor(Date.now() / 1000) - age), query_id: "q",
    user: JSON.stringify({ id, first_name: "अ & b=c" }) };
  const lines = () => Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`);
  Object.assign(fields, extra);
  fields.signature ??= sign(null, Buffer.from([`${token.split(":")[0]}:WebAppData`, ...lines()].join("\n")), privateKey).toString("base64url");
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  const hash = createHmac("sha256", secret).update(lines().join("\n")).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}

export function bucket() {
  const files = new Map();
  return { files,
    put: async (key, body) => { files.set(key, await new Response(body).text()); },
    get: async (key) => (files.has(key) ? { body: files.get(key) } : null),
    delete: async (keys) => { for (const key of [keys].flat()) files.delete(key); } };
}

// Receipts are messages of their own, because the server needs their number. For a test
// that is the same as the answer to the call. `before`: how many calls there were.
export function receipt(db, { calls }, before) {
  const [{ last }] = db.sqlite.prepare("SELECT MAX(receipt_message) AS last FROM items").all();
  return calls.slice(before).find((call, i) => call.method === "sendMessage" && 1000 + before + i + 1 === last);
}

export function telegram() {
  const calls = [];
  const fake = { calls, down: false, webhook: { url: "" } };
  fake.fetch = async (url, options) => {
    if (fake.down) throw new Error(`cannot reach ${url}`);
    if (url.includes("/file/")) return new Response("file bytes");
    const method = url.split("/").pop();
    const body = options.body instanceof FormData ? Object.fromEntries(options.body) : JSON.parse(options.body);
    if (body.document) body.document = { name: body.document.name, text: await body.document.text() };
    calls.push({ method, ...body });
    if (method === "setWebhook") fake.webhook = { url: body.url };
    const results = { getFile: { file_path: "a/b.jpg" }, getWebhookInfo: fake.webhook, getMe: { username: "brain_bot" },
      sendMessage: { message_id: 1000 + calls.length } };
    return Response.json({ ok: true, result: results[method] ?? {} });
  };
  return fake;
}
