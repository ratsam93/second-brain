-- Other people. Only new tables, and they stay empty until the owner invites someone.

-- Everyone who agreed to the privacy notice. The owner is not in here.
CREATE TABLE IF NOT EXISTS people (
    user_id      TEXT PRIMARY KEY,                  -- their number at Telegram
    name         TEXT NOT NULL,                     -- as the owner wrote it in the invitation
    status       TEXT NOT NULL DEFAULT 'active',    -- active, removed (gone once the hourly job has looked again)
    pc_key_hash  TEXT NOT NULL DEFAULT '',          -- keys themselves are never stored
    mcp_key_hash TEXT NOT NULL DEFAULT '',
    created_at   TEXT NOT NULL,
    agreed_at    TEXT NOT NULL,
    -- What was used on `day`. Another day counts as nothing used.
    day          TEXT    NOT NULL DEFAULT '',
    messages     INTEGER NOT NULL DEFAULT 0,
    questions    INTEGER NOT NULL DEFAULT 0,
    speech       INTEGER NOT NULL DEFAULT 0,        -- seconds
    calls        INTEGER NOT NULL DEFAULT 0,        -- of their PC, the app, their Claude, commands and buttons
    written      INTEGER NOT NULL DEFAULT 0         -- by their PC: things in its lists, and thousands of letters
);
CREATE UNIQUE INDEX IF NOT EXISTS people_pc_key ON people (pc_key_hash) WHERE pc_key_hash <> '';
CREATE UNIQUE INDEX IF NOT EXISTS people_mcp_key ON people (mcp_key_hash) WHERE mcp_key_hash <> '';

CREATE TABLE IF NOT EXISTS invites (
    code_hash  TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    opened_by  TEXT    NOT NULL DEFAULT '',         -- the first person who opened it. Nobody else can use it
    used       INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
