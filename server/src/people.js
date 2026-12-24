// Everyone who may use this server: the owner, and the people the owner invited, called guests here.

import { local } from "./message.js";
import { owner } from "./store.js";

const hash = async (text) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
const hashed = async (text) => [...await hash(text)].map((b) => b.toString(16).padStart(2, "0")).join("");
const random = (bytes) => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(bytes))))
  .replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

// Compares fixed-length digests, so timing says nothing about the secret.
export async function matches(given, expected) {
  if (!given || !expected) return false;
  const [a, b] = await Promise.all([hash(given), hash(expected)]);
  let different = 0;
  for (let i = 0; i < a.length; i++) different |= a[i] ^ b[i];
  return different === 0;
}

// The one place that decides whose data a request may touch: {id, owner}, or null for nobody.
// Give one of: who wrote at Telegram, a key for /pc or a key for /mcp. The owner costs no database call.
// `vpsKey`: the key that was given, for the few calls that the owner's own server may make.
export async function whoIs(env, { chat, pcKey, vpsKey, mcpKey }) {
  const isOwner = chat !== undefined ? Boolean(env.OWNER_ID) && String(chat) === owner(env)
    : await matches(pcKey, env.PC_KEY) || await matches(vpsKey, env.VPS_KEY) || await matches(mcpKey, env.MCP_KEY);
  if (isOwner) return { id: owner(env), owner: true };
  // The owner's own server never works for guests.
  if (env.STANDBY || !env.OWNER_ID) return null;
  const [column, value] = chat !== undefined ? ["user_id", String(chat)]
    : pcKey ? ["pc_key_hash", await hashed(pcKey)] : mcpKey ? ["mcp_key_hash", await hashed(mcpKey)] : [];
  if (!value) return null;
  const row = await env.DB.prepare(`SELECT user_id FROM people WHERE ${column} = ? AND status = 'active'`).bind(value).first();
  return row && { id: row.user_id, owner: false };
}

const DAY = 24 * 3600_000;

// It takes the place of an unused one for the same name. replaced: whether there was one.
export async function invite(db, name, now) {
  const code = random(24);
  const [{ results: old }] = await db.batch([
    db.prepare("DELETE FROM invites WHERE used = 0 AND name = ? RETURNING name").bind(name),
    db.prepare("INSERT INTO invites (code_hash, name, expires_at) VALUES (?, ?, ?)")
      .bind(await hashed(code), name, new Date(Date.parse(now) + DAY).toISOString())]);
  return { code, replaced: old.length > 0 };
}

// The name in the invitation, or undefined if it is not valid for this person.
export const openInvite = async (db, user, code, now) => (await db.prepare(
  `UPDATE invites SET opened_by = ?1 WHERE code_hash = ?2 AND used = 0 AND expires_at > ?3 AND opened_by IN ('', ?1)
   RETURNING name`).bind(user, await hashed(code), now).first())?.name;

export async function agree(db, user, now) {
  const [{ results: [row] }] = await db.batch([
    db.prepare(`INSERT INTO people (user_id, name, created_at, agreed_at)
       SELECT ?1, name, ?2, ?2 FROM invites WHERE opened_by = ?1 AND used = 0 AND expires_at > ?2 LIMIT 1
       ON CONFLICT (user_id) DO UPDATE SET name = excluded.name, status = 'active', agreed_at = excluded.agreed_at
       RETURNING name`).bind(user, now),
    db.prepare("UPDATE invites SET used = 1 WHERE opened_by = ?").bind(user),
  ]);
  return row?.name;
}

export const list = async (db) => (await db.prepare(
  "SELECT user_id AS id, name, agreed_at, pc_key_hash <> '' AS pc FROM people WHERE status = 'active' ORDER BY agreed_at LIMIT 50",
).all()).results;

export const nameOf = async (db, user) => (await db.prepare(
  "SELECT name FROM people WHERE user_id = ? AND status = 'active'").bind(user).first())?.name;

// A new key takes the place of the old one. `kind`: pc or mcp.
export async function newKey(db, user, kind) {
  const key = random(32);
  await db.prepare(`UPDATE people SET ${kind === "pc" ? "pc_key_hash" : "mcp_key_hash"} = ? WHERE user_id = ? AND status = 'active'`)
    .bind(await hashed(key), user).run();
  return key;
}

// The columns of the table people. A PC that runs every 10 minutes makes about 1,000 calls a day.
export const LIMITS = { messages: 200, questions: 30, speech: 600, calls: 3000, written: 6000 };

// Counts what a guest uses. False: that would be over today's limit, and nothing was counted.
// The last thing written may go over it, so that then even an empty one is refused: the PC takes that as
// "not now" and does not blame its notes.
export async function spend(db, user, what, amount, today) {
  if (!Object.hasOwn(LIMITS, what)) throw new RangeError("no such limit");
  const used = (name) => `CASE WHEN day = ?2 THEN ${name} ELSE 0 END`;
  const set = Object.keys(LIMITS).map((name) => `${name} = ${used(name)}${name === what ? " + ?3" : ""}`);
  return Boolean(await db.prepare(`UPDATE people SET ${set}, day = ?2
     WHERE user_id = ?1 AND status = 'active' AND ${used(what)} + ${what === "written" ? 1 : "?3"} <= ${LIMITS[what]} RETURNING user_id`)
    .bind(user, today, amount).first());
}

