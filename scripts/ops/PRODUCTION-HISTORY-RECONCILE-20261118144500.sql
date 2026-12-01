-- ValueOR — Migration history reconcile AFTER successful SQL Editor apply
-- Project: lfbtnskmvibikalsxwsm
-- Records ONLY version 20261118144500. Does NOT touch 447. Does NOT forge 398–424.
--
-- Run ONLY after the forward SQL file applied successfully (same session or next).
-- Do NOT run this before the repair SQL succeeds.
-- Do NOT run supabase migration repair / db push --include-all.

BEGIN;

-- Guard: remote tip 447 must remain whatsapp_connection_lifecycle
DO $$
DECLARE
  v_name text;
BEGIN
  SELECT m.name INTO v_name
  FROM supabase_migrations.schema_migrations m
  WHERE m.version::text ~ '^0*447$'
  ORDER BY m.version::text DESC
  LIMIT 1;

  IF v_name IS DISTINCT FROM 'whatsapp_connection_lifecycle' THEN
    RAISE EXCEPTION
      'ABORT history reconcile: expected 447 name whatsapp_connection_lifecycle, got %',
      coalesce(v_name, '<missing>');
  END IF;
END $$;

-- Guard: do not overwrite an unexpected existing forward row
DO $$
DECLARE
  v_name text;
BEGIN
  SELECT m.name INTO v_name
  FROM supabase_migrations.schema_migrations m
  WHERE m.version = '20261118144500';

  IF v_name IS NOT NULL AND v_name IS DISTINCT FROM 'valueor_website_catalog_cloud_repair' THEN
    RAISE EXCEPTION
      'ABORT history reconcile: 20261118144500 already exists with unexpected name %',
      v_name;
  END IF;
END $$;

INSERT INTO supabase_migrations.schema_migrations AS m (version, name, statements)
VALUES (
  '20261118144500',
  'valueor_website_catalog_cloud_repair',
  ARRAY[
    'Applied via SQL Editor single-file from supabase/migrations/20261118144500_valueor_website_catalog_cloud_repair.sql',
    'SHA256 e0fbfcf879e3abd7bcf646ae2affe55e6b330dd91683b5577b3f685bcd568799',
    'Inlines 398-409,416,420,422,424. Excludes 410/418/419/421/423/434/447. No historical version forge.'
  ]
)
ON CONFLICT (version) DO UPDATE
SET
  name = EXCLUDED.name,
  statements = EXCLUDED.statements
WHERE m.name IS NOT DISTINCT FROM 'valueor_website_catalog_cloud_repair'
   OR m.name IS NULL;

-- Prove 447 untouched and forward row present
SELECT jsonb_build_object(
  'history_reconcile', '20261118144500',
  'forward', (
    SELECT jsonb_build_object('version', version, 'name', name)
    FROM supabase_migrations.schema_migrations
    WHERE version = '20261118144500'
  ),
  'remote_447', (
    SELECT jsonb_build_object('version', version, 'name', name)
    FROM supabase_migrations.schema_migrations
    WHERE version::text ~ '^0*447$'
    ORDER BY version::text DESC
    LIMIT 1
  ),
  'forged_398_424_absent_ok', NOT EXISTS (
    SELECT 1
    FROM supabase_migrations.schema_migrations m
    WHERE m.version IN (
      '398','399','400','401','402','403','404','405','406','407','408','409',
      '416','420','422','424'
    )
  )
) AS history_reconcile_result;

COMMIT;
