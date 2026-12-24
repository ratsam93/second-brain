-- Every message sent to the bot, stored before anything else happens.
CREATE TABLE IF NOT EXISTS items (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id      TEXT    NOT NULL,             -- one person now, more later
    message_id   INTEGER NOT NULL,
    kind         TEXT    NOT NULL,             -- text, link, question, photo, voice, video, file, place, other
    typed        TEXT    NOT NULL DEFAULT '',  -- your own words
    url          TEXT    NOT NULL DEFAULT '',  -- first link, without tracking codes
    file_id      TEXT    NOT NULL DEFAULT '',
    file_name    TEXT    NOT NULL DEFAULT '',
    mime         TEXT    NOT NULL DEFAULT '',
    size         INTEGER NOT NULL DEFAULT 0,
    file_key     TEXT    NOT NULL DEFAULT '',  -- set once our own copy of the file exists
    album        TEXT    NOT NULL DEFAULT '',  -- pictures sent together share this
    private      INTEGER NOT NULL DEFAULT 0,
    status       TEXT    NOT NULL DEFAULT 'waiting',  -- waiting, collected, done (is a note now)
    issue        TEXT    NOT NULL DEFAULT '',  -- what is wrong with this item, if anything
    raw          TEXT    NOT NULL,             -- the whole Telegram message, so nothing is lost
    created_at   TEXT    NOT NULL,
    updated_at   TEXT    NOT NULL,
    UNIQUE (user_id, message_id)               -- Telegram may send the same message twice
);
CREATE INDEX IF NOT EXISTS items_status ON items (user_id, status, id);
CREATE INDEX IF NOT EXISTS items_url ON items (user_id, url);

-- When the PC last asked for work.
CREATE TABLE IF NOT EXISTS seen (
    user_id TEXT PRIMARY KEY,
    pc_at   TEXT NOT NULL
);

-- The knowledge graph. The PC sends it; the server answers from it.
CREATE TABLE IF NOT EXISTS notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, path TEXT NOT NULL,
    title TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'note', summary TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '',
    diet TEXT NOT NULL DEFAULT '', saved TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'current',    -- current, archived
    UNIQUE (user_id, path)
);
CREATE TABLE IF NOT EXISTS topics (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, key TEXT NOT NULL,
    name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'topic', about TEXT NOT NULL DEFAULT '',
    UNIQUE (user_id, key)
);
-- Every word for a topic, its own name included: Spectacles, glasses, chasma, चश्मा.
CREATE TABLE IF NOT EXISTS names (
    user_id TEXT NOT NULL, key TEXT NOT NULL, name TEXT NOT NULL,
    topic_id INTEGER NOT NULL, PRIMARY KEY (user_id, key, topic_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS mentions (
    note_id INTEGER NOT NULL, topic_id INTEGER NOT NULL, PRIMARY KEY (note_id, topic_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS mentions_topic ON mentions (topic_id);
-- Facts between topics. A change ends the old fact and never deletes it.
CREATE TABLE IF NOT EXISTS edges (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL,
    from_id INTEGER NOT NULL, rel TEXT NOT NULL, to_id INTEGER NOT NULL, note_id INTEGER,
    since TEXT NOT NULL, until TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '',
    replaced_by TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS edges_current ON edges (user_id, from_id, rel, to_id) WHERE until = '';
CREATE INDEX IF NOT EXISTS edges_to ON edges (to_id);
CREATE TABLE IF NOT EXISTS issues (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, note_id INTEGER NOT NULL,
    text TEXT NOT NULL, ask INTEGER NOT NULL DEFAULT 0,      -- 1: needs a decision from you
    status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL, UNIQUE (note_id, text)
);
CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(title, summary, body, tokenize = 'unicode61 remove_diacritics 0 categories ''L* N* Co Mn Mc''');

-- When the graph last changed, so your own server copies it only when needed.
CREATE TABLE IF NOT EXISTS stamps (
    user_id TEXT PRIMARY KEY, graph_at TEXT NOT NULL DEFAULT '', checked_at TEXT NOT NULL DEFAULT ''
);