const refuse = (status, error) => Response.json({ error }, { status });

// What comes from a guest's PC, app or Claude: the request to go on with, or the answer that refuses it.
export async function limited(request, env, user, zone) {
  const { url, method, headers } = request, most = 1_000_000;
  const tooBig = () => refuse(413, "That is too much at once.");
  if (Number(headers.get("content-length")) > most) return tooBig();
  const body = method === "POST" ? await request.text() : undefined;
  if (body?.length > most) return tooBig();
  if (!await spend(env.DB, user, "calls", 1, local(new Date().toISOString(), zone).slice(0, 10))) {
    return refuse(429, reached("calls", zone));
  }
  return new Request(url, { method, headers, body });
}

const amount = (data) => (typeof data === "string" ? data.length / 1000
  : Array.isArray(data) ? data.reduce((sum, one) => sum + 1 + amount(one), 0)
  : data ? amount(Object.values(data)) - Object.keys(data).length : 0);
const NOTES = 5000, LETTERS = 50_000_000; // of one guest, because all share one database of 500 MB

// Whether a guest's PC may write this. Null, or the answer that refuses it. What only takes notes away always may.
export async function mayWrite(env, user, { forget = [], paths: _, ...data }, zone) {
  const gone = new Set(forget), notes = (data.notes ?? []).filter((n) => !gone.has(n.path));
  const size = amount({ ...data, notes });
  if (gone.size && !size) return null;
  if (size > 2000) return refuse(413, "That is too much at once.");
  if (!await spend(env.DB, user, "written", Math.max(5, Math.ceil(size)), local(new Date().toISOString(), zone).slice(0, 10))) {
    return refuse(429, reached("written", zone));
  }
  if (!notes.length) return null;
  const others = await env.DB.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(summary) + LENGTH(body)), 0) AS letters FROM notes
     WHERE user_id = ? AND path NOT IN (SELECT value FROM json_each(?))`).bind(user, JSON.stringify(notes.map((n) => n.path))).first();
  return others.n + notes.length > NOTES || others.letters + size * 1000 > LETTERS
    ? refuse(413, "There is no room for more notes on this server.") : null;
}

// Every table with something of a person in it, and its columns. A new one has to be added here, or it
// would be left out of an export and left behind after a removal: test/people.test.js checks that.
const OWN = "user_id = ?1", OF_NOTES = "note_id IN (SELECT id FROM notes WHERE user_id = ?1)";
export const TABLES = {
  claims: [OF_NOTES, "note_id from_id rel to_id since sure"],
  mentions: [OF_NOTES, "note_id topic_id"],
  issues: [OWN, "id note_id text ask status created_at"],
  edges: [OWN, "id from_id rel to_id note_id since until reason replaced_by"],
  names: [OWN, "key name topic_id"],
  topics: [OWN, "id key name kind about"],
  notes: [OWN, "id path title type summary body url city diet saved status issue items archived_at missing"],
  items: [OWN, "id message_id kind typed url file_id file_name mime size file_key album private status issue raw created_at "
    + "updated_at as_note quick about question question_message asked_in receipt_message question_status keep file_gone"],
  memory: [OWN, "id kind text status replaced_by message_id shown_message item_id day created_at updated_at"],
  reminders: [OWN, "id message_id said text due repeat status guessed about try_at tries shown_message messages private moved_by asked_at created_at updated_at"],
  commands: [OWN, "id kind path text sent created_at status result message_id"],
  cards: [OWN, "message_id pos path items mark sent_at"],
  asked: [OWN, "id item_id message_id question answer notes found filter wrong created_at"],
  seen: [OWN, "pc_at address joins"],
  stamps: [OWN, "graph_at checked_at address keep_said"],
  reports: [OWN, "at data claude bad_since backup_at"],
  alerts: [OWN, "problem since"],
};

const erase = (db, user) => [
  "INSERT OR IGNORE INTO gone_files SELECT file_key FROM items WHERE user_id = ?1 AND file_key <> ''",
  "DELETE FROM notes_fts WHERE rowid IN (SELECT id FROM notes WHERE user_id = ?1)",
  ...Object.entries(TABLES).map(([table, [theirs]]) => `DELETE FROM ${table} WHERE ${theirs}`),
].map((sql) => db.prepare(sql).bind(user));

// Shuts the door and deletes everything in one step. The bare number stays until the hourly job, which
// deletes once more what a request that was still running may have written after this. By then they may have
// opened a new invitation, so those are deleted only here.
// `links`: also all unused invitations, because an older one could bring this person back. Returns how many.
export const remove = async (db, user, links = false) => (await db.batch([
  db.prepare("UPDATE people SET status = 'removed', name = '', pc_key_hash = '', mcp_key_hash = '' WHERE user_id = ?").bind(user),
  ...erase(db, user),
  db.prepare("DELETE FROM invites WHERE opened_by = ? AND used = 1").bind(user),
  db.prepare("DELETE FROM invites WHERE opened_by = ?1 OR (?2 AND used = 0) RETURNING name").bind(user, links ? 1 : 0),
])).at(-1).results.length;

export async function tidy(db, now) {
  const [, { results: [gone] }] = await db.batch([
    db.prepare("DELETE FROM invites WHERE expires_at <= ?").bind(now),
    db.prepare("SELECT user_id FROM people WHERE status = 'removed' LIMIT 1"),
  ]);
  if (gone) {
    await db.batch([...erase(db, gone.user_id),
      db.prepare("DELETE FROM people WHERE user_id = ? AND status = 'removed'").bind(gone.user_id)]);
  }
}

// Everything of one person as the parts of one JSON text. The database writes the JSON, in pieces below its
// limit of 2 MB for one value, because doing that here takes more than the free plan's processing time.
export async function exported(db, user, now) {
  const all = [["profile", [OWN, `name created_at agreed_at day ${Object.keys(LIMITS).join(" ")}`], "people"],
    ...Object.entries(TABLES).map(([table, how]) => [table, how, table])];
  const pages = await db.batch(all.map(([, [theirs, columns], table]) => db.prepare(
    `SELECT group_concat(line, ',') AS lines FROM (SELECT line, SUM(length(line)) OVER (ORDER BY n) / 400000 AS part FROM (
       SELECT ROW_NUMBER() OVER () AS n, json_object(${columns.split(" ").map((c) => `'${c}', "${c}"`)}) AS line
       FROM ${table} WHERE ${theirs})) GROUP BY part ORDER BY part`).bind(user)));
  return [`{"exported_at":"${now}"`, ...all.flatMap(([name], i) => [
    `,\n"${name}":[`, ...pages[i].results.flatMap(({ lines }, n) => (n ? [",", lines] : [lines])), "]"]), "}\n"];
}

const LIMIT_TEXT = `${LIMITS.messages} messages, ${LIMITS.questions} questions and ${LIMITS.speech / 60} minutes of spoken questions`;

export const reached = (what, zone) => ({
  messages: `You have reached today's limit of ${LIMITS.messages} messages, so this was not saved. Please send it again tomorrow.`,
  questions: `You have reached today's limit of ${LIMITS.questions} questions. Please ask again tomorrow.`,
  speech: `Today's ${LIMITS.speech / 60} minutes of speech are used up, so I did not listen whether it is a question.`,
  calls: "Your PC, the app and the commands have used up what they may ask in one day.",
  written: "Your PC has sent as many notes as it may in one day. It goes on by itself tomorrow.",
})[what] + ` A new day starts at midnight (${zone}).`;

