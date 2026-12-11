BEGIN;

DO $$
DECLARE
  v494 int;
  v495 int;
  g_anon boolean;
  g_auth boolean;
  g_svc boolean;
  g_pg boolean;
BEGIN
  SELECT count(*) INTO v494 FROM supabase_migrations.schema_migrations WHERE version = '494';
  SELECT count(*) INTO v495 FROM supabase_migrations.schema_migrations WHERE version = '495';
  g_anon := has_schema_privilege('anon', 'internal', 'USAGE');
  g_auth := has_schema_privilege('authenticated', 'internal', 'USAGE');
  g_svc := has_schema_privilege('service_role', 'internal', 'USAGE');
  g_pg := has_schema_privilege('postgres', 'internal', 'USAGE');
  IF v494 <> 1 THEN
    RAISE EXCEPTION 'precondition failed: version 494 count=%', v494;
  END IF;
  IF v495 <> 0 THEN
    RAISE EXCEPTION 'precondition failed: version 495 already exists count=%', v495;
  END IF;
  IF NOT (g_anon AND g_auth AND g_svc AND g_pg) THEN
    RAISE EXCEPTION 'precondition failed: USAGE grants anon=% auth=% svc=% pg=%', g_anon, g_auth, g_svc, g_pg;
  END IF;
END $$;

INSERT INTO supabase_migrations.schema_migrations (version)
VALUES ('495');

SELECT version FROM supabase_migrations.schema_migrations ORDER BY version DESC LIMIT 5;
SELECT count(*)::int AS has_495 FROM supabase_migrations.schema_migrations WHERE version = '495';
SELECT
  has_schema_privilege('anon', 'internal', 'USAGE') AS anon_usage,
  has_schema_privilege('authenticated', 'internal', 'USAGE') AS authenticated_usage,
  has_schema_privilege('service_role', 'internal', 'USAGE') AS service_role_usage,
  has_schema_privilege('postgres', 'internal', 'USAGE') AS postgres_usage;

COMMIT;
