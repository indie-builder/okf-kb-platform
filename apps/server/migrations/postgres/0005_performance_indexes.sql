ALTER TABLE wiki_sections ADD COLUMN IF NOT EXISTS content_hash TEXT;

CREATE INDEX IF NOT EXISTS idx_wiki_sections_kb_page
  ON wiki_sections(kb_id, page);

CREATE INDEX IF NOT EXISTS idx_wiki_sections_kb_hash
  ON wiki_sections(kb_id, content_hash);

CREATE INDEX IF NOT EXISTS idx_data_sources_kb_sha256
  ON data_sources(kb_id, content_hash);

CREATE INDEX IF NOT EXISTS idx_compile_jobs_kb_created
  ON compile_jobs(kb_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_ws_created
  ON audit_logs(workspace_id, created_at DESC);
