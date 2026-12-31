DO $$
DECLARE
  relation_name text;
  field_name text;
BEGIN
  FOR relation_name, field_name IN VALUES
    ('api_keys', 'scopes_json'),
    ('api_keys', 'allowed_kb_ids_json'),
    ('audit_logs', 'metadata_json'),
    ('chat_feedback', 'tags_json'),
    ('chat_messages', 'parts_json'),
    ('chat_messages', 'citations_json'),
    ('chat_sessions', 'kb_ids_json'),
    ('compile_job_options', 'options_json'),
    ('data_sources', 'config_json'),
    ('data_sources', 'metadata_json'),
    ('external_sync_connections', 'last_sync_cursor_json'),
    ('external_sync_connections', 'last_sync_summary_json'),
    ('kb_proposals', 'lint_warnings_json'),
    ('kb_proposals', 'claim_ops_json'),
    ('kb_proposals', 'preflight_summary_json'),
    ('kb_runs', 'initial_provenance_json'),
    ('kb_runs', 'plan_json'),
    ('kb_runs', 'completed_pages_json'),
    ('knowledge_bases', 'qa_config_json'),
    ('page_claims', 'claims_json'),
    ('source_chunks', 'metadata_json'),
    ('wiki_sections', 'source_paths')
  LOOP
    EXECUTE format(
      $sql$UPDATE %1$I SET %2$I = (%2$I #>> '{}')::jsonb
           WHERE jsonb_typeof(%2$I) = 'string'
             AND left(%2$I #>> '{}', 1) IN ('[', '{')$sql$,
      relation_name, field_name
    );
  END LOOP;
END $$;
