-- ValueOR — READ ONLY migration history probe for Supabase Cloud
-- Paste in SQL Editor: https://supabase.com/dashboard/project/lfbtnskmvibikalsxwsm/sql/new
-- Or: VALUEOR_G1_DATABASE_URL=... node scripts/ops/g1-run-readonly-migration-history.mjs
--
-- Guarantees: SELECT only. No DDL/DML/grants/RLS changes.
-- Share the JSON result only (no connection strings / secrets).

select jsonb_build_object(
  'gate', 'migration_repair_inventory',
  'mode', 'read_only',
  'captured_at_utc', timezone('utc', now()),
  'target_versions', jsonb_build_array(
    '398','399','400','401','402','403','404','405','406',
    '407','408','409','418','419','420','421','422','423','424'
  ),
  -- Exact short-digit match (legacy). Empty here + objects missing ⇒ real hole.
  -- Also report flexible hits in case Cloud stored zero-padded versions.
  'migration_rows', coalesce((
    select jsonb_agg(jsonb_build_object(
      'version', m.version,
      'name', m.name
    ) order by m.version::text)
    from supabase_migrations.schema_migrations m
    where m.version::text in (
      '398','399','400','401','402','403','404','405','406',
      '407','408','409','418','419','420','421','422','423','424'
    )
  ), '[]'::jsonb),
  'migration_rows_flexible', coalesce((
    select jsonb_agg(jsonb_build_object(
      'version', m.version,
      'name', m.name,
      'matched_target', regexp_replace(m.version::text, '^0+', '')
    ) order by lpad(regexp_replace(m.version::text, '[^0-9]', '', 'g'), 16, '0'))
    from supabase_migrations.schema_migrations m
    where m.version::text ~ '^[0-9]+$'
      and regexp_replace(m.version::text, '^0+', '') in (
        '398','399','400','401','402','403','404','405','406',
        '407','408','409','418','419','420','421','422','423','424'
      )
  ), '[]'::jsonb),
  'latest_applied', (
    select jsonb_build_object('version', m.version, 'name', m.name)
    from supabase_migrations.schema_migrations m
    order by m.version desc
    limit 1
  ),
  'latest_applied_numeric', (
    select jsonb_build_object('version', m.version, 'name', m.name)
    from supabase_migrations.schema_migrations m
    where m.version::text ~ '^[0-9]+$'
    order by (m.version::text)::bigint desc
    limit 1
  ),
  'applied_count', (select count(*)::int from supabase_migrations.schema_migrations),
  'objects', jsonb_build_object(
    'web_presence_pages', to_regclass('public.web_presence_pages') is not null,
    'web_chat_widgets', to_regclass('public.web_chat_widgets') is not null,
    'web_chat_visitor_sessions', to_regclass('public.web_chat_visitor_sessions') is not null,
    'web_chat_message_submissions', to_regclass('public.web_chat_message_submissions') is not null,
    'web_chat_rate_limit_buckets', to_regclass('public.web_chat_rate_limit_buckets') is not null,
    'catalog_products', to_regclass('public.catalog_products') is not null,
    'catalog_price_tax_mode', exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'catalog_products' and column_name = 'price_tax_mode'
    ),
    'catalog_tax_percent', exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'catalog_products' and column_name = 'tax_percent'
    ),
    'catalog_aliases', exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'catalog_products' and column_name = 'aliases'
    ),
    'web_presence_pages_gallery', exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'web_presence_pages' and column_name = 'gallery'
    ),
    'web_presence_pages_content', exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'web_presence_pages' and column_name = 'content'
    ),
    'rpc_website_public_resolve', exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'website_public_resolve'
    ),
    'rpc_website_public_products', exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'website_public_products'
    ),
    'rpc_website_slug_available', exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'website_slug_available'
    ),
    'feature_web_presence_page', exists (
      select 1 from public.feature_definitions where code = 'web_presence_page'
    ),
    'feature_web_chat_widget', exists (
      select 1 from public.feature_definitions where code = 'web_chat_widget'
    ),
    'perm_web_presence_view', exists (
      select 1 from public.permissions where code = 'web_presence.view'
    ),
    'perm_web_presence_manage', exists (
      select 1 from public.permissions where code = 'web_presence.manage'
    )
  )
) as migration_repair_inventory;
