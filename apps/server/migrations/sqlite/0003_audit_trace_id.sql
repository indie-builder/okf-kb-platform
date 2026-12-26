ALTER TABLE audit_logs ADD COLUMN trace_id TEXT;

CREATE INDEX IF NOT EXISTS idx_audit_logs_trace_id
  ON audit_logs(trace_id);
