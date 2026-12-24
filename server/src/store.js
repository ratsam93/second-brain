// Everything that touches the items.

import { details } from "./message.js";

// Whose server this is. Who a request belongs to is decided in people.js.
export const owner = (env) => String(env.OWNER_ID ?? "");

export const isSaved = async (db, user, message) => Boolean(await db.prepare(
  "SELECT 1 FROM items WHERE user_id = ? AND message_id = ?").bind(user, message).first());

const COLUMNS = ["message_id", "kind", "typed", "url", "file_id", "file_name", "mime", "size",
                 "album", "private", "issue", "raw"];

const ofAlbum = (what) => `(i.${what} OR EXISTS (SELECT 1 FROM items p WHERE p.user_id = i.user_id
  AND p.album = i.album AND p.album <> '' AND p.${what} = 1))`;
export const ALBUM_PRIVATE = ofAlbum("private");
const ALBUM_KEPT = ofAlbum("keep");
// An open question was about how the item was before.
export const CLOSES = "question_status = CASE question_status WHEN 'open' THEN 'closed' ELSE question_status END";

// Deletes these rules for good. One that was in use gives back the rules it had replaced, as Undo does.
export const dropRules = (which) => [`UPDATE memory SET status = 'active', replaced_by = 0 WHERE user_id = ?1 AND status = 'gone'
    AND replaced_by IN (SELECT id FROM memory WHERE user_id = ?1 AND status = 'active' AND ${which})`,
  `DELETE FROM memory WHERE user_id = ?1 AND ${which}`];

// What was asked and said about private items, and learned from that, is private as well. It is deleted, wherever it is.
const PRIVATE = `SELECT id FROM items WHERE user_id = ?1 AND (private = 1 OR (album <> '' AND album IN
  (SELECT album FROM items WHERE user_id = ?1 AND private = 1)))`;
const takeBack = (db, user) => [...dropRules(`item_id IN (${PRIVATE})`),
  `DELETE FROM commands WHERE user_id = ?1 AND ((kind IN ('answer', 'skip') AND path IN (SELECT CAST(id AS TEXT) FROM (${PRIVATE})))
     OR (kind = 'correct' AND path IN (SELECT c.path FROM cards c, json_each(c.items) j
       WHERE c.user_id = ?1 AND c.path <> '' AND j.value IN (${PRIVATE}))))`,
  `UPDATE items SET question = '', question_status = 'closed' WHERE user_id = ?1 AND question_status <> '' AND id IN (${PRIVATE})`,
].map((sql) => db.prepare(sql).bind(user));

// One private picture makes its whole album private, so the others go to the PC again.
// Those still waiting get a new updated_at too, so that a copy the PC took as public is refused.
// What was said about something private is private as well, and goes to the PC as items of its own.
const hideRest = (db, user, album, now) => [db.prepare(
  `UPDATE items SET status = 'waiting', updated_at = ?, quick = '', ${CLOSES}
   WHERE user_id = ? AND album = ? AND album <> '' AND private = 0`,
).bind(now, user, album), db.prepare(
  `UPDATE items SET private = 1, about = 0, quick = '', status = 'waiting', updated_at = ?
   WHERE user_id = ? AND about <> 0 AND EXISTS (SELECT 1 FROM items i WHERE i.id = items.about AND i.user_id = items.user_id
     AND ${ALBUM_PRIVATE})`).bind(now, user), ...takeBack(db, user)];

async function saveRow(db, user, item, now, statement, isNew) {
  if (!item.private || (isNew && !item.album)) return statement.first();
  const [{ results }] = await db.batch([statement, ...hideRest(db, user, item.album, now)]);
  return results[0];
}

export async function saveItem(db, user, item, created, now = created) {
  const names = ["user_id", ...COLUMNS, "created_at", "updated_at"];
  const row = await saveRow(db, user, item, now, db.prepare(
    `INSERT INTO items (${names}) VALUES (${names.map(() => "?")})
     ON CONFLICT (user_id, message_id) DO NOTHING RETURNING id`,
  ).bind(user, ...COLUMNS.map((c) => item[c]), created, now), true);
  return row?.id ?? null; // null: this message was already saved
}

const SENT = (raw) => `COALESCE(json_extract(${raw}, '$.edit_date'), json_extract(${raw}, '$.date'), 0)`;

