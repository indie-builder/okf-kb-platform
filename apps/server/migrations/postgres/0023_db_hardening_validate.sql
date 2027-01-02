-- transaction: false
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_knowledge_bases_ws_id') THEN
    ALTER TABLE knowledge_bases
      ADD CONSTRAINT uq_knowledge_bases_ws_id UNIQUE USING INDEX idx_knowledge_bases_ws_id;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_data_sources_kb_id') THEN
    ALTER TABLE data_sources
      ADD CONSTRAINT uq_data_sources_kb_id UNIQUE USING INDEX idx_data_sources_kb_id;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_chat_sessions_ws_id') THEN
    ALTER TABLE chat_sessions
      ADD CONSTRAINT uq_chat_sessions_ws_id UNIQUE USING INDEX idx_chat_sessions_ws_id;
  END IF;
END $$;
-- statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_source_chunks_kb_source') THEN
    ALTER TABLE source_chunks
      ADD CONSTRAINT fk_source_chunks_kb_source
      FOREIGN KEY (kb_id, source_id) REFERENCES data_sources(kb_id, id) ON DELETE CASCADE NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_compile_jobs_ws_kb') THEN
    ALTER TABLE compile_jobs
      ADD CONSTRAINT fk_compile_jobs_ws_kb
      FOREIGN KEY (workspace_id, kb_id) REFERENCES knowledge_bases(workspace_id, id) ON DELETE CASCADE NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_kb_runs_ws_kb') THEN
    ALTER TABLE kb_runs
      ADD CONSTRAINT fk_kb_runs_ws_kb
      FOREIGN KEY (workspace_id, kb_id) REFERENCES knowledge_bases(workspace_id, id) ON DELETE CASCADE NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_wiki_sections_ws_kb') THEN
    ALTER TABLE wiki_sections
      ADD CONSTRAINT fk_wiki_sections_ws_kb
      FOREIGN KEY (workspace_id, kb_id) REFERENCES knowledge_bases(workspace_id, id) ON DELETE CASCADE NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_ext_sync_conn_ws_kb') THEN
    ALTER TABLE external_sync_connections
      ADD CONSTRAINT fk_ext_sync_conn_ws_kb
      FOREIGN KEY (workspace_id, kb_id) REFERENCES knowledge_bases(workspace_id, id) ON DELETE CASCADE NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_sync_prov_ops_ws_kb') THEN
    ALTER TABLE sync_provisioning_operations
      ADD CONSTRAINT fk_sync_prov_ops_ws_kb
      FOREIGN KEY (workspace_id, kb_id) REFERENCES knowledge_bases(workspace_id, id) ON DELETE CASCADE NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_sync_run_logs_ws_kb') THEN
    ALTER TABLE sync_run_logs
      ADD CONSTRAINT fk_sync_run_logs_ws_kb
      FOREIGN KEY (workspace_id, kb_id) REFERENCES knowledge_bases(workspace_id, id) ON DELETE CASCADE NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_chat_feedback_ws_session') THEN
    ALTER TABLE chat_feedback
      ADD CONSTRAINT fk_chat_feedback_ws_session
      FOREIGN KEY (workspace_id, session_id) REFERENCES chat_sessions(workspace_id, id) ON DELETE CASCADE NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_kb_proposals_ws_kb') THEN
    ALTER TABLE kb_proposals
      ADD CONSTRAINT fk_kb_proposals_ws_kb
      FOREIGN KEY (workspace_id, kb_id) REFERENCES knowledge_bases(workspace_id, id) ON DELETE CASCADE NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_eval_suites_ws_kb') THEN
    ALTER TABLE eval_suites
      ADD CONSTRAINT fk_eval_suites_ws_kb
      FOREIGN KEY (workspace_id, kb_id) REFERENCES knowledge_bases(workspace_id, id) ON DELETE CASCADE NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_verification_ledgers_ws_kb') THEN
    ALTER TABLE verification_ledgers
      ADD CONSTRAINT fk_verification_ledgers_ws_kb
      FOREIGN KEY (workspace_id, kb_id) REFERENCES knowledge_bases(workspace_id, id) ON DELETE CASCADE NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_kb_faqs_ws_kb') THEN
    ALTER TABLE kb_faqs
      ADD CONSTRAINT fk_kb_faqs_ws_kb
      FOREIGN KEY (workspace_id, kb_id) REFERENCES knowledge_bases(workspace_id, id) ON DELETE CASCADE NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_attested_receipts_ws_kb') THEN
    ALTER TABLE attested_computation_receipts
      ADD CONSTRAINT fk_attested_receipts_ws_kb
      FOREIGN KEY (workspace_id, kb_id) REFERENCES knowledge_bases(workspace_id, id) ON DELETE RESTRICT NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_attested_approvals_ws_kb') THEN
    ALTER TABLE attested_computation_approvals
      ADD CONSTRAINT fk_attested_approvals_ws_kb
      FOREIGN KEY (workspace_id, kb_id) REFERENCES knowledge_bases(workspace_id, id) ON DELETE RESTRICT NOT VALID;
  END IF;
END $$;
-- statement-breakpoint
DO $$
DECLARE
  rec RECORD;
BEGIN
  FOR rec IN
    SELECT c.conname, c.conrelid::regclass AS tbl
    FROM pg_constraint c
    JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE n.nspname = 'public'
      AND NOT c.convalidated
      AND c.contype IN ('c', 'f')
    ORDER BY c.conrelid::regclass::text, c.conname
  LOOP
    EXECUTE format('ALTER TABLE %s VALIDATE CONSTRAINT %I', rec.tbl, rec.conname);
  END LOOP;
END $$;
