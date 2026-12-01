-- =============================================================================
-- READ ONLY — DO NOT RUN ANY PRODUCTION MIGRATION FROM THIS FILE
-- ValueOR Production Repair Diagnostics
-- Project: lfbtnskmvibikalsxwsm
-- Paste in Supabase SQL Editor. SELECT / metadata only.
-- No DDL. No DML. No CREATE/ALTER/DROP/INSERT/UPDATE/DELETE/TRUNCATE.
--
-- Safety: never reference optional relations as static FROM/JOIN targets inside
-- CASE/WHERE branches — PostgreSQL still binds them at plan time (42P01).
-- Optional tables/functions are probed via pg_catalog / to_regclass / pg_proc.
-- Exact counts that require scanning a maybe-missing table are omitted.
-- pg_stat_user_tables.n_live_tup is labeled approximate when used.
-- =============================================================================

-- ── 1. Migration history band + tip ──────────────────────────────────────────
select jsonb_build_object(
  'gate', 'diag_migration_history',
  'captured_at_utc', timezone('utc', now()),
  'applied_count', (select count(*)::int from supabase_migrations.schema_migrations),
  'tip', (
    select jsonb_build_object('version', m.version, 'name', m.name)
    from supabase_migrations.schema_migrations m
    where m.version::text ~ '^[0-9]+$'
    order by (m.version::text)::bigint desc
    limit 1
  ),
  'v447', (
    select coalesce(jsonb_agg(jsonb_build_object('version', m.version, 'name', m.name)), '[]'::jsonb)
    from supabase_migrations.schema_migrations m
    where m.version::text ~ '^0*447$'
  ),
  'targets', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'version', v.version,
      'recorded', exists (
        select 1 from supabase_migrations.schema_migrations m
        where m.version::text ~ '^[0-9]+$'
          and regexp_replace(m.version::text, '^0+', '') = v.version
      )
    ) order by v.version), '[]'::jsonb)
    from (
      values
        ('398'),('399'),('400'),('401'),('402'),('403'),('404'),('405'),('406'),
        ('407'),('408'),('409'),('410'),
        ('416'),('418'),('419'),('420'),('421'),('422'),('423'),('424'),
        ('434'),('447')
    ) as v(version)
  )
) as diag_migration_history;

-- ── 2. Effects of migration 416 (policies / enforce function / trigger) ──────
select jsonb_build_object(
  'gate', 'diag_416_effects',
  'catalog_products_status', case
    when to_regclass('public.catalog_products') is null then 'MISSING'
    else 'EXISTS'
  end,
  'catalog_products_policies', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'policy', p.polname,
      'cmd', p.polcmd,
      'roles', p.polroles::text
    ) order by p.polname), '[]'::jsonb)
    from pg_policy p
    join pg_class c on c.oid = p.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'catalog_products'
  ),
  'has_split_select_policy', exists (
    select 1 from pg_policy p
    join pg_class c on c.oid = p.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'catalog_products'
      and p.polname = 'catalog_products_select'
  ),
  'has_legacy_tenant_policy', exists (
    select 1 from pg_policy p
    join pg_class c on c.oid = p.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'catalog_products'
      and p.polname = 'catalog_products_tenant'
  ),
  'enforce_fn_status', case
    when exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'catalog_products_enforce_sensitive_update'
    ) then 'EXISTS' else 'MISSING'
  end,
  'enforce_fn_mentions_price_tax_mode', exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'catalog_products_enforce_sensitive_update'
      and pg_get_functiondef(p.oid) ilike '%price_tax_mode%'
  ),
  'enforce_trigger_present', exists (
    select 1 from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'catalog_products'
      and t.tgname = 'catalog_products_enforce_sensitive_update'
      and not t.tgisinternal
  ),
  'product_categories_has_split_select', exists (
    select 1 from pg_policy p
    join pg_class c on c.oid = p.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'product_categories'
      and p.polname = 'product_categories_select'
  )
) as diag_416_effects;

-- ── 3. Storage bucket company-branding + related policies ────────────────────
select jsonb_build_object(
  'gate', 'diag_company_branding_bucket',
  'storage_buckets_status', case
    when to_regclass('storage.buckets') is null then 'MISSING'
    else 'EXISTS'
  end,
  'storage_objects_status', case
    when to_regclass('storage.objects') is null then 'MISSING'
    else 'EXISTS'
  end,
  'bucket', (
    select jsonb_build_object(
      'id', b.id,
      'public', b.public,
      'file_size_limit', b.file_size_limit,
      'allowed_mime_types', to_jsonb(b.allowed_mime_types)
    )
    from storage.buckets b
    where b.id = 'company-branding'
  ),
  'bucket_status', case
    when exists (select 1 from storage.buckets b where b.id = 'company-branding')
      then 'EXISTS' else 'MISSING'
  end,
  'object_count_exact', (
    select count(*)::int
    from storage.objects o
    where o.bucket_id = 'company-branding'
  ),
  'policies', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'policy', p.polname,
      'cmd', p.polcmd
    ) order by p.polname), '[]'::jsonb)
    from pg_policy p
    join pg_class c on c.oid = p.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'storage' and c.relname = 'objects'
      and (
        p.polname ilike '%company_branding%'
        or p.polname ilike '%website_gallery%'
      )
  ),
  'gallery_insert_policy', exists (
    select 1 from pg_policy p
    join pg_class c on c.oid = p.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'storage' and c.relname = 'objects'
      and p.polname = 'company_branding_website_gallery_insert'
  )
) as diag_company_branding_bucket;

