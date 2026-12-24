// Keeps the knowledge graph. Lists travel as one JSON value each, because the free plan allows
// only 50 database calls per request.

export const key = (text) => String(text ?? "").normalize("NFKC").toLowerCase()
  .replace(/[^\p{L}\p{N}\p{M}+#.]+/gu, " ").trim();

const text = (value) => String(value ?? "").trim();
const list = (value) => (Array.isArray(value) ? value : []);

async function idsFor(db, user, keys) {
  const { results } = await db.prepare(
    `SELECT n.key, n.topic_id FROM names n JOIN topics t ON t.id = n.topic_id
     WHERE n.user_id = ? AND n.key IN (SELECT value FROM json_each(?))
     ORDER BY t.key = n.key DESC, n.topic_id`,
  ).bind(user, JSON.stringify([...new Set(keys)])).all();
  const ids = new Map();
  for (const row of results) if (!ids.has(row.key)) ids.set(row.key, row.topic_id);
  return ids;
}

// A random mark, because two changes can share a millisecond.
const changed = (db, user) => db.prepare(
  `INSERT INTO stamps (user_id, graph_at) VALUES (?, ?)
   ON CONFLICT (user_id) DO UPDATE SET graph_at = excluded.graph_at`).bind(user, crypto.randomUUID());

export const mark = async (db, user) => (await db.prepare(
  "SELECT graph_at FROM stamps WHERE user_id = ?").bind(user).first())?.graph_at ?? "";

// On your own server: which version of the graph it holds (written by vps/standby.js).
const stateOf = async (db, key) => (await db.prepare(
  "SELECT value FROM state WHERE key = ?").bind(key).first().catch(() => null))?.value;
export const copied = (db) => stateOf(db, "copied");
// Whose messages it leaves to Cloudflare.
export const guests = async (db) => JSON.parse(await stateOf(db, "guests") || "[]");

// Writes as well as reads, because saving is what matters.
export const health = (db, user, now, address) => db.prepare(
  `INSERT INTO stamps (user_id, checked_at, address) VALUES (?, ?, ?)
   ON CONFLICT (user_id) DO UPDATE SET checked_at = excluded.checked_at, address = excluded.address
   RETURNING graph_at, (SELECT json_group_array(user_id) FROM people WHERE status = 'active') AS guests`)
  .bind(user, now, address).first();

// Endings that nobody asked for in words. They do not keep a fact from coming back.
const CORRECTED = "note corrected", ARCHIVED = "note archived";
const OWN_END = `reason NOT IN ('${CORRECTED}', '${ARCHIVED}')`;

// A note loses facts, but another note that states them too keeps them true. `sure`: 1 when you corrected
// a fact, because then a guess about what the other note states is not enough.
// The plus here and below: find the facts by their note, instead of reading all facts of this person.
const handOver = (losing, sure = 0) => `UPDATE edges SET note_id = COALESCE((
    SELECT c.note_id FROM claims c JOIN notes o ON o.id = c.note_id AND o.status = 'current'
    WHERE c.from_id = edges.from_id AND c.rel = edges.rel AND c.to_id = edges.to_id AND c.note_id <> edges.note_id
      AND c.sure >= ${sure}
      AND NOT EXISTS (SELECT 1 FROM edges x WHERE x.from_id = c.from_id AND x.rel = c.rel AND x.to_id = c.to_id
        AND x.until > c.since AND x.${OWN_END})
    ORDER BY c.note_id LIMIT 1), note_id)
  WHERE +user_id = ?1 AND until = '' AND ${losing}`;

const UNUSED = `SELECT id FROM topics WHERE user_id = ?1 AND id NOT IN (SELECT topic_id FROM mentions
  UNION SELECT from_id FROM edges UNION SELECT to_id FROM edges)`;
const dropUnused = (db, user) => [
  db.prepare(`DELETE FROM names WHERE topic_id IN (${UNUSED})`).bind(user),
  db.prepare(`DELETE FROM topics WHERE id IN (${UNUSED})`).bind(user),
];

// Notes that became private or are to be forgotten: they go, with their facts, what you typed about
// them and every topic that nothing else uses. The last statement returns the notes.
function forgetting(db, user, given) {
  const paths = JSON.stringify(given);
  const mine = "SELECT id FROM notes WHERE user_id = ?1 AND path IN (SELECT value FROM json_each(?2))";
  const run = (sql) => db.prepare(sql).bind(user, paths);
  return [
    run(`DELETE FROM claims WHERE note_id IN (${mine})`),
    run(handOver(`note_id IN (${mine})`)),
    ...["mentions", "issues", "edges"].map((table) => run(`DELETE FROM ${table} WHERE note_id IN (${mine})`)),
    run(`DELETE FROM notes_fts WHERE rowid IN (${mine})`),
    ...dropUnused(db, user),
    // An answer can repeat words of the note.
    run(`DELETE FROM asked WHERE user_id = ?1 AND EXISTS (SELECT 1 FROM json_each(asked.found)
      WHERE value IN (SELECT value FROM json_each(?2)))`),
    run(`DELETE FROM commands WHERE user_id = ?1 AND kind <> 'forget' AND path IN (SELECT value FROM json_each(?2))`),
    // The buttons of an old card must not bring the note back.
    run(`UPDATE cards SET path = '', items = '[]' WHERE user_id = ?1 AND path IN (SELECT value FROM json_each(?2))`),
    changed(db, user),
    run(`DELETE FROM notes WHERE id IN (${mine}) RETURNING id`),
  ];
}

const forget = async (db, user, paths) => (await db.batch(forgetting(db, user, paths))).at(-1).results.length;

// A message that was made private after it had become a note. The PC takes its note back as well.
// `paths`: look only at these notes.
export async function dropPrivate(db, user, paths) {
  // A card can come before its note does.
  if (!paths) {
    await db.prepare(`UPDATE cards SET path = '', items = '[]' WHERE user_id = ?1 AND EXISTS (
       SELECT 1 FROM json_each(cards.items) j JOIN items i ON i.id = j.value AND i.user_id = ?1
       WHERE i.private OR EXISTS (SELECT 1 FROM items p WHERE p.user_id = ?1
         AND p.album = i.album AND p.album <> '' AND p.private = 1))`).bind(user).run();
  }
  const { results } = await db.prepare(
    `SELECT DISTINCT n.path FROM notes n, json_each(n.items) j
     JOIN items i ON i.id = j.value AND i.user_id = n.user_id
     WHERE n.user_id = ?1 ${paths ? "AND n.path IN (SELECT value FROM json_each(?2))" : ""} AND (i.private OR EXISTS (SELECT 1 FROM items p WHERE p.user_id = i.user_id
       AND p.album = i.album AND p.album <> '' AND p.private = 1))`).bind(user, ...(paths ? [JSON.stringify(paths)] : [])).all();
  return results.length ? forget(db, user, results.map((n) => n.path)) : 0;
}

// `messages`: how many were deleted here. Of an older note only the PC knows where it came from.
export const forgotten = (messages, home) => (messages
  ? `Forgotten. The note, its facts and your message${messages > 1 ? "s" : ""} are deleted here, and your PC deletes its note and file on its next run.`
  : "Forgotten. The note and its facts are deleted here. Your PC deletes its note and file on its next run, and then "
    + "the message it came from is deleted here too.")
  + ` Older backups${home ? "" : " and Cloudflare's 7-day history"} keep a copy for a while. `
  + "What you see in this chat stays until you delete it yourself.";

// The messages that a note was made from, as far as this server knows. Null: there is no such note.
async function behind(db, user, path) {
  const [{ results: [note] }, { results: shown }] = await db.batch([
    db.prepare("SELECT url, items FROM notes WHERE user_id = ? AND path = ?").bind(user, path),
    db.prepare("SELECT items FROM cards WHERE user_id = ? AND path = ?").bind(user, path),
  ]);
  if (!path || (!note && !shown.length)) return null;
  const ids = [note, ...shown].filter(Boolean).flatMap((row) => JSON.parse(row.items));
  return { url: note?.url ?? "", ids: [...new Set(ids)] };
}

export const countMessages = async (db, user, path) => (await behind(db, user, path))?.ids.length ?? 0;

// Older notes do not say which messages they came from. Then the link tells, once it was read. What you said
// about a message goes with it, and so does what you answered to a question about it. The last statement returns
// what was deleted.
export function deleteMessages(db, user, ids, url = "") {
  const named = `user_id = ?1 AND (id IN (SELECT value FROM json_each(?2))
    OR (?3 <> '' AND url = ?3 AND status = 'done' AND private = 0))`;
  const theirs = `user_id = ?1 AND (id IN (SELECT id FROM items WHERE ${named}) OR about IN (SELECT id FROM items WHERE ${named}))`;
  const numbers = `(SELECT CAST(id AS TEXT) FROM items WHERE ${theirs})`;
  return [`DELETE FROM commands WHERE user_id = ?1 AND ((kind IN ('answer', 'skip') AND path IN ${numbers})
      OR (kind = 'keep' AND path = '' AND text IN ${numbers}))`,
    `INSERT OR IGNORE INTO gone_files SELECT file_key FROM items WHERE file_key <> '' AND ${theirs}`,
    `DELETE FROM items WHERE ${theirs} RETURNING id`].map((sql) => db.prepare(sql).bind(user, JSON.stringify(ids), url));
}

// Removes a note and the messages it was made from at once, and leaves the rest to the PC.
// Returns how many messages, or null if there is no such note.
export async function requestForget(db, user, path, sent = new Date().toISOString().slice(0, 10)) {
  const known = await behind(db, user, path);
  if (!known) return null;
  const { ids, url } = known;
  const waiting = path.match(/-server-(\d+)\.md$/); // a note that only holds the message
  if (waiting) ids.push(Number(waiting[1]));
  const deleting = deleteMessages(db, user, ids, ids.length ? "" : url);
  const done = await db.batch([
    ...deleting,
    db.prepare(`INSERT INTO commands (user_id, kind, path, sent, created_at) SELECT ?1, 'forget', ?2, ?3, ?4
       WHERE NOT EXISTS (SELECT 1 FROM commands WHERE user_id = ?1 AND kind = 'forget' AND path = ?2 AND status = 'waiting')`)
      .bind(user, path, sent, new Date().toISOString()),
    ...forgetting(db, user, [path]),
  ]);
  return done[deleting.length - 1].results.length;
}

// Archived notes stop counting, and so do the facts that only they state.
function archiving(db, user, ids, today, missing = 0) {
  const given = JSON.stringify(ids), theirs = "note_id IN (SELECT value FROM json_each(?2))";
  return [
    db.prepare(`UPDATE notes SET status = 'archived', archived_at = ?3, missing = ?4
       WHERE user_id = ?1 AND id IN (SELECT value FROM json_each(?2)) AND status = 'current'`)
      .bind(user, given, new Date().toISOString(), missing),
    db.prepare(handOver(theirs)).bind(user, given),
    db.prepare(`UPDATE edges SET until = ?3, reason = '${ARCHIVED}' WHERE +user_id = ?1 AND until = '' AND ${theirs}`)
      .bind(user, given, today),
    changed(db, user),
  ];
}

function unarchiving(db, user, ids) {
  const given = JSON.stringify(ids), theirs = "note_id IN (SELECT value FROM json_each(?2))";
  return [
    db.prepare(`UPDATE notes SET status = 'current', archived_at = '', missing = 0
       WHERE user_id = ?1 AND id IN (SELECT value FROM json_each(?2))`).bind(user, given),
    // Not what you ended yourself in the meantime.
    db.prepare(`UPDATE OR IGNORE edges SET until = '', reason = ''
       WHERE user_id = ?1 AND reason = '${ARCHIVED}' AND ${theirs}
         AND NOT EXISTS (SELECT 1 FROM edges e WHERE e.from_id = edges.from_id AND e.rel = edges.rel AND e.to_id = edges.to_id
           AND e.until >= edges.since AND e.${OWN_END} AND e.until <> '')`).bind(user, given),
    // What the note stated while it was archived.
    db.prepare(`INSERT INTO edges (user_id, from_id, rel, to_id, note_id, since)
       SELECT ?1, c.from_id, c.rel, c.to_id, c.note_id, c.since FROM claims c WHERE c.${theirs}
         AND NOT EXISTS (SELECT 1 FROM edges e WHERE e.from_id = c.from_id AND e.rel = c.rel AND e.to_id = c.to_id
           AND e.until >= c.since AND e.${OWN_END} AND e.until <> '')
       ON CONFLICT DO NOTHING`).bind(user, given),
    changed(db, user),
  ];
}

const noteId = (db, user, path, status) => db.prepare(
  "SELECT id FROM notes WHERE user_id = ? AND path = ? AND status = ?").bind(user, path, status).first();

export async function archiveNote(db, user, path, today = new Date().toISOString().slice(0, 10)) {
  const note = await noteId(db, user, path, "current");
  if (note) {
    await db.batch(archiving(db, user, [note.id], today));
    return true;
  }
  // A card can come before its note was linked. Then this keeps the note archived when it arrives.
  const { results } = await db.prepare(
    `INSERT INTO notes (user_id, path, title, saved, status, archived_at) SELECT ?1, ?2, ?3, ?4, 'archived', ?5
     WHERE ?2 <> '' AND EXISTS (SELECT 1 FROM cards WHERE user_id = ?1 AND path = ?2)
     ON CONFLICT DO NOTHING RETURNING id`,
  ).bind(user, path, titleOf(path), today, new Date().toISOString()).all();
  if (results.length) await changed(db, user).run();
  return results.length > 0;
}

export async function unarchiveNote(db, user, path) {
  const note = await noteId(db, user, path, "archived");
  if (note) await db.batch(unarchiving(db, user, [note.id]));
  return Boolean(note);
}

export const titleOf = (path) => path.split("/").at(-1).replace(/\.md$/, "");

// Archives the notes whose files are gone from the PC, and brings back those that are there again.
// A vault that is only half there must not empty the graph.
async function comparePaths(db, user, paths, today) {
  const { results } = await db.prepare(
    `SELECT id, type, missing, path IN (SELECT value FROM json_each(?2)) AS here FROM notes
     WHERE user_id = ?1 AND (status = 'current' OR missing = 1)`).bind(user, JSON.stringify(paths)).all();
  const lost = results.filter((n) => !n.missing && !n.here), back = results.filter((n) => n.missing && n.here);
  // An unread message leaves its place as soon as it is read, so it says nothing about the vault.
  const real = (list) => list.filter((n) => n.type !== "unread").length;
  if (real(lost) > 3 && real(lost) > real(results.filter((n) => !n.missing)) * 0.2) return { refused: true };
  const statements = [...(lost.length ? archiving(db, user, lost.map((n) => n.id), today, 1) : []),
    ...(back.length ? unarchiving(db, user, back.map((n) => n.id)) : [])];
  if (statements.length) await db.batch(statements);
  return { archived: lost.length, restored: back.length };
}

export async function saveGraph(db, user, data, now, today = now.slice(0, 10)) {
  const asked = list(data.forget).map(text).filter(Boolean);
  const forgotten = asked.length ? await forget(db, user, asked) : 0;
  // The PC may still send a note that you told it to forget a moment ago.
  const { results: pending } = await db.prepare(
    "SELECT path FROM commands WHERE user_id = ? AND kind = 'forget' AND status <> 'done'").bind(user).all();
  const gone = new Set([...asked, ...pending.map((c) => c.path),
    ...list(data.notes).filter((n) => n.private).map((n) => text(n.path))]);
  const given = list(data.notes).filter((n) => text(n.path) && !gone.has(text(n.path)));
  const linked = list(data.links).filter((l) => !gone.has(text(l.note)));
  const notes = given.map((n) => ({
    path: text(n.path), title: text(n.title) || text(n.path), type: text(n.type) || "note",
    summary: text(n.summary), body: text(n.body), url: text(n.url), city: text(n.city),
    diet: text(n.diet), saved: text(n.saved) || today, issue: text(n.issue),
    items: JSON.stringify(list(n.items).filter(Number.isInteger)), complete: n.links_complete === true, corrected: n.corrected === true,
    topics: list(n.topics).map(key).filter(Boolean),
    issues: [...list(n.issues), ...(text(n.issue) ? [text(n.issue)] : [])],
  }));
  const links = linked.map((l) => ({ from: key(l.from), rel: key(l.rel), to: key(l.to),
    path: text(l.note), since: text(l.since) || today })).filter((l) => l.from && l.rel && l.to);
  const ends = list(data.ends).map((e) => ({ from: key(e.from), rel: key(e.rel), to: key(e.to),
    until: text(e.on) || today, reason: text(e.reason), by: text(e.replaced_by) }));

  // Every topic that is mentioned exists, even when it was not described.
  const topics = new Map();
  const add = (t) => {
    const k = key(t.name);
    if (k && !topics.has(k)) topics.set(k, { key: k, name: text(t.name), kind: text(t.kind) || "topic",
      about: text(t.about), names: [text(t.name), ...list(t.names).map(text)].filter(Boolean) });
  };
  list(data.topics).forEach(add);
  for (const l of linked) { add({ name: l.from }); add({ name: l.to }); }
  for (const n of given) for (const name of list(n.topics)) add({ name });

  const seen = async () => (Array.isArray(data.paths) ? comparePaths(db, user, data.paths.map(text), today) : {});
  if (!topics.size && !notes.length && !ends.length) {
    return { notes: 0, topics: 0, links: 0, ended: 0, forgotten, ...await seen() };
  }

  const known = await idsFor(db, user, [...topics.keys()]);
  const fresh = [...topics.values()].filter((t) => !known.has(t.key));
  await db.batch([
    db.prepare(
      `INSERT INTO topics (user_id, key, name, kind, about)
       SELECT ?1, value->>'key', value->>'name', value->>'kind', value->>'about' FROM json_each(?2)
       WHERE true ON CONFLICT DO NOTHING`).bind(user, JSON.stringify(fresh)),
    db.prepare(
      `INSERT INTO names (user_id, key, name, topic_id)
       SELECT t.user_id, t.key, t.name, t.id FROM topics t
       WHERE t.user_id = ?1 AND t.key IN (SELECT value->>'key' FROM json_each(?2))
       ON CONFLICT DO NOTHING`).bind(user, JSON.stringify(fresh)),
  ]);
  const ids = await idsFor(db, user,
    [...topics.keys(), ...ends.flatMap((e) => [e.from, e.to])]);
  const described = [...topics.values()].filter((t) => t.about)
    .map((t) => ({ id: ids.get(t.key), about: t.about }));
  const names = [...topics.values()].flatMap((t) => t.names.map(
    (name) => ({ id: ids.get(t.key), key: key(name), name }))).filter((n) => n.key);
  const mentions = notes.flatMap((n) => [...new Set(n.topics)].map((t) => ({ path: n.path, id: ids.get(t) })));
  const edges = links.map((l) => ({ ...l, from: ids.get(l.from), to: ids.get(l.to) }))
    .filter((l) => l.from !== l.to);
  const over = ends.map((e) => ({ ...e, from: ids.get(e.from), to: ids.get(e.to) }))
    .filter((e) => e.from && e.to);
  const issues = notes.flatMap((n) => n.issues.map((i) => ({ path: n.path,
    text: text(i?.text ?? i), ask: i?.ask ? 1 : 0 }))).filter((i) => i.text);

  const paths = JSON.stringify(notes.map((n) => n.path));
  const whole = notes.filter((n) => n.complete), pathsOf = (some) => JSON.stringify(some.map((n) => n.path));
  const complete = pathsOf(whole);
  const mine = `SELECT id FROM notes WHERE user_id = ?1 AND path IN (SELECT value FROM json_each(?2))`;
  // Facts of a note that the note, now sent with all its facts, no longer states.
  const uncovered = `note_id IN (${mine}) AND NOT EXISTS (SELECT 1 FROM claims c WHERE c.note_id = edges.note_id
    AND c.from_id = edges.from_id AND c.rel = edges.rel AND c.to_id = edges.to_id)`;
  // You saved something again that you had archived, so you want it back.
  const { results: again } = await db.prepare(
    `SELECT n.id FROM json_each(?2) v JOIN notes n ON n.user_id = ?1 AND n.path = v.value->>'path'
     WHERE n.status = 'archived' AND n.archived_at <> '' AND EXISTS (
       SELECT 1 FROM json_each(v.value->>'items') j JOIN items i ON i.id = j.value AND i.user_id = ?1
       WHERE i.created_at > n.archived_at AND j.value NOT IN (SELECT value FROM json_each(n.items)))`,
  ).bind(user, JSON.stringify(notes.map(({ path, items }) => ({ path, items })))).all();
  await db.batch([
    ...(again.length ? unarchiving(db, user, again.map((n) => n.id)) : []),
    db.prepare(
      `INSERT INTO notes (user_id, path, title, type, summary, body, url, city, diet, saved, issue, items)
       SELECT ?1, value->>'path', value->>'title', value->>'type', value->>'summary', value->>'body',
         value->>'url', value->>'city', value->>'diet', value->>'saved', value->>'issue', value->>'items' FROM json_each(?2) WHERE true
       ON CONFLICT (user_id, path) DO UPDATE SET title = excluded.title, type = excluded.type,
         summary = excluded.summary, body = excluded.body, url = excluded.url, city = excluded.city,
         diet = excluded.diet, issue = excluded.issue,
         items = CASE excluded.items WHEN '[]' THEN items ELSE excluded.items END`)
      .bind(user, JSON.stringify(notes.map(({ topics: _, issues: __, ...n }) => n))),
    db.prepare(`DELETE FROM notes_fts WHERE rowid IN (${mine})`).bind(user, paths),
    db.prepare(`INSERT INTO notes_fts (rowid, title, summary, body)
       SELECT id, title, summary, body FROM notes WHERE id IN (${mine})`).bind(user, paths),
    db.prepare("UPDATE topics SET about = v.value->>'about' FROM json_each(?) v WHERE topics.id = v.value->>'id'")
      .bind(JSON.stringify(described)),
    db.prepare(`INSERT INTO names (user_id, key, name, topic_id)
       SELECT ?1, value->>'key', value->>'name', value->>'id' FROM json_each(?2) WHERE true
       ON CONFLICT DO NOTHING`).bind(user, JSON.stringify(names)),
    db.prepare(`DELETE FROM mentions WHERE note_id IN (${mine})`).bind(user, paths),
    db.prepare(`INSERT INTO mentions (note_id, topic_id)
       SELECT n.id, v.value->>'id' FROM json_each(?2) v
       CROSS JOIN notes n ON n.user_id = ?1 AND n.path = v.value->>'path'
       WHERE true ON CONFLICT DO NOTHING`).bind(user, JSON.stringify(mentions)),
    db.prepare(`DELETE FROM claims WHERE note_id IN (${mine})`).bind(user, complete),
    db.prepare(`INSERT INTO claims (note_id, from_id, rel, to_id, since)
       SELECT n.id, v.value->>'from', v.value->>'rel', v.value->>'to', v.value->>'since' FROM json_each(?2) v
       CROSS JOIN notes n ON n.user_id = ?1 AND n.path = v.value->>'path'
       WHERE true ON CONFLICT DO UPDATE SET since = max(since, excluded.since), sure = 1`).bind(user, JSON.stringify(edges)),
    // A fact that a correction took out and another put back was there all the time.
    db.prepare(`DELETE FROM edges WHERE user_id = ?1 AND reason = '${CORRECTED}' AND EXISTS (
         SELECT 1 FROM json_each(?2) v CROSS JOIN notes n ON n.user_id = ?1 AND n.path = v.value->>'path'
         WHERE n.id = edges.note_id AND edges.from_id = v.value->>'from' AND edges.rel = v.value->>'rel'
           AND edges.to_id = v.value->>'to')`).bind(user, JSON.stringify(edges)),
    // A fact that you ended does not come back because an older note was read again,
    // unless a note adds it again later. And an old end leaves what was added after it.
    db.prepare(`INSERT INTO edges (user_id, from_id, rel, to_id, note_id, since)
       SELECT ?1, v.value->>'from', v.value->>'rel', v.value->>'to', n.id, v.value->>'since'
       FROM json_each(?2) v LEFT JOIN notes n ON n.user_id = ?1 AND n.path = v.value->>'path'
       WHERE COALESCE(n.status, 'current') = 'current'
         AND NOT EXISTS (SELECT 1 FROM edges e WHERE e.user_id = ?1 AND e.from_id = v.value->>'from'
         AND e.rel = v.value->>'rel' AND e.to_id = v.value->>'to' AND e.until <> '' AND e.${OWN_END}
         AND (e.until > v.value->>'since' OR (e.note_id = n.id AND e.until = v.value->>'since')))
       ON CONFLICT DO NOTHING`).bind(user, JSON.stringify(edges)),
    // What you ended yourself counts more than an ending that came by itself.
    ...(over.length ? [db.prepare(`UPDATE edges SET until = v.value->>'until', reason = v.value->>'reason',
         replaced_by = v.value->>'by' FROM json_each(?2) v
       WHERE edges.user_id = ?1 AND edges.from_id = v.value->>'from'
         AND edges.id = (SELECT x.id FROM edges x WHERE x.user_id = ?1 AND x.from_id = edges.from_id AND x.rel = edges.rel
           AND x.to_id = edges.to_id AND (x.until = '' OR NOT x.${OWN_END}) ORDER BY x.until = '' DESC, x.id DESC LIMIT 1)
         AND edges.to_id = v.value->>'to' AND (v.value->>'rel' = '' OR edges.rel = v.value->>'rel')
         AND edges.since <= v.value->>'until'`)
      .bind(user, JSON.stringify(over))] : []),
    // After an ordinary reading, what another note probably states is enough to keep a fact.
    db.prepare(handOver(uncovered, 1)).bind(user, pathsOf(whole.filter((n) => n.corrected))),
    db.prepare(handOver(uncovered)).bind(user, pathsOf(whole.filter((n) => !n.corrected))),
    db.prepare(`UPDATE edges SET until = ?3, reason = '${CORRECTED}' WHERE +user_id = ?1 AND until = '' AND ${uncovered}`)
      .bind(user, complete, today),
    // A warning that is gone after a new reading is solved. What you have to decide stays open.
    db.prepare(`UPDATE issues SET status = 'closed' WHERE ask = 0 AND status = 'open' AND note_id IN (${mine})`)
      .bind(user, paths),
    db.prepare(`INSERT INTO issues (user_id, note_id, text, ask, created_at)
       SELECT ?1, n.id, v.value->>'text', v.value->>'ask', ?3 FROM json_each(?2) v
       CROSS JOIN notes n ON n.user_id = ?1 AND n.path = v.value->>'path'
       WHERE true ON CONFLICT (note_id, text) DO UPDATE SET status = 'open' WHERE status = 'closed'`)
      .bind(user, JSON.stringify(issues), now),
    ...(given.length < list(data.notes).length ? dropUnused(db, user) : []),
    changed(db, user),
  ]);
  if (notes.length) await dropPrivate(db, user, notes.map((n) => n.path));
  return { notes: notes.length, topics: fresh.length, links: edges.length, ended: over.length, forgotten, ...await seen() };
}

const LISTS = "SELECT id FROM topics WHERE kind = 'list' UNION SELECT to_id FROM edges WHERE rel = 'in list'";
export const IS_LIST = `t.id IN (${LISTS})`;

// What Claude needs in order to reuse topics instead of inventing new ones. With `words`, only the topics
// that have a name made of these words, every list, and the facts about both. Of `own`, the words you
// typed yourself, one is enough: "drop Neil" means Neil Patel.
export async function readGraph(db, user, words, own = []) {
  let chosen = "";
  const values = [user];
  if (words) {
    const split = (name) => name.split(" ").map((w) => w.replace(/^\.+|\.+$/g, "")).filter(Boolean);
    const all = (list) => new Set(list.flatMap((w) => split(key(w))));
    const said = all(words), yours = all(own);
    const [names, lists] = await db.batch([
      db.prepare("SELECT key, topic_id FROM names WHERE user_id = ?").bind(user),
      db.prepare(`SELECT t.id FROM topics t WHERE t.user_id = ? AND ${IS_LIST}`).bind(user),
    ]);
    const named = names.results.filter((n) => {
      const parts = split(n.key);
      return parts.every((w) => said.has(w)) || parts.some((w) => yours.has(w));
    }).map((n) => n.topic_id);
    values.push(JSON.stringify([...new Set([...named, ...lists.results.map((t) => t.id)])]));
    chosen = "ID IN (SELECT value FROM json_each(?2))";
  }
  const only = (...ids) => (chosen ? `AND (${ids.map((id) => chosen.replace("ID", id)).join(" OR ")})` : "");
  const [topics, edges, archived] = await db.batch([
    db.prepare(`SELECT o.name, o.kind, o.about, json_group_array(n.name) AS names FROM topics o
      JOIN names n ON n.topic_id = o.id WHERE o.user_id = ?1 ${only("o.id")}
      GROUP BY o.id ORDER BY o.id`).bind(...values),
    db.prepare(`SELECT a.name AS "from", e.rel, b.name AS "to", e.since FROM edges e
      JOIN topics a ON a.id = e.from_id JOIN topics b ON b.id = e.to_id
      WHERE e.user_id = ?1 AND e.until = '' ${only("e.from_id", "e.to_id")}`).bind(...values),
    db.prepare("SELECT path FROM notes WHERE user_id = ? AND status = 'archived' AND missing = 0").bind(user),
  ]);
  return { topics: topics.results.map((t) => ({ ...t, names: JSON.parse(t.names) })),
    links: edges.results, archived: archived.results.map((n) => n.path) };
}

export const findList = (db, user, name) => db.prepare(
  `SELECT t.id, t.key, t.name FROM names n JOIN topics t ON t.id = n.topic_id
   WHERE n.user_id = ? AND n.key = ? AND ${IS_LIST} ORDER BY t.key = n.key DESC, t.id LIMIT 1`,
).bind(user, key(name)).first();

const FIELDS = "n.title, n.type, n.summary, n.url, n.path, n.city, n.diet, n.saved, n.issue";

// Everything that is or was in a list, newest first, each with the notes about itself.
async function members(db, user, listId) {
  const inside = "SELECT from_id FROM edges WHERE user_id = ?1 AND to_id = ?2 AND rel = 'in list'";
  const [facts, names, notes] = (await db.batch([
    `SELECT e.from_id AS id, t.name, t.about, e.since, e.until, e.reason, e.replaced_by, s.path FROM edges e
     JOIN topics t ON t.id = e.from_id LEFT JOIN notes s ON s.id = e.note_id
     WHERE e.user_id = ?1 AND e.to_id = ?2 AND e.rel = 'in list'
       AND (e.until <> '' OR s.id IS NULL OR s.status = 'current') ORDER BY e.since DESC, e.id`,
    `SELECT topic_id AS id, key FROM names WHERE topic_id IN (${inside})`,
    `SELECT m.topic_id AS id, ${FIELDS} FROM mentions m JOIN notes n ON n.id = m.note_id
     WHERE m.topic_id IN (${inside}) AND n.user_id = ?1 AND n.status = 'current' AND n.type <> 'unread'`,
  ].map((sql) => db.prepare(sql).bind(user, listId)))).map((r) => r.results);
  const known = new Set(names.map((n) => `${n.id} ${n.key}`));
  const own = Map.groupBy(notes.filter((n) => known.has(`${n.id} ${key(n.title)}`)), (n) => n.id);
  const spelled = Map.groupBy(names, (n) => n.id);
  return facts.map((f) => ({ ...f, own: (own.get(f.id) ?? []).map(({ id: _, ...note }) => note), names: (spelled.get(f.id) ?? []).map((n) => n.key) }));
}

const phrasesOf = (words) => (Array.isArray(words) ? words : [words, ...text(words).split(/\s+/)])
  .map((w) => key(w).replace(/([^s])s$/, "$1")).filter(Boolean);

// Every note, or every member of a list, that fits. Counted and complete, without a model.
// `words`: each must appear at the start of a word, in the note or in a name of one of its topics.
// `unsure`: instead those that would fit if their city or food were known.
export async function listMatches(db, user, { list: name, words, offset = 0, limit = 20, unsure = false, ...given } = {}) {
  const [type, city, diet, from, to] = ["type", "city", "diet", "from", "to"].map((field) => text(given[field]));
  const phrases = [...new Set(phrasesOf(words))];
  if (name) {
    const topic = await findList(db, user, name);
    if (!topic) return { total: 0, rows: [] };
    const right = (n) => (!type || n?.type === type) && (!city || n?.city.toLowerCase() === city.toLowerCase())
      && (!diet || [diet, "both"].includes(n?.diet));
    // What is not known is taken to be right.
    const maybe = (n) => right({ type: n?.type ?? type, city: n?.city || city,
      diet: ["", "unknown"].includes(n?.diet ?? "") ? diet : n.diet });
    const all = (await members(db, user, topic.id)).map((m) => {
      const about = m.own.length ? m.own : [undefined];
      const sure = about.some(right);
      return { ...m, own: about.find(sure ? right : maybe), fits: unsure ? !sure && about.some(maybe) : sure };
    });
    const fits = all.filter((m) => {
      const said = ` ${[...m.names, key(`${m.about} ${m.own?.summary ?? ""} ${m.own?.url ?? ""}`)].join(" ")} `;
      return !m.until && m.fits
        && (!from || m.since >= from) && (!to || m.since <= to)
        && (!phrases.length || phrases.every((p) => said.includes(` ${p}`)));
    });
    return { total: fits.length, rows: fits.slice(offset, offset + limit).map((m) => ({
      title: m.name, type: "", summary: m.about, url: "", path: m.path ?? "", city: "", diet: "", saved: "", issue: "",
      ...m.own, since: m.since })) };
  }
  const right = "((?3 = '' OR n.city = ?3 COLLATE NOCASE) AND (?4 = '' OR n.diet IN (?4, 'both')))";
  const maybe = `n.type IN ('place', 'company') AND (?3 = '' OR n.city = '' OR n.city = ?3 COLLATE NOCASE)
      AND (?4 = '' OR n.diet IN (?4, 'both') OR (n.type = 'place' AND n.diet IN ('', 'unknown'))) AND NOT ${right}`;
  const fits = `WITH hit (id, points) AS (
      SELECT id, MIN(points) FROM (
        SELECT w.value AS word, f.rowid AS id, f.rank AS points FROM json_each(?7) w
          CROSS JOIN notes_fts f ON f.notes_fts MATCH '"' || w.value || '"*'
        UNION ALL SELECT w.value, m.note_id, -100 FROM json_each(?7) w
          CROSS JOIN names a ON a.user_id = ?1 AND instr(' ' || a.key, ' ' || w.value)
          JOIN mentions m ON m.topic_id = a.topic_id)
      GROUP BY id HAVING COUNT(DISTINCT word) = json_array_length(?7))
    SELECT WHAT FROM notes n LEFT JOIN hit ON hit.id = n.id
    WHERE n.user_id = ?1 AND n.status = 'current' AND (?2 = '' OR n.type = ?2)
      AND ${unsure ? maybe : right}
      AND (?5 = '' OR substr(n.saved, 1, 10) >= ?5) AND (?6 = '' OR substr(n.saved, 1, 10) <= ?6)
      AND (?7 = '[]' OR hit.id IS NOT NULL)`;
  const values = [user, type, city, diet, from, to, JSON.stringify(phrases)];
  const { results } = await db.prepare(
    `${fits.replace("WHAT", `${FIELDS}, substr(n.saved, 1, 10) AS since, COUNT(*) OVER () AS total`)}
     ORDER BY COALESCE(hit.points, 0), n.saved DESC, n.id DESC LIMIT ?8 OFFSET ?9`).bind(...values, limit, offset).all();
  // Past the last page no row is left to carry the total.
  const total = results[0]?.total ?? (offset
    ? (await db.prepare(fits.replace("WHAT", "COUNT(*) AS total")).bind(...values).first()).total : 0);
  return { total, rows: results.map(({ total: _, ...row }) => row) };
}

export async function listHistory(db, user, listKey) {
  const topic = await findList(db, user, listKey);
  if (!topic) return null;
  const all = await members(db, user, topic.id);
  return { name: topic.name,
    current: all.filter((m) => !m.until).map((m) => ({ name: m.name, since: m.since, url: m.own[0]?.url ?? "" })),
    ended: all.filter((m) => m.until).sort((a, b) => b.until.localeCompare(a.until))
      .map(({ name, since, until, reason, replaced_by }) => ({ name, since, until, reason, replaced_by })) };
}

export const allLists = async (db, user) => (await db.prepare(
  `SELECT t.key, t.name, (SELECT COUNT(*) FROM edges e LEFT JOIN notes s ON s.id = e.note_id
     WHERE e.to_id = t.id AND e.rel = 'in list' AND e.until = '' AND (s.id IS NULL OR s.status = 'current')) AS count
   FROM topics t WHERE t.user_id = ? AND ${IS_LIST} ORDER BY count DESC, t.name`).bind(user).all()).results;

export async function noteOf(db, user, path) {
  const note = await db.prepare(`SELECT n.id, ${FIELDS}, n.body, n.status, n.archived_at FROM notes n
    WHERE n.user_id = ? AND n.path = ?`).bind(user, path).first();
  if (!note) return null;
  const [topics, facts, issues] = (await db.batch([
    "SELECT t.key, t.name, t.kind FROM mentions m JOIN topics t ON t.id = m.topic_id WHERE m.note_id = ? ORDER BY t.name",
    `SELECT a.name AS "from", e.rel, b.name AS "to", e.since, e.until, e.reason, e.replaced_by FROM edges e
     JOIN topics a ON a.id = e.from_id JOIN topics b ON b.id = e.to_id WHERE e.note_id = ? ORDER BY e.since DESC, e.id`,
    "SELECT id, text, ask FROM issues WHERE note_id = ? AND status = 'open' ORDER BY ask DESC, id",
  ].map((sql) => db.prepare(sql).bind(note.id)))).map((r) => r.results);
  const { id: _, ...shown } = note;
  return { ...shown, topics, facts, issues };
}

const OPEN = `FROM issues i JOIN notes n ON n.id = i.note_id
  WHERE i.user_id = ? AND i.status = 'open' AND n.status = 'current'`;

// 20 at a time, first what needs a decision.
export async function openIssues(db, user, offset = 0) {
  const [{ results: [{ total }] }, { results: rows }] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS total ${OPEN}`).bind(user),
    db.prepare(`SELECT i.id, n.title, n.path, i.text, i.ask ${OPEN} ORDER BY i.ask DESC, i.id LIMIT 20 OFFSET ?`)
      .bind(user, offset),
  ]);
  return { total, rows };
}

export const noteCounts = (db, user) => db.prepare(
  `SELECT (SELECT COUNT(*) FROM notes WHERE user_id = ?1 AND status = 'current' AND type <> 'unread') AS read,
     (SELECT COUNT(*) FROM notes WHERE user_id = ?1 AND status = 'current' AND type = 'unread') AS failed,
     (SELECT COUNT(*) ${OPEN.replace("?", "?1")} AND i.ask = 0 AND n.type <> 'unread') AS warnings,
     (SELECT COUNT(*) ${OPEN.replace("?", "?1")} AND i.ask = 1) AS decisions`).bind(user).first();

const TABLES = ["items", "notes", "topics", "names", "mentions", "edges", "issues", "claims", "memory", "reminders"];
const PAGE = 500;

// `after`: what the last page gave as "next". Skipping rows by `offset` reads all of them again each time,
// and what is read counts against the free allowance. A PC that was not updated yet still does that.
export async function backupPage(db, user, table, offset, after) {
  if (!TABLES.includes(table)) return null;
  const by = { names: ["key", "topic_id"], mentions: ["note_id", "topic_id"],
    claims: ["note_id", "from_id", "rel", "to_id"] }[table] ?? ["id"];
  const last = after ? JSON.parse(after) : null;
  const where = ["mentions", "claims"].includes(table) ? "EXISTS (SELECT 1 FROM notes n WHERE n.id = note_id AND n.user_id = ?)"
    : by.length > 1 ? "user_id = ?" : "+user_id = ?"; // the plus: go by id and not through another index
  const { results } = await db.prepare(
    `SELECT * FROM ${table} WHERE ${where} ${last ? `AND (${by}) > (${by.map(() => "?")})` : ""}
     ORDER BY ${by} LIMIT ${PAGE} OFFSET ?`).bind(user, ...(last ?? []), last ? 0 : offset).all();
  return { rows: results, next: results.length < PAGE ? null : JSON.stringify(by.map((c) => results.at(-1)[c])) };
}

// Puts one page of a backup into an empty database, numbers included. A row that exists stops it.
export async function restorePage(db, user, table, rows) {
  if (!TABLES.includes(table) || !Array.isArray(rows)) return null;
  if (!rows.length) return 0;
  const columns = Object.keys(rows[0]).filter((c) => c !== "user_id" && /^[a-z_]+$/.test(c));
  const owned = !["mentions", "claims"].includes(table); // everything goes to the owner of this server
  const data = JSON.stringify(rows);
  await db.batch([
    db.prepare(`INSERT INTO ${table} (${[...(owned ? ["user_id"] : []), ...columns]})
       SELECT ${[...(owned ? ["?2"] : []), ...columns.map((c) => `value->>'${c}'`)]} FROM json_each(?1)`)
      .bind(data, ...(owned ? [user] : [])),
    ...(table === "notes" ? [db.prepare(`INSERT INTO notes_fts (rowid, title, summary, body)
       SELECT value->>'id', value->>'title', value->>'summary', value->>'body' FROM json_each(?)`).bind(data)] : []),
    changed(db, user),
  ]);
  return rows.length;
}

export async function reviewList(db, user) {
  const { results } = await db.prepare(
    `SELECT i.id, i.text, n.title FROM issues i JOIN notes n ON n.id = i.note_id
     WHERE i.user_id = ? AND i.ask = 1 AND i.status = 'open' AND n.status = 'current'
     ORDER BY i.id LIMIT 5`).bind(user).all();
  return results;
}

// Guests with something to decide. Seven, because a review can take six calls and 50 are allowed.
export const undecided = async (db, owner) => (await db.prepare(
  `SELECT p.user_id FROM people p WHERE p.status = 'active' AND p.user_id <> ? AND EXISTS (SELECT 1 FROM issues i
     JOIN notes n ON n.id = i.note_id WHERE i.user_id = p.user_id AND i.ask = 1 AND i.status = 'open' AND n.status = 'current')
   ORDER BY random() LIMIT 7`).bind(owner).all()).results.map((p) => p.user_id);

export async function decide(db, user, issue, archive, today = new Date().toISOString().slice(0, 10)) {
  const row = await db.prepare(
    "UPDATE issues SET status = ? WHERE id = ? AND user_id = ? AND status = 'open' RETURNING note_id",
  ).bind(archive ? "archived" : "kept", issue, user).first();
  if (row) await db.batch(archive ? archiving(db, user, [row.note_id], today) : [changed(db, user)]);
  return Boolean(row);
}

// Archive was pressed by mistake: the note is back, and so is the question about it.
export async function undecide(db, user, issue) {
  const row = await db.prepare(
    "UPDATE issues SET status = 'open' WHERE id = ? AND user_id = ? AND status = 'archived' RETURNING note_id",
  ).bind(issue, user).first();
  if (row) await db.batch(unarchiving(db, user, [row.note_id]));
  return Boolean(row);
}
