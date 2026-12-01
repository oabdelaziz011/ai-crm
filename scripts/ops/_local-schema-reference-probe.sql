-- LOCAL ONLY — schema reference probe against 127.0.0.1:54322 / supabase_db_project
-- Read-only. No Production.

SELECT jsonb_build_object(
  'db', current_database(),
  'utc', now(),
  'objects', jsonb_build_object(
    'web_presence_pages', to_regclass('public.web_presence_pages') IS NOT NULL,
    'web_chat_widgets', to_regclass('public.web_chat_widgets') IS NOT NULL,
    'web_chat_visitor_sessions', to_regclass('public.web_chat_visitor_sessions') IS NOT NULL,
    'web_chat_message_submissions', to_regclass('public.web_chat_message_submissions') IS NOT NULL,
    'web_chat_rate_limit_buckets', to_regclass('public.web_chat_rate_limit_buckets') IS NOT NULL,
    'catalog_products', to_regclass('public.catalog_products') IS NOT NULL,
    'website_public_resolve', EXISTS (
      SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'website_public_resolve'
    ),
    'website_public_products', EXISTS (
      SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'website_public_products'
    ),
    'website_slug_available', EXISTS (
      SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'website_slug_available'
    ),
    'website_booking_catalog', EXISTS (
      SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'website_booking_catalog'
    ),
    'price_tax_mode', EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'catalog_products' AND column_name = 'price_tax_mode'
    ),
    'tax_percent', EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'catalog_products' AND column_name = 'tax_percent'
    ),
    'aliases', EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'catalog_products' AND column_name = 'aliases'
    ),
    'split_rls_select', EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'catalog_products' AND policyname = 'catalog_products_select'
    ),
    'feat_page', EXISTS (SELECT 1 FROM public.feature_definitions WHERE code = 'web_presence_page'),
    'perm_manage', EXISTS (SELECT 1 FROM public.permissions WHERE code = 'web_presence.manage'),
    'branding_bucket', EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'company-branding')
  ),
  'required_versions_present', (
    SELECT coalesce(jsonb_agg(version ORDER BY version), '[]'::jsonb)
    FROM supabase_migrations.schema_migrations
    WHERE version IN (
      '398','399','400','401','402','403','404','405','406','407','408','409',
      '416','420','422','424','447'
    )
  ),
  'forward_version_present', EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261118144500'
  ),
  'tip', (
    SELECT version FROM supabase_migrations.schema_migrations ORDER BY version DESC LIMIT 1
  )
) AS local_schema_reference;