-- ── 4. Fail-closed prerequisites (398 / 399 / 403) ───────────────────────────
-- Do NOT call optional RPCs/helpers by name: missing functions fail at parse time.
select jsonb_build_object(
  'gate', 'diag_fail_closed_prereqs',
  'feature_definitions_status', case
    when to_regclass('public.feature_definitions') is null then 'MISSING' else 'EXISTS'
  end,
  'permissions_status', case
    when to_regclass('public.permissions') is null then 'MISSING' else 'EXISTS'
  end,
  'communication_channels_status', case
    when to_regclass('public.communication_channels') is null then 'MISSING' else 'EXISTS'
  end,
  'feature_web_presence_page', case
    when to_regclass('public.feature_definitions') is null then 'UNKNOWN'
    when exists (select 1 from public.feature_definitions where code = 'web_presence_page') then 'EXISTS'
    else 'MISSING'
  end,
  'feature_web_chat_widget', case
    when to_regclass('public.feature_definitions') is null then 'UNKNOWN'
    when exists (select 1 from public.feature_definitions where code = 'web_chat_widget') then 'EXISTS'
    else 'MISSING'
  end,
  'perm_web_presence_view', case
    when to_regclass('public.permissions') is null then 'UNKNOWN'
    when exists (select 1 from public.permissions where code = 'web_presence.view') then 'EXISTS'
    else 'MISSING'
  end,
  'perm_web_presence_manage', case
    when to_regclass('public.permissions') is null then 'UNKNOWN'
    when exists (select 1 from public.permissions where code = 'web_presence.manage') then 'EXISTS'
    else 'MISSING'
  end,
  'web_chat_catalog_active', case
    when to_regclass('public.communication_channels') is null then 'UNKNOWN'
    when exists (
      select 1 from public.communication_channels
      where key = 'web_chat' and is_active = true
    ) then 'EXISTS'
    else 'MISSING'
  end,
  'resolve_channel_commercial_feature_code_fn', case
    when exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'internal' and p.proname = 'resolve_channel_commercial_feature_code'
    ) then 'EXISTS' else 'MISSING'
  end,
  'is_noncommercial_channel_catalog_key_fn', case
    when exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'internal' and p.proname = 'is_noncommercial_channel_catalog_key'
    ) then 'EXISTS' else 'MISSING'
  end,
  'web_chat_commercial_resolved', 'UNKNOWN',
  'web_chat_is_noncommercial', 'UNKNOWN',
  'fn_value_note', 'Function return values not invoked here (parse-safe). EXISTS/MISSING from pg_proc only.',
  'web_presence_pages_status', case
    when to_regclass('public.web_presence_pages') is null then 'MISSING' else 'EXISTS'
  end,
  'web_chat_widgets_status', case
    when to_regclass('public.web_chat_widgets') is null then 'MISSING' else 'EXISTS'
  end,
  'web_chat_visitor_sessions_status', case
    when to_regclass('public.web_chat_visitor_sessions') is null then 'MISSING' else 'EXISTS'
  end,
  'anon_select_web_presence_pages', case
    when to_regclass('public.web_presence_pages') is null then 'UNKNOWN'
    else case when has_table_privilege('anon', 'public.web_presence_pages', 'select')
      then 'EXISTS' else 'MISSING' end
  end,
  'anon_select_web_chat_widgets', case
    when to_regclass('public.web_chat_widgets') is null then 'UNKNOWN'
    else case when has_table_privilege('anon', 'public.web_chat_widgets', 'select')
      then 'EXISTS' else 'MISSING' end
  end,
  'anon_select_web_chat_visitor_sessions', case
    when to_regclass('public.web_chat_visitor_sessions') is null then 'UNKNOWN'
    else case when has_table_privilege('anon', 'public.web_chat_visitor_sessions', 'select')
      then 'EXISTS' else 'MISSING' end
  end,
  'website_public_resolve_fn', case
    when exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'website_public_resolve'
    ) then 'EXISTS' else 'MISSING'
  end,
  'website_published_context_fn', case
    when exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'internal' and p.proname = 'website_published_context'
    ) then 'EXISTS' else 'MISSING'
  end,
  'anon_exec_website_public_resolve', case
    when not exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'website_public_resolve'
    ) then 'UNKNOWN'
    else case when has_function_privilege('anon', 'public.website_public_resolve(text)', 'execute')
      then 'EXISTS' else 'MISSING' end
  end,
  'anon_exec_website_published_context', case
    when not exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'internal' and p.proname = 'website_published_context'
    ) then 'UNKNOWN'
    else case when has_function_privilege('anon', 'internal.website_published_context(text)', 'execute')
      then 'EXISTS' else 'MISSING' end
  end,
  'auth_exec_website_published_context', case
    when not exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'internal' and p.proname = 'website_published_context'
    ) then 'UNKNOWN'
    else case when has_function_privilege('authenticated', 'internal.website_published_context(text)', 'execute')
      then 'EXISTS' else 'MISSING' end
  end
) as diag_fail_closed_prereqs;

