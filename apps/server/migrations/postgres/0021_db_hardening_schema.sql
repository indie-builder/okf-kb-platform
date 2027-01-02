ALTER TABLE chat_sessions ADD COLUMN IF NOT EXISTS share_token_hash TEXT;
DROP INDEX IF EXISTS idx_chat_sessions_share_token;
ALTER TABLE chat_sessions DROP COLUMN IF EXISTS share_token;

ALTER TABLE compile_jobs
  ADD COLUMN IF NOT EXISTS claim_token TEXT,
  ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS max_attempts INTEGER NOT NULL DEFAULT 3;

DELETE FROM chat_feedback
WHERE actor_user_id IS NOT NULL
  AND id IN (
    SELECT id FROM (
      SELECT id,
             ROW_NUMBER() OVER (
               PARTITION BY message_id, actor_user_id
               ORDER BY updated_at DESC, id DESC
             ) AS rn
      FROM chat_feedback
      WHERE actor_user_id IS NOT NULL
    ) d
    WHERE d.rn > 1
  );

DELETE FROM chat_feedback
WHERE actor_user_id IS NULL
  AND actor_key_id IS NOT NULL
  AND id IN (
    SELECT id FROM (
      SELECT id,
             ROW_NUMBER() OVER (
               PARTITION BY message_id, actor_key_id
               ORDER BY updated_at DESC, id DESC
             ) AS rn
      FROM chat_feedback
      WHERE actor_user_id IS NULL AND actor_key_id IS NOT NULL
    ) d
    WHERE d.rn > 1
  );

UPDATE verification_ledgers
SET status = 'blocked'
WHERE status = 'open'
  AND id IN (
    SELECT id FROM (
      SELECT id,
             ROW_NUMBER() OVER (
               PARTITION BY kb_id, task_key
               ORDER BY updated_at DESC, id DESC
             ) AS rn
      FROM verification_ledgers
      WHERE status = 'open'
    ) d
    WHERE d.rn > 1
  );

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'kb_faqs'
      AND column_name = 'similar_questions_json' AND data_type = 'text'
  ) THEN
    ALTER TABLE kb_faqs
      ALTER COLUMN similar_questions_json DROP DEFAULT,
      ALTER COLUMN similar_questions_json TYPE JSONB USING similar_questions_json::jsonb,
      ALTER COLUMN similar_questions_json SET DEFAULT '[]'::jsonb;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'kb_faqs'
      AND column_name = 'tags_json' AND data_type = 'text'
  ) THEN
    ALTER TABLE kb_faqs
      ALTER COLUMN tags_json DROP DEFAULT,
      ALTER COLUMN tags_json TYPE JSONB USING tags_json::jsonb,
      ALTER COLUMN tags_json SET DEFAULT '[]'::jsonb;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'usage_events'
      AND column_name = 'metadata_json' AND data_type = 'text'
  ) THEN
    ALTER TABLE usage_events
      ALTER COLUMN metadata_json DROP DEFAULT,
      ALTER COLUMN metadata_json TYPE JSONB USING metadata_json::jsonb,
      ALTER COLUMN metadata_json SET DEFAULT '{}'::jsonb;
  END IF;
END $$;

DO $$
DECLARE
  fk_rec RECORD;
BEGIN
  FOR fk_rec IN
    SELECT c.conname, c.conrelid::regclass AS tbl
    FROM pg_constraint c
    WHERE c.contype = 'f'
      AND c.conrelid IN ('audit_logs'::regclass, 'usage_events'::regclass)
      AND c.confrelid = 'workspaces'::regclass
      AND c.confdeltype = 'c'
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', fk_rec.tbl, fk_rec.conname);
  END LOOP;

  FOR fk_rec IN
    SELECT c.conname, c.conrelid::regclass AS tbl, c.confrelid::regclass AS ref_tbl,
           array_agg(a.attname ORDER BY u.ord) AS cols
    FROM pg_constraint c
    JOIN LATERAL unnest(c.conkey) WITH ORDINALITY AS u(attnum, ord) ON true
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = u.attnum
    WHERE c.contype = 'f'
      AND c.conrelid IN (
        'attested_computation_receipts'::regclass,
        'attested_computation_approvals'::regclass
      )
      AND c.confdeltype = 'c'
    GROUP BY c.conname, c.conrelid, c.confrelid
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', fk_rec.tbl, fk_rec.conname);
    EXECUTE format(
      'ALTER TABLE %s ADD CONSTRAINT %I FOREIGN KEY (%s) REFERENCES %s(id) ON DELETE RESTRICT NOT VALID',
      fk_rec.tbl,
      fk_rec.conname,
      array_to_string(fk_rec.cols, ', '),
      fk_rec.ref_tbl
    );
  END LOOP;
END $$;

