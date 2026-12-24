-- "Remind me to call Raj on Friday at 5". Only a new table.
CREATE TABLE IF NOT EXISTS reminders (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id       TEXT    NOT NULL,
    message_id    INTEGER NOT NULL DEFAULT 0,         -- your message that asked for it, 0 for a copy made by a button
    said          TEXT    NOT NULL DEFAULT '',        -- that message, to see whether an edit changed it
    text          TEXT    NOT NULL,                   -- what to remind of
    due           TEXT    NOT NULL,
    repeat        TEXT    NOT NULL DEFAULT '',        -- JSON: {days: [0-6]} or {month: 5} or {year: "12-25"}, with clock: "17:00"
    status        TEXT    NOT NULL DEFAULT 'waiting', -- waiting, sent, done, gone
    guessed       INTEGER NOT NULL DEFAULT 0,         -- 1: you gave no time, so the bot asked and took one meanwhile
    about         INTEGER NOT NULL DEFAULT 0,         -- the message in the chat it is about, such as a photo
    try_at        TEXT    NOT NULL,                   -- when to send it, or to try again
    tries         INTEGER NOT NULL DEFAULT 0,
    shown_message INTEGER NOT NULL DEFAULT 0,         -- the bot's last "I'll remind you", 0: not sent yet
    messages      TEXT    NOT NULL DEFAULT ' ',       -- the numbers of all the bot's messages about it, with a space on each side
    private       INTEGER NOT NULL DEFAULT 0,
    moved_by      INTEGER NOT NULL DEFAULT 0,         -- your last message that changed the time or took it away
    asked_at      TEXT    NOT NULL,                   -- when you last set or changed it, so that an older change does not undo it
    created_at    TEXT    NOT NULL,
    updated_at    TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS reminders_user ON reminders (user_id, status, due);
-- Looked at every minute, so it has to be found without reading the others.
CREATE INDEX IF NOT EXISTS reminders_next ON reminders (try_at) WHERE status = 'waiting';
-- Telegram may send the same message twice.
CREATE UNIQUE INDEX IF NOT EXISTS reminders_message ON reminders (user_id, message_id) WHERE message_id <> 0;