-- ── 5. Website / web chat objects (catalog-only probes) ──────────────────────
select jsonb_build_object(
  'gate', 'diag_website_objects',
  'tables', jsonb_build_object(
    'web_presence_pages', case when to_regclass('public.web_presence_pages') is null then 'MISSING' else 'EXISTS' end,
    'web_chat_widgets', case when to_regclass('public.web_chat_widgets') is null then 'MISSING' else 'EXISTS' end,
    'web_chat_visitor_sessions', case when to_regclass('public.web_chat_visitor_sessions') is null then 'MISSING' else 'EXISTS' end,
    'web_chat_message_submissions', case when to_regclass('public.web_chat_message_submissions') is null then 'MISSING' else 'EXISTS' end,
    'web_chat_rate_limit_buckets', case when to_regclass('public.web_chat_rate_limit_buckets') is null then 'MISSING' else 'EXISTS' end
  ),
  'columns', jsonb_build_object(
    'gallery', case
      when to_regclass('public.web_presence_pages') is null then 'UNKNOWN'
      when exists (
        select 1 from information_schema.columns
        where table_schema='public' and table_name='web_presence_pages' and column_name='gallery'
      ) then 'EXISTS' else 'MISSING'
    end,
    'content', case
      when to_regclass('public.web_presence_pages') is null then 'UNKNOWN'
      when exists (
        select 1 from information_schema.columns
        where table_schema='public' and table_name='web_presence_pages' and column_name='content'
      ) then 'EXISTS' else 'MISSING'
    end
  ),
  'rpcs', jsonb_build_object(
    'website_public_resolve', case when exists (
      select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname='website_public_resolve'
    ) then 'EXISTS' else 'MISSING' end,
    'website_public_products', case when exists (
      select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname='website_public_products'
    ) then 'EXISTS' else 'MISSING' end,
    'website_slug_available', case when exists (
      select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname='website_slug_available'
    ) then 'EXISTS' else 'MISSING' end,
    'website_booking_catalog', case when exists (
      select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname='website_booking_catalog'
    ) then 'EXISTS' else 'MISSING' end,
    'website_service_pricing', case when exists (
      select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname='website_service_pricing'
    ) then 'EXISTS' else 'MISSING' end
  )
) as diag_website_objects;

