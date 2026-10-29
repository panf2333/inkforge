-- InkForge P0 schema. Times are unix epoch milliseconds.

CREATE TABLE tag (
  id INTEGER PRIMARY KEY,
  dimension TEXT NOT NULL,          -- 形态/频道/题材/元素/平台/状态/自定义
  name TEXT NOT NULL,
  UNIQUE (dimension, name)
);

CREATE TABLE idea (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  logline TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',  -- JSON array of tag names
  hook TEXT NOT NULL DEFAULT '',
  twist TEXT NOT NULL DEFAULT '',
  ending TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL,             -- ai/pasted/variant/weekly_report
  parent_id TEXT,                   -- idea this one is a variant of
  raw_text TEXT,                    -- original pasted text, kept as-is
  heat_evidence_json TEXT,
  status TEXT NOT NULL DEFAULT 'candidate', -- candidate/starred/started/dropped
  book_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idea_status ON idea (status, created_at);

CREATE TABLE book (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  form TEXT NOT NULL DEFAULT 'short',   -- short/long
  channel TEXT NOT NULL DEFAULT '女频',
  status TEXT NOT NULL DEFAULT 'idea',  -- idea/outline/writing/polishing/published/dropped
  premise TEXT NOT NULL DEFAULT '',
  style TEXT NOT NULL DEFAULT '',
  target_words INTEGER NOT NULL DEFAULT 15000,
  idea_id TEXT,
  word_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE book_tag (
  book_id TEXT NOT NULL,
  tag_id INTEGER NOT NULL,
  PRIMARY KEY (book_id, tag_id)
);

CREATE TABLE rationale (
  book_id TEXT PRIMARY KEY,
  decided_at INTEGER NOT NULL,
  angle TEXT NOT NULL DEFAULT '',
  hypothesis TEXT NOT NULL DEFAULT '',
  evidence_json TEXT NOT NULL DEFAULT '[]',
  review_after INTEGER,
  outcome_json TEXT
);

-- Structured card fields live in data_json (appearance, personality, motivation,
-- secret, speech_style, arc, bio, image_prompt ...).
CREATE TABLE character (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  data_json TEXT NOT NULL DEFAULT '{}',
  portrait_path TEXT,
  ord INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (book_id, slug)
);

CREATE TABLE relation (
  id INTEGER PRIMARY KEY,
  book_id TEXT NOT NULL,
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  type TEXT NOT NULL,
  since_ch INTEGER,
  until_ch INTEGER,
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX relation_book ON relation (book_id);

-- For short stories one node per segment; data_json holds that segment's beats.
CREATE TABLE outline_node (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  parent_id TEXT,
  level TEXT NOT NULL,              -- book/volume/chapter/segment
  ord INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  data_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL
);
CREATE INDEX outline_book ON outline_node (book_id, level, ord);

-- Body text lives in R2 at r2_path; D1 keeps the index.
CREATE TABLE chapter (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  outline_node_id TEXT,
  ord INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  r2_path TEXT,
  word_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'todo', -- todo/draft/polished/final
  version INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  UNIQUE (book_id, ord)
);

CREATE TABLE job (
  id TEXT PRIMARY KEY,
  book_id TEXT,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'queued', -- queued/running/done/failed/cancelled
  progress REAL NOT NULL DEFAULT 0,
  stream_text TEXT NOT NULL DEFAULT '',
  result TEXT,
  error TEXT,
  model TEXT,
  runner_id TEXT,
  claimed_at INTEGER,
  lease_until INTEGER,
  heartbeat_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX job_queue ON job (status, created_at);
CREATE INDEX job_book ON job (book_id, created_at);

CREATE TABLE llm_call_log (
  id INTEGER PRIMARY KEY,
  job_id TEXT,
  task TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  tokens_in INTEGER,
  tokens_out INTEGER,
  thinking_tokens INTEGER,
  latency_ms INTEGER,
  created_at INTEGER NOT NULL
);

-- Research data (rankings).

CREATE TABLE ext_book (
  id INTEGER PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_book_id TEXT NOT NULL,
  title TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  channel TEXT,
  category TEXT,
  intro TEXT,
  url TEXT,
  first_seen TEXT NOT NULL,         -- YYYY-MM-DD
  UNIQUE (platform, platform_book_id)
);

CREATE TABLE ext_book_metric (
  ext_book_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  word_count INTEGER,
  readers INTEGER,
  rating REAL,
  status TEXT,
  PRIMARY KEY (ext_book_id, date)
);

CREATE TABLE rank_snapshot (
  platform TEXT NOT NULL,
  list_name TEXT NOT NULL,
  date TEXT NOT NULL,
  rank INTEGER NOT NULL,
  ext_book_id INTEGER NOT NULL,
  PRIMARY KEY (platform, list_name, date, rank)
);
CREATE INDEX rank_book ON rank_snapshot (ext_book_id, date);

CREATE TABLE platform_tag (
  platform TEXT NOT NULL,
  raw_name TEXT NOT NULL,
  tag_id INTEGER,
  status TEXT NOT NULL DEFAULT 'pending', -- pending/mapped
  PRIMARY KEY (platform, raw_name)
);

CREATE TABLE ext_book_tag (
  ext_book_id INTEGER NOT NULL,
  tag_id INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT 'native', -- native/inferred
  PRIMARY KEY (ext_book_id, tag_id)
);

CREATE TABLE crawl_run (
  id INTEGER PRIMARY KEY,
  platform TEXT NOT NULL,
  list_name TEXT NOT NULL,
  date TEXT NOT NULL,
  status TEXT NOT NULL,             -- ok/rejected/error
  item_count INTEGER NOT NULL DEFAULT 0,
  message TEXT,
  created_at INTEGER NOT NULL
);

-- Seed the shared tag vocabulary.
INSERT INTO tag (dimension, name) VALUES
  ('形态', '短故事'), ('形态', '长篇'),
  ('频道', '女频'), ('频道', '男频'), ('频道', '通用'),
  ('题材', '古言'), ('题材', '现言'), ('题材', '都市'), ('题材', '玄幻'),
  ('题材', '悬疑'), ('题材', '规则怪谈'), ('题材', '无限流'), ('题材', '豪门'),
  ('元素', '重生'), ('元素', '穿越'), ('元素', '系统'), ('元素', '追妻火葬场'),
  ('元素', '复仇'), ('元素', '替嫁'), ('元素', '马甲'), ('元素', '扮猪吃虎'),
  ('元素', '真假千金'), ('元素', '先婚后爱'), ('元素', '甜宠'), ('元素', '虐恋'),
  ('元素', '大女主'), ('元素', '白月光'), ('元素', '打脸'),
  ('平台', '番茄'), ('平台', '知乎盐言'), ('平台', '七猫'), ('平台', '起点'), ('平台', '晋江');
