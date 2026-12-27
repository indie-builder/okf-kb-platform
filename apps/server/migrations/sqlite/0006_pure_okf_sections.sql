CREATE TABLE IF NOT EXISTS wiki_sections (
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  page TEXT NOT NULL,
  section TEXT NOT NULL,
  ref TEXT NOT NULL,
  title TEXT NOT NULL,
  heading TEXT NOT NULL,
  description TEXT NOT NULL,
  identifiers TEXT NOT NULL,
  prose TEXT NOT NULL,
  source_paths_json TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  content_hash TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (kb_id, page, section)
);

CREATE INDEX IF NOT EXISTS idx_wiki_sections_ws_kb
  ON wiki_sections(workspace_id, kb_id);

CREATE INDEX IF NOT EXISTS idx_wiki_sections_kb_hash
  ON wiki_sections(kb_id, content_hash);

INSERT OR IGNORE INTO wiki_sections (
  kb_id, workspace_id, page, section, ref, title, heading, description,
  identifiers, prose, source_paths_json, excerpt, content_hash, updated_at
)
SELECT
  kb_id, workspace_id, page, section, ref, title, heading, description,
  identifiers, prose, source_paths_json, excerpt, content_hash, updated_at
FROM section_embeddings;

DROP TABLE IF EXISTS section_embeddings;