-- ── 6. Catalog constraints + incompatible-data counts (no PII) ───────────────
-- catalog_products is expected on Cloud. Still report status. Exact scans use FROM catalog_products.
select jsonb_build_object(
  'gate', 'diag_catalog_compatibility',
  'catalog_products_status', case
    when to_regclass('public.catalog_products') is null then 'MISSING' else 'EXISTS'
  end,
  'approx_live_tuples', (
    select s.n_live_tup
    from pg_stat_user_tables s
    where s.schemaname = 'public' and s.relname = 'catalog_products'
  ),
  'approx_note', 'approx_live_tuples comes from pg_stat_user_tables.n_live_tup and is not an exact count',
  'columns', jsonb_build_object(
    'price_tax_mode', case
      when to_regclass('public.catalog_products') is null then 'UNKNOWN'
      when exists (
        select 1 from information_schema.columns
        where table_schema='public' and table_name='catalog_products' and column_name='price_tax_mode'
      ) then 'EXISTS' else 'MISSING'
    end,
    'tax_percent', case
      when to_regclass('public.catalog_products') is null then 'UNKNOWN'
      when exists (
        select 1 from information_schema.columns
        where table_schema='public' and table_name='catalog_products' and column_name='tax_percent'
      ) then 'EXISTS' else 'MISSING'
    end,
    'aliases', case
      when to_regclass('public.catalog_products') is null then 'UNKNOWN'
      when exists (
        select 1 from information_schema.columns
        where table_schema='public' and table_name='catalog_products' and column_name='aliases'
      ) then 'EXISTS' else 'MISSING'
    end,
    'image_urls', case
      when to_regclass('public.catalog_products') is null then 'UNKNOWN'
      when exists (
        select 1 from information_schema.columns
        where table_schema='public' and table_name='catalog_products' and column_name='image_urls'
      ) then 'EXISTS' else 'MISSING'
    end,
    'document_urls', case
      when to_regclass('public.catalog_products') is null then 'UNKNOWN'
      when exists (
        select 1 from information_schema.columns
        where table_schema='public' and table_name='catalog_products' and column_name='document_urls'
      ) then 'EXISTS' else 'MISSING'
    end
  ),
  'product_type_check_def', (
    select pg_get_constraintdef(c.oid)
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public' and t.relname = 'catalog_products'
      and c.conname = 'catalog_products_product_type_check'
  ),
  'price_tax_mode_check_def', (
    select pg_get_constraintdef(c.oid)
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public' and t.relname = 'catalog_products'
      and c.conname = 'catalog_products_price_tax_mode_check'
  ),
  'row_counts', jsonb_build_object(
    'status', case when to_regclass('public.catalog_products') is null then 'MISSING' else 'EXISTS' end,
    'total_exact', (select count(*)::int from public.catalog_products),
    'product_type_outside_418_allowlist_exact', (
      select count(*)::int
      from public.catalog_products cp
      where not exists (
        select 1
        from unnest(
          array['product','service','subscription','bundle','addon','real_estate']::text[]
        ) as allowed(v)
        where cp.product_type is not distinct from allowed.v
      )
    ),
    'product_type_null_exact', (
      select count(*)::int from public.catalog_products where product_type is null
    )
  ),
  'product_type_distribution', (
    select coalesce(jsonb_object_agg(product_type, cnt), '{}'::jsonb)
    from (
      select coalesce(product_type, '<null>') as product_type, count(*)::int as cnt
      from public.catalog_products
      group by 1
      order by 2 desc
      limit 20
    ) s
  )
) as diag_catalog_compatibility;

-- ── 7. tool_definitions impact for migration 419 (keys only) ─────────────────
-- Requires public.tool_definitions (expected on Cloud).
select jsonb_build_object(
  'gate', 'diag_419_tool_definitions',
  'tool_definitions_status', case
    when to_regclass('public.tool_definitions') is null then 'MISSING' else 'EXISTS'
  end,
  'search_products', (
    select jsonb_build_object(
      'status', 'EXISTS',
      'row_count_exact', count(*)::int,
      'distinct_keys', count(distinct key)::int
    )
    from public.tool_definitions
    where key = 'search_products'
  ),
  'get_product_details', (
    select jsonb_build_object(
      'status', 'EXISTS',
      'row_count_exact', count(*)::int,
      'distinct_keys', count(distinct key)::int
    )
    from public.tool_definitions
    where key = 'get_product_details'
  ),
  'note', '419 UPDATEs description by key only with no company_id filter in SQL'
) as diag_419_tool_definitions;

-- ── 8. Widget sync prerequisites for 434 ─────────────────────────────────────
-- No static FROM public.web_chat_widgets (42P01 when MISSING).
select jsonb_build_object(
  'gate', 'diag_434_prereqs',
  'web_chat_widgets_status', case
    when exists (
      select 1
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public'
        and c.relname = 'web_chat_widgets'
        and c.relkind in ('r', 'p')
    ) then 'EXISTS' else 'MISSING'
  end,
  'company_channels_status', case
    when to_regclass('public.company_channels') is null then 'MISSING' else 'EXISTS'
  end,
  'validate_refs_fn', case
    when exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'internal' and p.proname = 'web_chat_widgets_validate_refs'
    ) then 'EXISTS' else 'MISSING'
  end,
  'sync_channel_state_fn', case
    when exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'internal' and p.proname = 'web_chat_widgets_sync_channel_state'
    ) then 'EXISTS' else 'MISSING'
  end,
  'widget_count_exact', null,
  'widget_count_approx_live_tuples', (
    select s.n_live_tup
    from pg_stat_user_tables s
    where s.schemaname = 'public' and s.relname = 'web_chat_widgets'
  ),
  'widget_count_note', 'Exact count omitted (no static FROM). approx = pg_stat_user_tables.n_live_tup when present and is not exact.',
  -- company_channels is expected on Cloud (static FROM is intentional).
  'valueor_web_widget_channels_exact', (
    select count(*)::int from public.company_channels
    where provider = 'valueor.web_widget'
  ),
  'valueor_web_widget_channels_note',
    'exact count from public.company_channels where provider = valueor.web_widget'
) as diag_434_prereqs;