// An edited message replaces the words, and goes back to the PC if it had already been there.
// A recording can be private because you said so in it, so it stays private under another caption.
// A message about another item stays with it, and that item goes to the PC again. Made private, it stands alone.
// What the quick look saw goes, only the words of a recording that belongs to another item are still needed.
// `imported`: a copy from your own server, which may be older than what is here. It never undoes "private".
// Returns {id, about}, or null if nothing was changed.
export async function editItem(db, user, item, now, imported = false) {
  const set = COLUMNS.filter((c) => c !== "message_id");
  const row = await saveRow(db, user, item, now, db.prepare(
    `UPDATE items SET ${set.map((c) => (c === "private" ? "private = max(?, private * (kind = 'voice'))"
      : c === "kind" ? "kind = CASE WHEN about <> 0 AND ?1 = 'question' THEN 'text' ELSE ?1 END" : `${c} = ?`))},
       status = CASE WHEN about <> 0 AND NOT ? THEN 'done' ELSE 'waiting' END, as_note = 0, updated_at = ?,
       file_key = CASE WHEN file_id = ? THEN file_key ELSE '' END, file_gone = CASE ? WHEN '' THEN file_gone ELSE '' END,
       quick = CASE WHEN about <> 0 AND kind = 'voice' AND file_id IN (?, '') AND NOT ? THEN quick ELSE '' END,
       ${CLOSES}
     WHERE user_id = ? AND message_id = ? AND raw <> ?
       ${imported ? `AND ${SENT("raw")} <= ${SENT("?")} AND private <= ?` : ""} RETURNING id, about, private`,
  ).bind(...set.map((c) => item[c]), item.private, now, item.file_id, item.file_id, item.file_id, item.private,
    user, item.message_id, item.raw, ...(imported ? [item.raw, item.raw, item.private] : [])));
  if (!row) return null;
  if (row.about) {
    await db.batch([
      db.prepare("UPDATE items SET about = 0 WHERE user_id = ? AND id = ? AND private = 1").bind(user, row.id),
      db.prepare("UPDATE items SET status = 'waiting', updated_at = ? WHERE user_id = ? AND id = ?").bind(now, user, row.about),
    ]);
  }
  return { id: row.id, about: row.private ? 0 : row.about };
}

export const earlierWithUrl = (db, user, url, id) => db.prepare(
  "SELECT created_at FROM items WHERE user_id = ? AND url = ? AND id < ? ORDER BY id LIMIT 1",
).bind(user, url, id).first();

export const earlierInAlbum = (db, user, album, id) => db.prepare(
  "SELECT id FROM items WHERE user_id = ? AND album = ? AND id < ? LIMIT 1",
).bind(user, album, id).first();

export async function counts(db, user) {
  // A question was answered at once. It only waits for the PC's list of questions. What was said about another
  // item counts with that one.
  const { results } = await db.prepare(
    "SELECT status, COUNT(*) AS n FROM items WHERE user_id = ? AND kind <> 'question' AND about = 0 GROUP BY status",
  ).bind(user).all();
  const seen = await db.prepare("SELECT pc_at FROM seen WHERE user_id = ?").bind(user).first();
  return { ...Object.fromEntries(results.map((r) => [r.status, r.n])), pc_at: seen?.pc_at };
}

// Pictures of one album arrive one by one, so a new album waits until the last of them is surely here.
// And a picture, a recording or a file waits for what you may say about it, unless you have done that.
const ALBUM_WAIT = 3 * 60_000;

// `joins`: this PC knows `joined`. An older program ignores it and files the item without those words. So the first time
// that a PC says it, it gets the items again that something was said about.
export async function waiting(db, user, after, now, address, zone, joins = false) {
  const settled = new Date(Date.parse(now) - ALBUM_WAIT).toISOString();
  const [{ results: [seen] }, { results }] = await db.batch([
    db.prepare(
      `INSERT INTO seen (user_id, pc_at, address) VALUES (?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET pc_at = excluded.pc_at, address = excluded.address RETURNING joins`,
    ).bind(user, now, address),
    db.prepare(
      `SELECT id, kind, typed, url, file_id <> '' AS has_file, file_name, mime, size, album,
         ${ALBUM_PRIVATE} AS private, issue, as_note, created_at, updated_at, raw, ${ALBUM_KEPT} AS keep, file_gone
       FROM items i WHERE user_id = ?1 AND status = 'waiting' AND id > ?2
         AND (i.kind NOT IN ('photo', 'voice', 'video', 'file') OR i.created_at <= ?3
           OR EXISTS (SELECT 1 FROM items c WHERE c.about = i.id AND c.about <> 0 AND c.user_id = i.user_id))
         AND NOT EXISTS (SELECT 1 FROM items n WHERE n.user_id = i.user_id
           AND n.album = i.album AND n.album <> '' AND n.created_at > ?3)
       ORDER BY id LIMIT 50`,
    ).bind(user, after, settled),
  ]);
  if (joins && !seen.joins) {
    await db.batch([
      db.prepare(`UPDATE items SET status = 'waiting', updated_at = ?2 WHERE user_id = ?1 AND status IN ('collected', 'done')
         AND id IN (SELECT about FROM items WHERE user_id = ?1 AND about <> 0 AND private = 0)`).bind(user, now),
      db.prepare("UPDATE seen SET joins = 1 WHERE user_id = ?").bind(user),
    ]);
    return waiting(db, user, after, now, address, zone, joins);
  }
  const said = await joined(db, user, results.map((i) => i.id), zone);
  return results.map(({ raw, ...item }) => ({ ...item, ...details({ raw, ...item }, zone), joined: said.get(item.id) ?? [] }));
}

