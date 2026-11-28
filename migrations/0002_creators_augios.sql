-- Many augios on one deployment: creators, their scoped API tokens, augios and their uploaded versions.
-- Every creator query filters by creator_id (see docs/superpowers/specs/2026-11-20-multi-augio-creators-design.md).

CREATE TABLE creators (
  id TEXT PRIMARY KEY,
  handle TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- api_tokens: only the SHA-256 hex of the secret is stored. scopes is a JSON array of read, publish, voice, tokens.
CREATE TABLE api_tokens (
  id TEXT PRIMARY KEY,
  creator_id TEXT NOT NULL REFERENCES creators (id),
  description TEXT NOT NULL DEFAULT '',
  secret_hash TEXT NOT NULL,
  scopes TEXT NOT NULL,
  expires_at TEXT,
  paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_used_at TEXT,
  created_by TEXT
);
CREATE INDEX api_tokens_creator ON api_tokens (creator_id);

CREATE TABLE augios (
  id TEXT PRIMARY KEY,
  creator_id TEXT NOT NULL REFERENCES creators (id),
  slug TEXT NOT NULL,
  current_version INTEGER,
  status TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'hidden')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (creator_id, slug)
);

-- augio_versions: a version is uploaded file by file ('uploading'), then published once; a published version never changes.
CREATE TABLE augio_versions (
  augio_id TEXT NOT NULL REFERENCES augios (id),
  version INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'published')),
  config TEXT,
  manifest TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  published_at TEXT,
  PRIMARY KEY (augio_id, version)
);

-- questions: which augio, which reading session and which published version a question was asked against.
-- The empty-string defaults keep the single-augio code path (no augio, no session) working unchanged.
ALTER TABLE questions ADD COLUMN augio_id TEXT NOT NULL DEFAULT '';
ALTER TABLE questions ADD COLUMN session_id TEXT NOT NULL DEFAULT '';
ALTER TABLE questions ADD COLUMN version INTEGER;

-- parts: follow-ups are numbered per augio and session. SQLite cannot change a primary key, so rebuild the table.
CREATE TABLE parts_new (
  augio_id TEXT NOT NULL DEFAULT '',
  session_id TEXT NOT NULL DEFAULT '',
  n INTEGER NOT NULL,
  question_id TEXT NOT NULL UNIQUE,
  json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (augio_id, session_id, n)
);
INSERT INTO parts_new (n, question_id, json, created_at) SELECT n, question_id, json, created_at FROM parts;
DROP TABLE parts;
ALTER TABLE parts_new RENAME TO parts;

-- spend_log: one row per paid call (kind 'model' or 'tts'), for caps and the creator's report.
-- question_id with the kind makes logging idempotent when a Workflow step is retried.
CREATE TABLE spend_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  creator_id TEXT NOT NULL,
  augio_id TEXT,
  question_id TEXT,
  kind TEXT NOT NULL,
  units REAL NOT NULL DEFAULT 0,
  usd_estimate REAL NOT NULL DEFAULT 0,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX spend_log_creator_at ON spend_log (creator_id, at);
CREATE UNIQUE INDEX spend_log_question_kind ON spend_log (question_id, kind);
