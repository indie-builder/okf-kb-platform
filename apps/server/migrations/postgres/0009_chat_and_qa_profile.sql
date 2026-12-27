ALTER TABLE knowledge_bases ADD COLUMN IF NOT EXISTS qa_config_json JSONB;

CREATE TABLE IF NOT EXISTS chat_sessions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  actor_key_id TEXT,
  actor_user_id TEXT,
  title TEXT NOT NULL,
  kb_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  active_profile TEXT NOT NULL DEFAULT 'cross-kb',
  pinned BOOLEAN NOT NULL DEFAULT FALSE,
  share_token TEXT UNIQUE,
  share_expires_at TEXT,
  message_count INTEGER NOT NULL DEFAULT 0,
  last_message_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_sessions_ws_pinned_last
  ON chat_sessions(workspace_id, pinned DESC, last_message_at DESC, updated_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_sessions_share_token
  ON chat_sessions(share_token)
  WHERE share_token IS NOT NULL;

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  parent_message_id TEXT,
  role TEXT NOT NULL,
  parts_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  plain_text TEXT NOT NULL DEFAULT '',
  mode TEXT,
  profile_used TEXT,
  citations_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  input_tokens INTEGER,
  output_tokens INTEGER,
  latency_ms DOUBLE PRECISION,
  ttft_ms DOUBLE PRECISION,
  aborted BOOLEAN NOT NULL DEFAULT FALSE,
  trace_id TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_session_created
  ON chat_messages(session_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_chat_messages_session_parent
  ON chat_messages(session_id, parent_message_id);

CREATE TABLE IF NOT EXISTS chat_feedback (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  actor_key_id TEXT,
  actor_user_id TEXT,
  rating TEXT NOT NULL,
  tags_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  comment TEXT,
  target_kb_id TEXT,
  target_page TEXT,
  governance_status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_feedback_ws_created
  ON chat_feedback(workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_chat_feedback_kb_status
  ON chat_feedback(target_kb_id, governance_status);

CREATE INDEX IF NOT EXISTS idx_chat_feedback_message
  ON chat_feedback(message_id);
