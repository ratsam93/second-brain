-- Runs once. Items the PC collected before "done" existed have all become notes by now.
UPDATE items SET status = 'done' WHERE status = 'collected';
CREATE INDEX IF NOT EXISTS items_album ON items (user_id, album) WHERE album <> '';
CREATE INDEX IF NOT EXISTS names_topic ON names (topic_id);

-- Facts used to start on the day they were linked. The day of their note is closer to the truth, and an
-- end only counts for facts that started before it.
UPDATE edges SET since = substr(n.saved, 1, 10) FROM notes n
WHERE n.id = edges.note_id AND n.saved GLOB '20[0-9][0-9]-[0-9][0-9]-[0-9][0-9]*' AND substr(n.saved, 1, 10) < edges.since;

-- 1: you pressed "Save as a note instead", so the PC must not take it for a question again.
ALTER TABLE items ADD COLUMN as_note INTEGER NOT NULL DEFAULT 0;

-- The addresses this server was reached at, to notice when Telegram delivers somewhere else.
ALTER TABLE seen ADD COLUMN address TEXT NOT NULL DEFAULT '';
ALTER TABLE stamps ADD COLUMN address TEXT NOT NULL DEFAULT '';

-- What the PC said after its last run.
CREATE TABLE IF NOT EXISTS reports (
    user_id   TEXT PRIMARY KEY,
    at        TEXT NOT NULL,
    data      TEXT NOT NULL,             -- the report itself, as JSON
    claude    TEXT NOT NULL DEFAULT '',  -- ok, logged_out, limit, error, unused
    bad_since TEXT NOT NULL DEFAULT '',  -- when Claude was first reported logged out or at its limit
    backup_at TEXT NOT NULL DEFAULT ''   -- the last backup that worked
);

-- Problems you were told about and that are not solved yet.
CREATE TABLE IF NOT EXISTS alerts (
    user_id TEXT NOT NULL, problem TEXT NOT NULL, since TEXT NOT NULL, PRIMARY KEY (user_id, problem)
) WITHOUT ROWID;