// The words of a message about another item: typed, or heard in a recording.
const OWN_WORDS = "trim(c.typed || CASE c.kind WHEN 'voice' THEN char(10) || c.quick ELSE '' END, ' ' || char(10))";

// What was said about these items later: the id of the item -> [{id, text, day}].
async function joined(db, user, ids, zone) {
  if (!ids.length) return new Map();
  const { results } = await db.prepare(
    `SELECT c.id, c.about, c.raw, c.kind, c.typed, c.created_at, ${OWN_WORDS} AS text FROM items c
     WHERE c.user_id = ? AND c.about <> 0 AND c.private = 0 AND c.about IN (SELECT value FROM json_each(?)) ORDER BY c.id`,
  ).bind(user, JSON.stringify(ids)).all();
  const all = new Map();
  for (const c of results) {
    all.set(c.about, [...(all.get(c.about) ?? []), { id: c.id, text: c.text, day: details(c, zone).sent }]);
  }
  return all;
}

// Our own copies of files whose messages were forgotten.
export async function deleteGoneFiles(env) {
  if (!env.FILES) return;
  // The storage takes up to 1000 names in one call.
  const { results } = await env.DB.prepare("SELECT key FROM gone_files LIMIT 1000").all();
  if (!results.length) return;
  const keys = results.map((r) => r.key);
  await env.FILES.delete(keys);
  await env.DB.prepare("DELETE FROM gone_files WHERE key IN (SELECT value FROM json_each(?))").bind(JSON.stringify(keys)).run();
}

// updated_at must match, so an edit made while the PC was busy is not lost.
export async function collected(db, user, id, updatedAt) {
  const row = await db.prepare(
    `UPDATE items SET status = 'collected'
     WHERE user_id = ? AND id = ? AND updated_at = ? RETURNING id`,
  ).bind(user, id, updatedAt).first();
  return Boolean(row);
}

// The PC made notes of these, or keeps them as they are. An item edited since then stays waiting. A question
// about them no longer needs an answer.
export async function finished(db, user, ids) {
  const [{ results }] = await db.batch([`UPDATE items SET status = 'done' WHERE user_id = ? AND status = 'collected'
       AND id IN (SELECT value FROM json_each(?)) RETURNING id`,
  `UPDATE items SET question_status = 'closed' WHERE user_id = ? AND question_status = 'open'
       AND id IN (SELECT value FROM json_each(?))`].map((sql) => db.prepare(sql).bind(user, JSON.stringify(ids))));
  return results.length;
}

// A voice note that turned out to be a question. Not if the PC took it in the meantime.
export async function heardQuestion(db, user, id, words, now) {
  const row = await db.prepare(
    `UPDATE items SET kind = 'question', typed = ?, updated_at = ?
     WHERE user_id = ? AND id = ? AND kind = 'voice' AND status = 'waiting' RETURNING id`,
  ).bind(words, now, user, id).first();
  return Boolean(row);
}

// You said "private" at the start of a recording. As after an edit, the PC gets it again.
export async function makePrivate(db, user, id, now) {
  const item = await db.prepare("SELECT album FROM items WHERE user_id = ? AND id = ? AND private = 0").bind(user, id).first();
  if (!item) return;
  await db.batch([db.prepare(
    "UPDATE items SET private = 1, quick = '', status = 'waiting', updated_at = ? WHERE user_id = ? AND id = ?").bind(now, user, id),
  ...hideRest(db, user, item.album, now)]);
}

