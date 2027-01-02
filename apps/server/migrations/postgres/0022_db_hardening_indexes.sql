-- transaction: false
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_chat_sessions_share_token_hash
  ON chat_sessions(share_token_hash)
  WHERE share_token_hash IS NOT NULL;
-- statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_chat_feedback_msg_user
  ON chat_feedback(message_id, actor_user_id)
  WHERE actor_user_id IS NOT NULL;
-- statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_chat_feedback_msg_key
  ON chat_feedback(message_id, actor_key_id)
  WHERE actor_key_id IS NOT NULL AND actor_user_id IS NULL;
-- statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_verification_ledgers_open_task
  ON verification_ledgers(kb_id, task_key)
  WHERE status = 'open';
-- statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_knowledge_bases_ws_id
  ON knowledge_bases(workspace_id, id);
-- statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_data_sources_kb_id
  ON data_sources(kb_id, id);
-- statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_chat_sessions_ws_id
  ON chat_sessions(workspace_id, id);
-- statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_wiki_sections_fts
  ON wiki_sections
  USING gin (to_tsvector('english', title || ' ' || heading || ' ' || description || ' ' || identifiers || ' ' || prose));
-- statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_source_chunks_content_fts
  ON source_chunks
  USING gin (to_tsvector('english', content));
-- statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_data_sources_name_fts
  ON data_sources
  USING gin (to_tsvector('english', name));
-- statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_api_keys_ws_created
  ON api_keys(workspace_id, created_at DESC);
-- statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_api_keys_created_by
  ON api_keys(created_by_user_id)
  WHERE created_by_user_id IS NOT NULL;
-- statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_workspace_invitations_invited_by
  ON workspace_invitations(invited_by_user_id)
  WHERE invited_by_user_id IS NOT NULL;
-- statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_source_chunks_source
  ON source_chunks(source_id);
-- statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_compile_jobs_ws_kb_created
  ON compile_jobs(workspace_id, kb_id, created_at DESC, id DESC);
-- statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_kb_runs_kb
  ON kb_runs(kb_id);
-- statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_kb_runs_ws_kb
  ON kb_runs(workspace_id, kb_id);
-- statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ext_sync_conn_ws_kb
  ON external_sync_connections(workspace_id, kb_id);
-- statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ext_sync_conn_eval_suite
  ON external_sync_connections(auto_eval_suite_id)
  WHERE auto_eval_suite_id IS NOT NULL;
-- statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_sync_prov_ops_ws_kb
  ON sync_provisioning_operations(workspace_id, kb_id);
-- statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_sync_run_logs_kb
  ON sync_run_logs(kb_id);
-- statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_sync_run_logs_ws_kb
  ON sync_run_logs(workspace_id, kb_id);
-- statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_chat_feedback_session_updated
  ON chat_feedback(session_id, updated_at DESC);
-- statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_chat_feedback_ws_session
  ON chat_feedback(workspace_id, session_id);
-- statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_kb_proposals_ws_kb
  ON kb_proposals(workspace_id, kb_id);
-- statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_verification_ledgers_ws_kb
  ON verification_ledgers(workspace_id, kb_id);
-- statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_kb_faqs_ws_kb
  ON kb_faqs(workspace_id, kb_id);
-- statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_attested_receipts_ws_kb
  ON attested_computation_receipts(workspace_id, kb_id);
-- statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_attested_approvals_ws_kb
  ON attested_computation_approvals(workspace_id, kb_id);
-- statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_idempotency_keys_expires_at
  ON idempotency_keys(expires_at);
