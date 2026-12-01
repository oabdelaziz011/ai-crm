-- ValueOR — READ ONLY preflight before production schema repair (Phase B.6)
-- Run AFTER backup evidence is recorded. Do NOT apply migrations from this file.
-- Project: lfbtnskmvibikalsxwsm
-- Stop if backup_id/UTC missing from the approval message.
-- Stop on history↔ object mismatch (recorded but objects false, or objects true but unrecorded).

select jsonb_build_object(
  'gate', 'repair_preflight',
  'captured_at_utc', timezone('utc', now()),
  'db', current_database(),
  'remote_447', (
    select jsonb_build_object('version', m.version, 'name', m.name)
    from supabase_migrations.schema_migrations m
    where m.version::text ~ '^0*447$'
    limit 1
  ),
  'migration_targets', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'version', v.version,
      'recorded_exact', exists (
        select 1 from supabase_migrations.schema_migrations m where m.version::text = v.version
      ),
      'recorded_flexible', exists (
        select 1 from supabase_migrations.schema_migrations m
        where m.version::text ~ '^[0-9]+$'
          and regexp_replace(m.version::text, '^0+', '') = v.version
      )
    ) order by v.version), '[]'::jsonb)
    from (
      values
        ('398'),('399'),('400'),('401'),('402'),('403'),('404'),('405'),('406'),
        ('407'),('408'),('409'),('410'),
        ('418'),('419'),('420'),('422'),('424'),
        ('434')
    ) as v(version)
  ),
  'blocking_objects', jsonb_build_object(
    'web_presence_pages', to_regclass('public.web_presence_pages') is not null,
    'web_chat_widgets', to_regclass('public.web_chat_widgets') is not null,
    'catalog_price_tax_mode', exists (
      select 1 from information_schema.columns
      where table_schema='public' and table_name='catalog_products' and column_name='price_tax_mode'
    ),
    'catalog_tax_percent', exists (
      select 1 from information_schema.columns
      where table_schema='public' and table_name='catalog_products' and column_name='tax_percent'
    ),
    'catalog_aliases', exists (
      select 1 from information_schema.columns
      where table_schema='public' and table_name='catalog_products' and column_name='aliases'
    ),
    'rpc_website_public_resolve', exists (
      select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname='website_public_resolve'
    ),
    'rpc_website_public_products', exists (
      select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname='website_public_products'
    )
  ),
  'latest_applied_numeric', (
    select jsonb_build_object('version', m.version, 'name', m.name)
    from supabase_migrations.schema_migrations m
    where m.version::text ~ '^[0-9]+$'
    order by (m.version::text)::bigint desc
    limit 1
  ),
  'go_no_go_rules', jsonb_build_array(
    'Require backup ID+UTC or offsite dump SHA256+UTC in the approval message.',
    'Apply only versions with recorded_flexible=false.',
    'Never hand-write schema_migrations rows.',
    'Never re-apply version 447 (remote name whatsapp_connection_lifecycle).',
    'If recorded_flexible=true but matching blocking_objects is false → STOP (history/object mismatch).',
    'If blocking_objects true but recorded_flexible=false → STOP and reconcile before recording.'
  )
) as repair_preflight;
