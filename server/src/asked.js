// Remembers the last questions and answers.

const RECENT = 10 * 60_000, KEEP = 200;

// An answer can repeat words of a note. Once that note is deleted or private, the answer goes too.
const STALE = `EXISTS (SELECT 1 FROM json_each(asked.found) f
  WHERE NOT EXISTS (SELECT 1 FROM notes n WHERE n.user_id = asked.user_id AND n.path = f.value))`;
const CLEAN = `DELETE FROM asked WHERE user_id = ?1 AND ${STALE}`;
export const clean = (db) => db.prepare(`DELETE FROM asked WHERE ${STALE}`).run(); // everyone's

// The saved question of this message if it has no answer yet: {id, typed}, or null. Also one that was spoken.
export const unanswered = (db, user, message) => db.prepare(
  `SELECT id, typed FROM items i WHERE user_id = ?1 AND message_id = ?2 AND kind = 'question'
     AND NOT EXISTS (SELECT 1 FROM asked a WHERE a.user_id = ?1 AND a.item_id = i.id)`).bind(user, message).first();

export async function remember(db, user, item, question, { text, notes, found, filter }, now) {
  const [{ results }] = await db.batch([
    db.prepare(`INSERT INTO asked (user_id, item_id, question, answer, notes, found, filter, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`).bind(user, item, question, text, JSON.stringify(notes),
      JSON.stringify(found), filter ? JSON.stringify(filter) : "", now),
    // The ones you marked as wrong stay until someone has looked at them.
    db.prepare(`DELETE FROM asked WHERE user_id = ?1 AND wrong = 0 AND id NOT IN
       (SELECT id FROM asked WHERE user_id = ?1 ORDER BY id DESC LIMIT ${KEEP})`).bind(user),
  ]);
  return results[0].id;
}

export const sentAs = (db, id, message) => db.prepare("UPDATE asked SET message_id = ? WHERE id = ?")
  .bind(message, id).run();

export const forgetQuestion = (db, user, item) => db.prepare("DELETE FROM asked WHERE user_id = ? AND item_id = ?")
  .bind(user, item).run();

const open = (row) => row && { ...row, notes: JSON.parse(row.notes), filter: row.filter ? JSON.parse(row.filter) : null };

export const askedBefore = async (db, user, id) => open(await db.prepare(
  "SELECT * FROM asked WHERE user_id = ? AND id = ?").bind(user, id).first());

const BACK = [
  /^(and|or|what about|how about|only|also|then|aur|sirf|और|सिर्फ) /,
  /^(how many|kitn[ei]|कितन[ेी])( (are|hai|hain|है|हैं)( there)?)?$/,
  /(^| )(which|the first|the second|the third|the last|the other|that|this) ones?( |$)(?!of )/,
  /(^| )(in|un|is|us)(me|mein|ka|ki|ke|ko|se)( |$)/,
  /(^| )([इउ]न|[इउ]स)(में|का|की|के|को|से)( |$)/,
];
// "Is it open?" points back. In a longer question such a word mostly points to something in the question itself.
const POINTS = /(^| )(it|its|them|they|their|those|these|wahan|waha|वहाँ|वहां)( |$)/;

export function refersBack(plain) {
  return BACK.some((b) => b.test(plain)) || (plain.split(" ").length <= 6 && POINTS.test(plain));
}

// What a new question goes on from: the answer you replied to, or the last one if the words point back to it.
export async function before(db, user, plain, repliedTo, now) {
  const [, replied, last] = await db.batch([
    db.prepare(CLEAN).bind(user),
    db.prepare("SELECT * FROM asked WHERE user_id = ? AND message_id = ? AND message_id <> 0").bind(user, repliedTo ?? 0),
    db.prepare("SELECT * FROM asked WHERE user_id = ? AND created_at > ? ORDER BY id DESC LIMIT 1")
      .bind(user, new Date(Date.parse(now) - RECENT).toISOString()),
  ]);
  return open(replied.results[0] ?? (refersBack(plain) ? last.results[0] : null)) ?? null;
}

export async function markWrong(db, user, id) {
  return Boolean(await db.prepare("UPDATE asked SET wrong = 1 WHERE user_id = ? AND id = ? AND wrong = 0 RETURNING id")
    .bind(user, id).first());
}

export async function wrongOnes(db, user) {
  const [, { results }] = await db.batch([db.prepare(CLEAN).bind(user), db.prepare(
    `SELECT id, question, answer, notes, found, created_at FROM asked
     WHERE user_id = ? AND wrong = 1 ORDER BY id DESC LIMIT ${KEEP}`).bind(user)]);
  return results.map((r) => ({ ...r, notes: JSON.parse(r.notes), found: JSON.parse(r.found) }));
}
