ALTER TABLE section_embeddings ADD COLUMN content_hash TEXT;

CREATE VIRTUAL TABLE IF NOT EXISTS sections_trigram_fts USING fts5(
  kb_id UNINDEXED,
  workspace_id UNINDEXED,
  page UNINDEXED,
  section UNINDEXED,
  ref UNINDEXED,
  title,
  heading,
  description,
  identifiers,
  prose,
  source_paths UNINDEXED,
  excerpt UNINDEXED,
  tokenize='trigram'
);

CREATE INDEX IF NOT EXISTS idx_data_sources_kb_sha256
  ON data_sources(kb_id, content_hash);

CREATE INDEX IF NOT EXISTS idx_section_embeddings_kb_hash
  ON section_embeddings(kb_id, content_hash);

CREATE INDEX IF NOT EXISTS idx_compile_jobs_kb_created
  ON compile_jobs(kb_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_ws_created
  ON audit_logs(workspace_id, created_at DESC);
