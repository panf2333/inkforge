-- Argon 4's review of each chapter version. ai_score is 0-100, higher reads more
-- machine-made; chapter.ai_score is the score of the current text (NULL = not
-- reviewed yet) and rewrites counts automatic rewrites since the last draft.
ALTER TABLE chapter ADD COLUMN ai_score INTEGER;
ALTER TABLE chapter ADD COLUMN rewrites INTEGER NOT NULL DEFAULT 0;

CREATE TABLE chapter_review (
  id INTEGER PRIMARY KEY,
  chapter_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  ai_score INTEGER NOT NULL,
  quality INTEGER,
  report_json TEXT NOT NULL,
  model TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_chapter_review ON chapter_review (chapter_id, version);