// Is this message, one of yours or the bot's, about something private? Then so is what you reply to it.
export const isPrivateAt = async (db, user, message) => Boolean(message && await db.prepare(
  `SELECT 1 FROM items i WHERE i.user_id = ?1 AND ${ALBUM_PRIVATE} AND i.id IN (
     SELECT id FROM items WHERE user_id = ?1 AND message_id = ?2
     UNION ALL SELECT id FROM items WHERE user_id = ?1 AND receipt_message = ?2 AND receipt_message <> 0
     UNION ALL SELECT id FROM items WHERE user_id = ?1 AND question_status <> '' AND ?2 IN (SELECT value FROM json_each(asked_in)))`)
  .bind(user, message).first());

export const setReceipt = (db, user, id, message) => db.prepare(
  "UPDATE items SET receipt_message = ? WHERE user_id = ? AND id = ?").bind(message, user, id).run();

export const isPrivate = async (db, user, id) => Boolean((await db.prepare(
  `SELECT ${ALBUM_PRIVATE} AS private FROM items i WHERE i.user_id = ? AND i.id = ?`).bind(user, id).first())?.private);

// What the free AI saw or heard in this file. Not if the item has another one now, or was made private in the meantime.
export const setQuick = async (db, user, id, file, words) => Boolean(await db.prepare(
  `UPDATE items AS i SET quick = ? WHERE user_id = ? AND id = ? AND file_id = ? AND NOT ${ALBUM_PRIVATE} RETURNING id`)
  .bind(words.slice(0, 8000).toWellFormed(), user, id, file).first());

// A recording that was a rule or an answer is not saved as an item, once that is stored.
export const dropItem = (db, user, id) => db.batch([
  "INSERT OR IGNORE INTO gone_files SELECT file_key FROM items WHERE user_id = ? AND id = ? AND file_key <> ''",
  "DELETE FROM items WHERE user_id = ? AND id = ?"].map((sql) => db.prepare(sql).bind(user, id)));

/* Files are deleted some days after they were sent, once their note holds the text. */

export const FILE_DAYS = 10;
const BARE = "json_remove(raw, '$.photo', '$.voice', '$.audio', '$.document', '$.reply_to_message')";
const SENT_BEFORE = `COALESCE(json_extract(raw, '$.date'), unixepoch(created_at)) <= ?3`;
const cutoff = (now) => Math.floor(Date.parse(now) / 1000) - FILE_DAYS * 24 * 3600;

// Which of these files the PC may delete: old enough, in a note, and neither private, kept nor asked about.
// They go here first, in the same step. Those that are gone already are named again.
export async function expire(db, user, ids, day, now) {
  const given = JSON.stringify(ids);
  const old = `user_id = ?1 AND id IN (SELECT i.id FROM items i WHERE i.user_id = ?1 AND i.id IN (SELECT value FROM json_each(?2))
    AND i.kind IN ('photo', 'voice') AND i.status = 'done' AND i.question_status <> 'open' AND i.file_gone = ''
    AND NOT ${ALBUM_PRIVATE} AND NOT ${ALBUM_KEPT}) AND ${SENT_BEFORE}`;
  const [{ results: before }, , { results: gone }] = await db.batch([
    db.prepare(`SELECT id FROM items i WHERE user_id = ? AND id IN (SELECT value FROM json_each(?)) AND file_gone <> ''
       AND NOT ${ALBUM_PRIVATE}`).bind(user, given),
    db.prepare(`INSERT OR IGNORE INTO gone_files SELECT file_key FROM items WHERE file_key <> '' AND ${old}`).bind(user, given, cutoff(now)),
    db.prepare(`UPDATE items SET file_id = '', file_key = '', file_gone = ?4, raw = ${BARE} WHERE ${old} RETURNING id`)
      .bind(user, given, cutoff(now), day),
  ]);
  return [...before, ...gone].map((i) => i.id).sort((a, b) => a - b);
}

// Everyone's spoken questions, and what they said about another item: the words are kept, the recordings are not. The PC
// never gets these recordings, so it does not ask for it.
export const dropSpoken = (db, now) => {
  // Two parts, so that each finds its rows by its index.
  const old = `id IN (SELECT id FROM items WHERE kind = 'question' AND file_id <> '' UNION ALL SELECT id FROM items
    WHERE about <> 0 AND kind = 'voice' AND file_id <> '' AND quick <> '' AND status = 'done' AND keep = 0) AND ${SENT_BEFORE.replace("?3", "?1")}`;
  return db.batch([`INSERT OR IGNORE INTO gone_files SELECT file_key FROM items WHERE file_key <> '' AND ${old}`,
    `UPDATE items SET file_id = '', file_key = '', raw = ${BARE} WHERE ${old}`].map((sql) => db.prepare(sql).bind(cutoff(now))));
};