export const notice = (name, { copies, listens, second }) => `Hello ${name}. You are invited to use this second brain. Please read this first.

- What you send, your notes and your questions are stored in a database at Cloudflare that belongs to the owner of this bot. ${
  copies ? "Copies of your files are stored there too." : "Your files stay at Telegram."}
- The owner runs this server and could technically read all of it, also what you mark as private.
- Every message passes through Telegram and Cloudflare. They could technically read it too.${second ? `
- The owner also has a second server, for when Cloudflare is down. It knows your Telegram number. Your messages reach it then, but it does not keep or answer them.` : ""}
- Questions you type or speak go to an AI model at Cloudflare, with the notes that fit.${
  listens ? " To notice a spoken question, its speech model listens to your short voice notes, even if you say \"private\" in them. "
    + "Type what no AI may get, with the word private in front." : ""}
- Nothing is read in depth until you connect your own PC with your own Claude. Then what you save goes to Claude under your account.
- Each day you can use ${LIMIT_TEXT}.
- /export sends you all your data. /deleteme deletes it. Cloudflare's own history keeps a copy for up to 7 days more.

Until you agree, only your Telegram number is kept with this invitation, for about a day.`;

export const HELP = "/connect sets up your own PC, which reads what you save and makes notes of it. "
  + "/claude lets your own Claude read your notes. /export sends you all your data and /deleteme deletes it.";

export const pcKeyText = (address, key) => `This key connects your own PC. It is shown only once, and an older one no longer works.

1. Set up the program on your PC as its page docs/for-other-people.md says.
2. Sign in to Claude Code there with your own account.
3. Put these two lines into the file .env in the program's folder:

SERVER_URL=${address}
SERVER_KEY=${key}

Then delete this message. Whoever has the key can read everything you saved.`;

export const claudeKeyText = (address, key) => `This key lets your own Claude read your notes. It cannot change anything. It is shown only once, and an older one no longer works.

1. In Claude, open Settings, Connectors, Add custom connector.
2. Address: ${address}/mcp
3. Choose API key as the sign-in method and send it as Authorization: Bearer. The key:

${key}

Then delete this message. Whoever has the key can read your notes. What Claude reads goes to Anthropic.`;