CREATE TABLE IF NOT EXISTS idempotency_keys (
  scope TEXT NOT NULL,
  path TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  status INTEGER,
  content_type TEXT,
  response_body TEXT,
  locked_until TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, path, idempotency_key)
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_wiki_sections_workspace_id') THEN
    ALTER TABLE wiki_sections
      ADD CONSTRAINT fk_wiki_sections_workspace_id
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_users_system_role') THEN
    ALTER TABLE users ADD CONSTRAINT chk_users_system_role
      CHECK (system_role IN ('platform_admin', 'user')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_users_status') THEN
    ALTER TABLE users ADD CONSTRAINT chk_users_status
      CHECK (status IN ('active', 'disabled')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_users_email_lower') THEN
    ALTER TABLE users ADD CONSTRAINT chk_users_email_lower
      CHECK (btrim(email, E' \t\r\n') <> '' AND email = lower(email)) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_users_name_nonblank') THEN
    ALTER TABLE users ADD CONSTRAINT chk_users_name_nonblank
      CHECK (btrim(name, E' \t\r\n') <> '') NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_workspaces_name_slug') THEN
    ALTER TABLE workspaces ADD CONSTRAINT chk_workspaces_name_slug
      CHECK (btrim(name, E' \t\r\n') <> '' AND btrim(slug, E' \t\r\n') <> '') NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_sessions_client_type') THEN
    ALTER TABLE sessions ADD CONSTRAINT chk_sessions_client_type
      CHECK (client_type IN ('web', 'cli')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_workspace_members_role') THEN
    ALTER TABLE workspace_members ADD CONSTRAINT chk_workspace_members_role
      CHECK (role IN ('owner', 'admin', 'editor', 'viewer')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_workspace_invitations_role') THEN
    ALTER TABLE workspace_invitations ADD CONSTRAINT chk_workspace_invitations_role
      CHECK (role IN ('admin', 'editor', 'viewer')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_api_keys_role') THEN
    ALTER TABLE api_keys ADD CONSTRAINT chk_api_keys_role
      CHECK (role IN ('owner', 'admin', 'editor', 'viewer')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_knowledge_bases_mode_count') THEN
    ALTER TABLE knowledge_bases ADD CONSTRAINT chk_knowledge_bases_mode_count
      CHECK (mode IN ('docs', 'code', 'hybrid') AND page_count >= 0 AND btrim(name, E' \t\r\n') <> '') NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_data_sources_status_type') THEN
    ALTER TABLE data_sources ADD CONSTRAINT chk_data_sources_status_type
      CHECK (type IN ('upload', 'git', 'url', 'feishu', 'notion') AND status IN ('pending', 'syncing', 'ready', 'error')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_compile_jobs_invariants') THEN
    ALTER TABLE compile_jobs ADD CONSTRAINT chk_compile_jobs_invariants
      CHECK (
        type IN ('compile', 'sync', 'verify')
        AND status IN ('pending', 'running', 'planning', 'generating', 'finalizing', 'complete', 'failed', 'canceled')
        AND progress >= 0 AND progress <= 100
        AND attempts >= 0 AND max_attempts >= 1
      ) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_chat_feedback_invariants') THEN
    ALTER TABLE chat_feedback ADD CONSTRAINT chk_chat_feedback_invariants
      CHECK (rating IN ('up', 'down') AND governance_status IN ('open', 'triaged', 'resolved')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_chat_sessions_count') THEN
    ALTER TABLE chat_sessions ADD CONSTRAINT chk_chat_sessions_count
      CHECK (message_count >= 0 AND active_profile IN ('code', 'docs', 'cross-kb')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_kb_proposals_status') THEN
    ALTER TABLE kb_proposals ADD CONSTRAINT chk_kb_proposals_status
      CHECK (status IN ('open', 'approved', 'rejected', 'superseded')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_ext_sync_conn_invariants') THEN
    ALTER TABLE external_sync_connections ADD CONSTRAINT chk_ext_sync_conn_invariants
      CHECK (
        status IN ('active', 'paused', 'error')
        AND sync_mode IN ('incremental', 'full')
        AND pending_resync_seq >= 0
      ) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_sync_prov_ops_invariants') THEN
    ALTER TABLE sync_provisioning_operations ADD CONSTRAINT chk_sync_prov_ops_invariants
      CHECK (
        status IN ('queued', 'syncing', 'compiling', 'generating_scenarios', 'completed', 'partial', 'failed')
        AND generated_domain_count >= 0
        AND generated_scenario_count >= 0
        AND proposal_count >= 0
      ) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_sync_run_logs_invariants') THEN
    ALTER TABLE sync_run_logs ADD CONSTRAINT chk_sync_run_logs_invariants
      CHECK (
        status IN ('running', 'success', 'partial', 'failed', 'canceled')
        AND trigger IN ('manual', 'schedule', 'webhook')
        AND sync_mode IN ('incremental', 'full')
        AND items_added >= 0 AND items_updated >= 0 AND items_deleted >= 0 AND items_skipped >= 0
        AND drift_issue_count >= 0
      ) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_verification_ledgers_status') THEN
    ALTER TABLE verification_ledgers ADD CONSTRAINT chk_verification_ledgers_status
      CHECK (status IN ('open', 'verified', 'blocked', 'gap_reported')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_kb_faqs_invariants') THEN
    ALTER TABLE kb_faqs ADD CONSTRAINT chk_kb_faqs_invariants
      CHECK (hit_count >= 0 AND btrim(question, E' \t\r\n') <> '' AND btrim(answer, E' \t\r\n') <> '') NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_usage_events_invariants') THEN
    ALTER TABLE usage_events ADD CONSTRAINT chk_usage_events_invariants
      CHECK (kind IN ('compile', 'qa') AND input_tokens >= 0 AND output_tokens >= 0 AND total_tokens >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_attested_receipts_status') THEN
    ALTER TABLE attested_computation_receipts ADD CONSTRAINT chk_attested_receipts_status
      CHECK (status IN ('succeeded', 'failed')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_eval_suites_kind') THEN
    ALTER TABLE eval_suites ADD CONSTRAINT chk_eval_suites_kind
      CHECK (kind IN ('routing', 'benchmark', 'both')) NOT VALID;
  END IF;
END $$;
