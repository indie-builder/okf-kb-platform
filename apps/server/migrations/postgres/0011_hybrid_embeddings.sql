CREATE TABLE IF NOT EXISTS kb_embeddings (
  id TEXT PRIMARY KEY,
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  page_path TEXT NOT NULL,
  section_anchor TEXT NOT NULL,
  model TEXT NOT NULL,
  dimensions INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  vector_blob BYTEA NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_kb_embeddings_kb_model
  ON kb_embeddings(kb_id, model);

CREATE INDEX IF NOT EXISTS idx_kb_embeddings_kb_page
  ON kb_embeddings(kb_id, page_path);
