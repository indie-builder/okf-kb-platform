CREATE TABLE kb_requests (
  id TEXT PRIMARY KEY,
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  requester TEXT NOT NULL,
  question TEXT NOT NULL,
  answer TEXT,
  source_page TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_kb_requests_kb ON kb_requests(kb_id, created_at DESC);
