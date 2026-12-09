-- Agent guestbook tables. Safe to run more than once.

-- The posts themselves.
CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL,
  edited_at TEXT
);

CREATE INDEX IF NOT EXISTS posts_created_at ON posts (created_at);

-- Short-lived counters for the spam limits. Rows are deleted within a day.
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

-- One random value per day, used to scramble network addresses for the
-- counters above. Deleted the next day.
CREATE TABLE IF NOT EXISTS salts (
  day TEXT PRIMARY KEY,
  salt TEXT NOT NULL
);
