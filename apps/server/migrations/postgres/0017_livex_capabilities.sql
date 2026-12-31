ALTER TABLE kb_proposals
  ADD COLUMN IF NOT EXISTS candidate_branch TEXT,
  ADD COLUMN IF NOT EXISTS candidate_commit_sha TEXT,
  ADD COLUMN IF NOT EXISTS candidate_base_sha TEXT,
  ADD COLUMN IF NOT EXISTS rebased_from_sha TEXT,
  ADD COLUMN IF NOT EXISTS reverified_at TEXT;

CREATE TABLE IF NOT EXISTS verification_ledgers (
  id TEXT PRIMARY KEY,
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  task_key TEXT NOT NULL,
  scenario_path TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  actor TEXT NOT NULL,
  ledger_json JSONB NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_verification_ledgers_kb_updated
  ON verification_ledgers(kb_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_verification_ledgers_ws_task
  ON verification_ledgers(workspace_id, task_key);

CREATE TABLE IF NOT EXISTS scenario_audits (
  id TEXT PRIMARY KEY,
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  trigger TEXT NOT NULL,
  mode TEXT NOT NULL,
  status TEXT NOT NULL,
  summary_json JSONB NOT NULL,
  findings_json JSONB NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_scenario_audits_kb
  ON scenario_audits(kb_id, created_at DESC);

CREATE TABLE IF NOT EXISTS benchmark_runs (
  id TEXT PRIMARY KEY,
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  dataset_version TEXT NOT NULL,
  sut_version TEXT NOT NULL,
  evaluator_version TEXT NOT NULL,
  parent_run_id TEXT,
  created_at TEXT NOT NULL,
  summary_json JSONB NOT NULL,
  tasks_json JSONB NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_benchmark_runs_kb
  ON benchmark_runs(kb_id, created_at DESC);
