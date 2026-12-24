-- Seeing, joining, rules, questions and what happens to files. Only new columns, one new table and indexes.

ALTER TABLE items ADD COLUMN quick TEXT NOT NULL DEFAULT '';              -- what the free AI saw or heard
ALTER TABLE items ADD COLUMN about INTEGER NOT NULL DEFAULT 0;            -- the item this message is about
ALTER TABLE items ADD COLUMN question TEXT NOT NULL DEFAULT '';           -- what the PC wants to know about it
ALTER TABLE items ADD COLUMN question_message INTEGER NOT NULL DEFAULT 0; -- the number of that message at Telegram
ALTER TABLE items ADD COLUMN asked_in TEXT NOT NULL DEFAULT '[]';         -- of all that asked, also "Type or say your answer."
ALTER TABLE items ADD COLUMN receipt_message INTEGER NOT NULL DEFAULT 0;  -- of the bot's "Saved your photo."
ALTER TABLE items ADD COLUMN question_status TEXT NOT NULL DEFAULT '';    -- open, answered, skipped, closed
ALTER TABLE items ADD COLUMN keep INTEGER NOT NULL DEFAULT 0;             -- 1: you want its file kept
ALTER TABLE items ADD COLUMN file_gone TEXT NOT NULL DEFAULT '';          -- the day its file was deleted

CREATE INDEX IF NOT EXISTS items_about ON items (about) WHERE about <> 0;
CREATE INDEX IF NOT EXISTS items_question ON items (user_id, question_status) WHERE question_status <> '';
CREATE INDEX IF NOT EXISTS items_spoken ON items (id) WHERE kind = 'question' AND file_id <> '';
CREATE INDEX IF NOT EXISTS items_receipt ON items (user_id, receipt_message) WHERE receipt_message <> 0;

-- 1: the program on this person's PC reads what was said about an item together with it. Older ones do not.
ALTER TABLE seen ADD COLUMN joins INTEGER NOT NULL DEFAULT 0;
-- When you last said "keep this photo" (Telegram's time). It counts for what you forward with those words too.
ALTER TABLE stamps ADD COLUMN keep_said INTEGER NOT NULL DEFAULT 0;

-- What you told the bot to remember, and what it learned from your answers.
CREATE TABLE IF NOT EXISTS memory (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id       TEXT    NOT NULL,
    kind          TEXT    NOT NULL,                   -- about, instruction, learned
    text          TEXT    NOT NULL,
    status        TEXT    NOT NULL DEFAULT 'active',  -- active, gone
    replaced_by   INTEGER NOT NULL DEFAULT 0,         -- the rule that took its place; below zero: your message that took it away
    message_id    INTEGER NOT NULL DEFAULT 0,         -- your message that taught it
    shown_message INTEGER NOT NULL DEFAULT 0,         -- the bot's "I'll remember"
    item_id       INTEGER NOT NULL DEFAULT 0,         -- the item whose question taught it
    day           TEXT    NOT NULL DEFAULT '',
    created_at    TEXT    NOT NULL,
    updated_at    TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS memory_user ON memory (user_id, status);
-- Telegram may send the same message twice.
CREATE UNIQUE INDEX IF NOT EXISTS memory_message ON memory (user_id, message_id) WHERE message_id <> 0;
CREATE UNIQUE INDEX IF NOT EXISTS memory_item ON memory (user_id, item_id) WHERE item_id <> 0;
