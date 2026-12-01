-- ValueOR — READ ONLY post-migration verification (Phase B.6)
-- Run after approved Track A/B(+dependents) apply. No DDL/DML here.

select jsonb_build_object(
  'gate', 'repair_postverify',
  'captured_at_utc', timezone('utc', now()),
  'required_true', jsonb_build_object(
    'web_presence_pages', to_regclass('public.web_presence_pages') is not null,
    'web_chat_widgets', to_regclass('public.web_chat_widgets') is not null,
    'web_chat_visitor_sessions', to_regclass('public.web_chat_visitor_sessions') is not null,
    'web_chat_message_submissions', to_regclass('public.web_chat_message_submissions') is not null,
    'web_chat_rate_limit_buckets', to_regclass('public.web_chat_rate_limit_buckets') is not null,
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
    ),
    'rpc_website_slug_available', exists (
      select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname='website_slug_available'
    ),
    'feature_web_presence_page', exists (
      select 1 from public.feature_definitions where code='web_presence_page'
    ),
    'feature_web_chat_widget', exists (
      select 1 from public.feature_definitions where code='web_chat_widget'
    ),
    'perm_web_presence_view', exists (
      select 1 from public.permissions where code='web_presence.view'
    ),
    'perm_web_presence_manage', exists (
      select 1 from public.permissions where code='web_presence.manage'
    )
  ),
  'history', jsonb_build_object(
    'forward_20261118144500', (
      select jsonb_build_object('present', true, 'name', m.name)
      from supabase_migrations.schema_migrations m
      where m.version = '20261118144500'
    ),
    'forward_missing', not exists (
      select 1 from supabase_migrations.schema_migrations m
      where m.version = '20261118144500'
    ),
    'do_not_require_forged_398_424', true,
    'split_rls_select', exists (
      select 1 from pg_policies
      where schemaname='public' and tablename='catalog_products'
        and policyname='catalog_products_select'
    )
  ),
  'rls_flags', (
    select coalesce(jsonb_object_agg(c.relname, c.relrowsecurity), '{}'::jsonb)
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname in (
        'web_presence_pages',
        'web_chat_widgets',
        'web_chat_visitor_sessions',
        'web_chat_message_submissions',
        'web_chat_rate_limit_buckets'
      )
  ),
  'remote_447_unchanged', (
    select jsonb_build_object('version', m.version, 'name', m.name)
    from supabase_migrations.schema_migrations m
    where m.version::text ~ '^0*447$'
    order by m.version::text desc
    limit 1
  )
) as repair_postverify;

-- Privilege smoke (read-only):
select
  grantee,
  table_schema,
  table_name,
  privilege_type
from information_schema.role_table_grants
where table_schema = 'public'
  and table_name in ('web_presence_pages', 'web_chat_widgets', 'catalog_products')
  and grantee in ('anon', 'authenticated', 'service_role')
order by table_name, grantee, privilege_type;
