CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  avatar_url TEXT,
  password_hash TEXT,
  system_role TEXT NOT NULL DEFAULT 'user',
  status TEXT NOT NULL DEFAULT 'active',
  last_login_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  client_type TEXT NOT NULL DEFAULT 'web',
  user_agent TEXT,
  ip_address TEXT,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_revoked
  ON sessions(user_id, revoked_at);

CREATE INDEX IF NOT EXISTS idx_sessions_expires_at
  ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS workspace_invitations (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  invited_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_workspace_invitations_ws_email
  ON workspace_invitations(workspace_id, email);

CREATE INDEX IF NOT EXISTS idx_workspace_invitations_expires_at
  ON workspace_invitations(expires_at);

INSERT OR IGNORE INTO users (
  id, email, name, avatar_url, password_hash, system_role, status, last_login_at, created_at, updated_at
)
SELECT
  user_id,
  LOWER(email),
  COALESCE(NULLIF(name, ''), LOWER(email)),
  NULL,
  NULL,
  CASE WHEN user_id = 'user-default-owner' THEN 'platform_admin' ELSE 'user' END,
  'active',
  NULL,
  created_at,
  updated_at
FROM (
  SELECT
    user_id,
    email,
    name,
    created_at,
    updated_at,
    ROW_NUMBER() OVER (
      PARTITION BY LOWER(email)
      ORDER BY
        CASE WHEN user_id = 'user-default-owner' THEN 0 ELSE 1 END ASC,
        created_at ASC,
        id ASC
    ) AS rn
  FROM workspace_members
)
WHERE rn = 1;

UPDATE workspace_members
SET
  email = LOWER(email),
  user_id = COALESCE(
    (SELECT u.id FROM users u WHERE u.email = LOWER(workspace_members.email) LIMIT 1),
    workspace_members.user_id
  )
WHERE user_id NOT IN (SELECT id FROM users) OR email <> LOWER(email);

DELETE FROM workspace_members
WHERE id NOT IN (
  SELECT id FROM (
    SELECT
      id,
      ROW_NUMBER() OVER (
        PARTITION BY workspace_id, user_id
        ORDER BY
          CASE role
            WHEN 'owner' THEN 4
            WHEN 'admin' THEN 3
            WHEN 'editor' THEN 2
            ELSE 1
          END DESC,
          created_at ASC,
          id ASC
      ) AS rn
    FROM workspace_members
  )
  WHERE rn = 1
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_workspace_members_ws_user
  ON workspace_members(workspace_id, user_id);

CREATE INDEX IF NOT EXISTS idx_workspace_members_user
  ON workspace_members(user_id);

ALTER TABLE api_keys ADD COLUMN created_by_user_id TEXT;
ALTER TABLE api_keys ADD COLUMN allowed_kb_ids_json TEXT;

ALTER TABLE audit_logs ADD COLUMN actor_user_id TEXT;
ALTER TABLE audit_logs ADD COLUMN actor_email TEXT;
ALTER TABLE audit_logs ADD COLUMN auth_type TEXT NOT NULL DEFAULT 'api_key';

CREATE INDEX IF NOT EXISTS idx_audit_logs_ws_actor_user
  ON audit_logs(workspace_id, actor_user_id);
