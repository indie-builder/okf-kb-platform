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
