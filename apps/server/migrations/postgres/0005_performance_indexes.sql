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

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_name = 'wiki_sections' AND column_name = 'embedding'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_wiki_sections_embedding_hnsw
      ON wiki_sections
      USING hnsw (embedding vector_cosine_ops)
      WITH (m = 16, ef_construction = 64);
  END IF;
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;
