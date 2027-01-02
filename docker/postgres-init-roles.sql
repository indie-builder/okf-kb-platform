-- Least-privilege runtime role bootstrap for production PostgreSQL deployments.
-- Run as the migration/owner role after initial schema creation so API and worker
-- containers connect as okf_runtime (DML-only) while db:migrate uses MIGRATION_DATABASE_URL.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'okf_runtime') THEN
    CREATE ROLE okf_runtime LOGIN PASSWORD 'change-me-okf-runtime'
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO okf_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO okf_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO okf_runtime;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO okf_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO okf_runtime;
