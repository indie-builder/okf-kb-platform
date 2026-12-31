CREATE TABLE IF NOT EXISTS attested_computation_receipts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  runtime TEXT NOT NULL,
  job_id TEXT NOT NULL,
  page_path TEXT,
  computation_digest TEXT,
  contract_digest TEXT,
  executed_artifact TEXT NOT NULL,
  bound_parameters_json JSONB NOT NULL,
  status TEXT NOT NULL,
  receipt_fields_json JSONB NOT NULL,
  result_json JSONB,
  result_hash TEXT,
  executed_at TEXT NOT NULL,
  executor_actor TEXT NOT NULL,
  job_log_url TEXT,
  payload_sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (kb_id, runtime, job_id)
);

CREATE INDEX IF NOT EXISTS idx_attested_receipts_kb_created
  ON attested_computation_receipts(kb_id, created_at DESC);

CREATE TABLE IF NOT EXISTS attested_computation_approvals (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  page_path TEXT NOT NULL,
  revision_sha TEXT NOT NULL,
  contract_digest TEXT NOT NULL,
  computation_digest TEXT NOT NULL,
  approved_by TEXT NOT NULL,
  approved_at TEXT NOT NULL,
  note TEXT,
  UNIQUE (kb_id, page_path, contract_digest, computation_digest)
);

CREATE INDEX IF NOT EXISTS idx_attested_approvals_kb_page
  ON attested_computation_approvals(kb_id, page_path, approved_at DESC);
