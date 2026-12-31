CREATE TABLE scenario_evaluations (
  id TEXT PRIMARY KEY,
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  summary JSONB NOT NULL,
  cases JSONB NOT NULL
);

CREATE INDEX idx_scenario_evaluations_kb ON scenario_evaluations(kb_id, created_at DESC);
