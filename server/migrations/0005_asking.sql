-- The last questions and answers: for follow-ups, the "More" button and answers you marked as wrong.
CREATE TABLE IF NOT EXISTS asked (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    TEXT    NOT NULL,
    item_id    INTEGER,                        -- the message that asked
    message_id INTEGER NOT NULL DEFAULT 0,     -- the answer's number at Telegram, to notice a reply to it
    question   TEXT    NOT NULL,
    answer     TEXT    NOT NULL,
    notes      TEXT    NOT NULL DEFAULT '[]',  -- paths of the notes named as sources
    found      TEXT    NOT NULL DEFAULT '[]',  -- paths of all notes the answer was made from
    filter     TEXT    NOT NULL DEFAULT '',    -- what a list was limited to, for its next page
    wrong      INTEGER NOT NULL DEFAULT 0,
    created_at TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS asked_user ON asked (user_id, id);
