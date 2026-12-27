CREATE INDEX IF NOT EXISTS idx_source_chunks_kb_source
  ON source_chunks(kb_id, source_id, chunk_index);

DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
  CREATE INDEX IF NOT EXISTS idx_wiki_sections_trgm
    ON wiki_sections
    USING gin ((title || ' ' || heading || ' ' || description || ' ' || identifiers || ' ' || prose) gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS idx_source_chunks_content_trgm
    ON source_chunks
    USING gin (content gin_trgm_ops);
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;
