-- ValueOR — READ ONLY Phase B.5 migration-history reconcile
-- Project: lfbtnskmvibikalsxwsm
-- Paste in SQL Editor. SELECT only. Return the JSON row.
-- Purpose: explain empty migration_rows for 398–424 while latest_applied=447.

with cols as (
  select jsonb_agg(jsonb_build_object(
    'column_name', c.column_name,
    'data_type', c.data_type,
    'udt_name', c.udt_name,
    'is_nullable', c.is_nullable
  ) order by c.ordinal_position) as columns
  from information_schema.columns c
  where c.table_schema = 'supabase_migrations'
    and c.table_name = 'schema_migrations'
),
sample as (
  select jsonb_agg(jsonb_build_object(
    'version', m.version,
    'version_length', char_length(m.version::text),
    'name', m.name
  ) order by m.version::text desc) as rows
  from (
    select version, name
    from supabase_migrations.schema_migrations
    order by version::text desc
    limit 15
  ) m
),
format_stats as (
  select jsonb_build_object(
    'total', count(*)::int,
    'all_digits', count(*) filter (where version::text ~ '^[0-9]+$')::int,
    'timestamp14', count(*) filter (where version::text ~ '^[0-9]{14}$')::int,
    'zero_padded4', count(*) filter (where version::text ~ '^[0-9]{4}$')::int,
    'len_min', min(char_length(version::text)),
    'len_max', max(char_length(version::text)),
    'len_avg', round(avg(char_length(version::text))::numeric, 2)
  ) as stats
  from supabase_migrations.schema_migrations
),
targets(version_num, local_name) as (
  values
    ('398', '398_web_presence_entitlements'),
    ('399', '399_web_presence_data_foundation'),
    ('400', '400_web_chat_public_backend'),
    ('401', '401_web_chat_public_staff_reply_guard'),
    ('402', '402_web_chat_shared_rate_limit'),
    ('403', '403_website_public_surface'),
    ('404', '404_website_gallery'),
    ('405', '405_website_public_branding'),
    ('406', '406_website_studio_content'),
    ('407', '407_website_booking_branches'),
    ('408', '408_website_public_products'),
    ('409', '409_website_slug_available'),
    ('410', '410_website_service_pricing'),
    ('416', '416_catalog_products_permission_rls'),
    ('418', '418_catalog_product_type_real_estate'),
    ('419', '419_website_public_product_images'),
    ('420', '420_catalog_product_price_tax'),
    ('421', '421_sales_follow_up'),
    ('422', '422_catalog_product_aliases'),
    ('423', '423_crm_concurrency_uniqueness'),
    ('424', '424_catalog_product_price_tax_unspecified'),
    ('434', '434_web_widget_enable_restores_channel'),
    ('447', '447_preferred_language_allow_de')
),
exact_hits as (
  select jsonb_agg(jsonb_build_object(
    'target', t.version_num,
    'local_name', t.local_name,
    'exact_version_hit', exists (
      select 1 from supabase_migrations.schema_migrations m
      where m.version::text = t.version_num
    ),
    'padded4_hit', exists (
      select 1 from supabase_migrations.schema_migrations m
      where m.version::text = lpad(t.version_num, 4, '0')
    ),
    'name_like_hit', exists (
      select 1 from supabase_migrations.schema_migrations m
      where m.name ilike '%' || t.local_name || '%'
         or m.name ilike '%' || replace(t.local_name, '_', '%') || '%'
    ),
    'remote_matches', coalesce((
      select jsonb_agg(jsonb_build_object('version', m.version, 'name', m.name))
      from supabase_migrations.schema_migrations m
      where m.version::text = t.version_num
         or m.version::text = lpad(t.version_num, 4, '0')
         or m.version::text ~ ('^0*' || t.version_num || '$')
         or m.name ilike t.local_name || '%'
         or m.name ilike '%' || substring(t.local_name from 5) || '%'
    ), '[]'::jsonb)
  ) order by t.version_num) as rows
  from targets t
),
band_390_450 as (
  select coalesce(jsonb_agg(jsonb_build_object(
    'version', m.version,
    'name', m.name
  ) order by lpad(regexp_replace(m.version::text, '[^0-9]', '', 'g'), 16, '0'), m.version::text), '[]'::jsonb) as rows
  from supabase_migrations.schema_migrations m
  where (
      m.version::text ~ '^[0-9]+$'
      and (m.version::text)::bigint between 390 and 450
    )
    or m.name ~ '(web_presence|web_chat|website_|catalog_product_price_tax|catalog_product_aliases|web_widget)'
),
name_search as (
  select coalesce(jsonb_agg(jsonb_build_object(
    'version', m.version,
    'name', m.name
  ) order by m.version::text), '[]'::jsonb) as rows
  from supabase_migrations.schema_migrations m
  where m.name ~* '(web_presence|web_chat|website_|price_tax|aliases|gallery|slug_available)'
)
select jsonb_build_object(
  'gate', 'b5_migration_history_reconcile',
  'mode', 'read_only',
  'captured_at_utc', timezone('utc', now()),
  'schema_migrations_columns', (select columns from cols),
  'format_stats', (select stats from format_stats),
  'latest_15_by_text_desc', (select rows from sample),
  'latest_by_numeric', (
    select jsonb_build_object('version', m.version, 'name', m.name)
    from supabase_migrations.schema_migrations m
    where m.version::text ~ '^[0-9]+$'
    order by (m.version::text)::bigint desc
    limit 1
  ),
  'applied_count', (select count(*)::int from supabase_migrations.schema_migrations),
  'target_probe', (select rows from exact_hits),
  'versions_390_to_450_or_website_named', (select rows from band_390_450),
  'name_keyword_hits', (select rows from name_search),
  'interpretation_hints', jsonb_build_array(
    'If exact_version_hit is false for 398-424 and name_keyword_hits is empty, those migrations were never recorded on Cloud.',
    'If padded4_hit or name_like_hit is true while exact_version_hit is false, g1-readonly-migration-history.sql filter was too strict (format mismatch).',
    'If versions_390_to_450 shows 425-447 present but 398-424 absent, Cloud advanced past a hole — backfill Track A/B is required before website features work.',
    'Object inventory already showed web_* / tax columns / website RPCs missing with catalog_products present — consistent with a real hole, not only a query bug.'
  )
) as b5_reconcile;