// "Keep this photo". The files of these items are not deleted. What the PC has not taken yet tells it so by itself.
export const keepFiles = async (db, user, ids, now) => (await db.prepare(
  `UPDATE items SET keep = 1, updated_at = CASE status WHEN 'waiting' THEN ?3 ELSE updated_at END
   WHERE user_id = ?1 AND kind IN ('photo', 'voice', 'video', 'file') AND id IN (SELECT value FROM json_each(?2))
   RETURNING id, kind, status, file_gone`).bind(user, JSON.stringify(ids), now).all()).results;

// The photos, recordings and files that came one shortly after the other, up to this item: "keep both photos".
export async function lastFiles(db, user, id, until, seconds) {
  const { results } = await db.prepare(`SELECT id, kind, json_extract(raw, '$.date') AS date, ${ALBUM_PRIVATE} AS private FROM items i
    WHERE user_id = ? AND id < ? ORDER BY id DESC LIMIT 50`).bind(user, id).all();
  const late = results.findIndex((i, n) => !((n ? results[n - 1].date : until) - i.date <= seconds));
  return results.slice(0, late < 0 ? undefined : late).filter((i) => !i.private && ["photo", "voice", "video", "file"].includes(i.kind))
    .map((i) => i.id);
}

export const haveFile = async (db, user, ids) => Boolean(await db.prepare(
  `SELECT 1 FROM items WHERE user_id = ? AND kind IN ('photo', 'voice', 'video', 'file') AND id IN (SELECT value FROM json_each(?))`)
  .bind(user, JSON.stringify(ids)).first());

// The photos and recordings among these that will be deleted, and when they were sent.
export const filesToGo = async (db, user, ids) => (await db.prepare(
  `SELECT id, kind, COALESCE(json_extract(raw, '$.date'), unixepoch(created_at)) AS sent FROM items i
   WHERE user_id = ? AND kind IN ('photo', 'voice') AND file_gone = '' AND NOT ${ALBUM_KEPT}
     AND id IN (SELECT value FROM json_each(?)) ORDER BY sent`).bind(user, JSON.stringify(ids)).all()).results;

// A request that was meant as a note after all. A spoken one is a recording again.
export async function makeNote(db, user, id, now) {
  const row = await db.prepare(
    `UPDATE items SET kind = CASE WHEN file_id = '' THEN 'text' ELSE 'voice' END,
       typed = CASE WHEN file_id = '' THEN typed ELSE '' END, as_note = 1, status = 'waiting', updated_at = ?
     WHERE user_id = ? AND id = ? AND kind = 'question' RETURNING id`,
  ).bind(now, user, id).first();
  return Boolean(row);
}

// Saved but not in a note yet. Private items never show up in answers.
// Only with "about <> 0" does the database use its index. Without it, it reads every item once for each of these.
export async function unread(db, user, limit) {
  const { results } = await db.prepare(
    `SELECT id, substr(typed, 1, 500) AS typed, url, file_name, created_at, substr(quick, 1, 1000) AS quick,
       COALESCE((SELECT group_concat(substr(${OWN_WORDS}, 1, 300), ' ') FROM items c
         WHERE c.about = i.id AND c.about <> 0 AND c.user_id = i.user_id AND c.private = 0), '') AS joined
     FROM items i WHERE user_id = ? AND status IN ('waiting', 'collected') AND kind <> 'question'
       AND NOT ${ALBUM_PRIVATE} ORDER BY id DESC LIMIT ?`,
  ).bind(user, limit).all();
  return results;
}

export async function rawOf(db, user, ids) {
  const { results } = await db.prepare(
    "SELECT id, raw FROM items WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))",
  ).bind(user, JSON.stringify(ids)).all();
  return new Map(results.map((r) => [r.id, r.raw]));
}

export const fileOf = (db, user, id) => db.prepare(
  "SELECT id, file_id, file_key, mime, size FROM items WHERE user_id = ? AND id = ?",
).bind(user, id).first();

// The message may have been deleted while its file was being copied. Then the copy goes too.
export const setFileKey = (db, id, fileId, key) => db.batch([
  db.prepare("UPDATE items SET file_key = ? WHERE id = ? AND file_id = ?").bind(key, id, fileId),
  db.prepare("INSERT OR IGNORE INTO gone_files SELECT ?1 WHERE NOT EXISTS (SELECT 1 FROM items WHERE id = ?2)").bind(key, id),
]);

export async function uncopied(db, limit, max) {
  const { results } = await db.prepare(
    `SELECT id, file_id, mime FROM items
     WHERE file_id <> '' AND file_key = '' AND size <= ? ORDER BY id LIMIT ?`,
  ).bind(max, limit).all();
  return results;
}
