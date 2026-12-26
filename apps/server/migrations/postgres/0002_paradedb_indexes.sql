DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS vector;
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_name = 'wiki_sections' AND column_name = 'embedding'
  ) THEN
    ALTER TABLE wiki_sections ADD COLUMN embedding vector(1536);
  END IF;
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_search;
  CREATE INDEX IF NOT EXISTS idx_wiki_sections_bm25
    ON wiki_sections
    USING bm25 (id, title, heading, description, identifiers, prose)
    WITH (key_field = 'id');
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;
