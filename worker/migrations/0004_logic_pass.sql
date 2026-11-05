-- A job held back until this time (ms), e.g. while a model quota recovers.
ALTER TABLE job ADD COLUMN not_before INTEGER;

-- The chapter version that finished the continuity pass.
ALTER TABLE chapter ADD COLUMN logic_version INTEGER;

CREATE TABLE chapter_logic (
  id INTEGER PRIMARY KEY,
  chapter_id TEXT NOT NULL,
  version INTEGER NOT NULL,   -- the chapter version that was checked
  report_json TEXT NOT NULL,  -- { timeline, issues }
  fix_json TEXT,              -- { edits, skipped }, once the fix has run
  model TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_chapter_logic ON chapter_logic (chapter_id, version);
