ALTER TABLE knowledge_bases ADD COLUMN IF NOT EXISTS protect_stable_pages BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS kb_proposals (
  id TEXT PRIMARY KEY,
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  base_version_hash TEXT,
  proposed_markdown TEXT NOT NULL,
  diff_text TEXT NOT NULL DEFAULT '',
  lint_warnings_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  claim_ops_json JSONB,
  preflight_summary_json JSONB,
  proposer_user_id TEXT,
  proposer_email TEXT,
  proposer_key_id TEXT,
  proposer_kind TEXT NOT NULL,
  reviewer_user_id TEXT,
  reviewer_email TEXT,
  review_note TEXT,
  applied_commit_sha TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  reviewed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_kb_proposals_kb_status_created
  ON kb_proposals(kb_id, status, created_at DESC);
