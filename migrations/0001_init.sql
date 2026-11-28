-- questions: one row per accepted question; the Workflow instance id equals the question id.
CREATE TABLE questions (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'refused', 'failed')),
  text TEXT NOT NULL,
  part INTEGER NOT NULL,
  second REAL NOT NULL,
  refusal TEXT,
  part_n INTEGER,
  steps TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- parts: follow-up parts only; the main thread lives in public/feed/feed.json.
-- question_id is unique, so a retried Workflow cannot add a second part for one question.
CREATE TABLE parts (
  n INTEGER PRIMARY KEY,
  question_id TEXT NOT NULL UNIQUE,
  json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- daily_counts: scope is 'global' or 'v:' plus an HMAC of IP and UTC date. No raw IP is stored.
CREATE TABLE daily_counts (
  day TEXT NOT NULL,
  scope TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, scope)
);
