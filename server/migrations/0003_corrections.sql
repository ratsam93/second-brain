-- Corrections, undo and forget. Only new columns and new tables, so running it changes nothing you have.

ALTER TABLE notes ADD COLUMN issue TEXT NOT NULL DEFAULT '';        -- why an "unread" note could not be read
ALTER TABLE notes ADD COLUMN items TEXT NOT NULL DEFAULT '[]';      -- the messages it was made from, as JSON
ALTER TABLE notes ADD COLUMN archived_at TEXT NOT NULL DEFAULT '';
-- 1: archived because its file is gone from the PC, so it comes back by itself when the file does.
ALTER TABLE notes ADD COLUMN missing INTEGER NOT NULL DEFAULT 0;

-- Every note that states a fact. The fact itself names only one of them, and it must stay true
-- when that one is corrected while another still says it.
CREATE TABLE IF NOT EXISTS claims (
    note_id INTEGER NOT NULL, from_id INTEGER NOT NULL, rel TEXT NOT NULL, to_id INTEGER NOT NULL,
    since TEXT NOT NULL,
    sure INTEGER NOT NULL DEFAULT 1,             -- 0: taken from the topics of a note from before this table
    PRIMARY KEY (note_id, from_id, rel, to_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS claims_fact ON claims (from_id, to_id);
CREATE INDEX IF NOT EXISTS edges_note ON edges (note_id);
-- For notes from before this table: one that names both sides of a fact is taken to state it.
INSERT OR IGNORE INTO claims (note_id, from_id, rel, to_id, since, sure)
SELECT a.note_id, e.from_id, e.rel, e.to_id, e.since, 0 FROM edges e
JOIN mentions a ON a.topic_id = e.from_id JOIN mentions b ON b.topic_id = e.to_id AND b.note_id = a.note_id
WHERE e.until = '';

-- Finds the lists without reading every topic and fact.
CREATE INDEX IF NOT EXISTS topics_list ON topics (id) WHERE kind = 'list';
CREATE INDEX IF NOT EXISTS edges_list ON edges (to_id) WHERE rel = 'in list';

-- What you asked for in Telegram or the app, for the PC to do.
CREATE TABLE IF NOT EXISTS commands (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    TEXT NOT NULL,
    kind       TEXT NOT NULL,                    -- forget, correct, retry
    path       TEXT NOT NULL DEFAULT '',         -- emptied once a note is forgotten, because it holds the title
    text       TEXT NOT NULL DEFAULT '',         -- your own words
    sent       TEXT NOT NULL DEFAULT '',         -- the day you sent them
    created_at TEXT NOT NULL,
    status     TEXT NOT NULL DEFAULT 'waiting',  -- waiting, done, failed
    result     TEXT NOT NULL DEFAULT '',
    message_id INTEGER NOT NULL DEFAULT 0        -- your message, so that one sent twice counts once
);
CREATE UNIQUE INDEX IF NOT EXISTS commands_message ON commands (user_id, message_id) WHERE message_id <> 0;
CREATE INDEX IF NOT EXISTS commands_status ON commands (user_id, status, id);

-- Which Telegram message shows which note.
CREATE TABLE IF NOT EXISTS cards (
    user_id    TEXT NOT NULL,
    message_id INTEGER NOT NULL,
    pos        INTEGER NOT NULL DEFAULT 0,       -- its number in a message that shows several
    path       TEXT NOT NULL,                    -- emptied once the note is forgotten
    items      TEXT NOT NULL DEFAULT '[]',
    mark       TEXT NOT NULL DEFAULT '',         -- of the text, so that the PC may send the same card again
    sent_at    TEXT NOT NULL,
    PRIMARY KEY (user_id, message_id, pos)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS cards_path ON cards (user_id, path);

-- Our own copies of files that belonged to forgotten messages, until they are deleted.
CREATE TABLE IF NOT EXISTS gone_files (key TEXT PRIMARY KEY) WITHOUT ROWID;
