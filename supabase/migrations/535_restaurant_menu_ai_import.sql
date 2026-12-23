-- =============================================================================
-- 535 — Restaurant menu AI import (Phase 3)
-- =============================================================================
-- Import jobs and source files for a reviewed menu extraction.
-- No carts, orders, website, payment, or promotions.
-- Raw provider output stays in raw_provider_output and is never merged into
-- review_payload. Confirm writes only into the company draft menu version.
-- =============================================================================

create table if not exists public.restaurant_menu_import_jobs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  status text not null default 'pending'
    check (status in (
      'pending',
      'uploading',
      'processing',
      'needs_review',
      'importing',
      'imported',
      'failed',
      'discarded'
    )),
  menu_version_id uuid references public.restaurant_menu_versions(id) on delete set null,
  error_code text,
  error_message text,
  provider_key text,
  model text,
  raw_provider_output jsonb,
  review_payload jsonb,
  confirmed_payload jsonb,
  confirmation_token uuid,
  imported_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on column public.restaurant_menu_import_jobs.raw_provider_output is
  'Provider response stored separately. Never merged into review_payload.';

comment on column public.restaurant_menu_import_jobs.review_payload is
  'Editable extracted menu structure. Confirm reads this column only.';

create index if not exists idx_restaurant_menu_import_jobs_company_status
  on public.restaurant_menu_import_jobs (company_id, status);

create table if not exists public.restaurant_menu_import_files (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.restaurant_menu_import_jobs(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  storage_bucket text not null default 'entity-files',
  storage_path text not null,
  file_name text not null,
  mime_type text not null,
  size_bytes bigint not null check (size_bytes > 0),
  page_count integer check (page_count is null or page_count > 0),
  checksum text,
  created_at timestamptz not null default now(),
  unique (job_id, storage_path)
);

create index if not exists idx_restaurant_menu_import_files_job
  on public.restaurant_menu_import_files (job_id);

drop trigger if exists restaurant_menu_import_jobs_updated_at on public.restaurant_menu_import_jobs;
create trigger restaurant_menu_import_jobs_updated_at
  before update on public.restaurant_menu_import_jobs
  for each row execute function public.set_updated_at();

insert into public.permissions (code, category, module, action, description)
values
  ('restaurant.menu.import', 'Restaurants', 'Restaurants', 'Import', 'Import a reviewed restaurant menu extraction into the draft menu')
on conflict (code) do update
set category = excluded.category,
    module = excluded.module,
    action = excluded.action,
    description = excluded.description,
    updated_at = now();

insert into public.feature_definition_permissions (feature_code, permission_code)
values
  ('restaurants', 'restaurant.menu.import')
on conflict (feature_code, permission_code) do nothing;

insert into public.platform_role_template_permissions (template_key, permission_code)
select v.template_key, v.permission_code
from (
  values
    ('admin', 'restaurant.menu.import'),
    ('manager', 'restaurant.menu.import')
) as v(template_key, permission_code)
where exists (select 1 from public.permissions p where p.code = v.permission_code)
on conflict (template_key, permission_code) do nothing;

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
cross join public.permissions p
where r.company_id is not null
  and r.role_type = 'DEFAULT'
  and r.template_key in ('admin', 'manager')
  and p.code = 'restaurant.menu.import'
on conflict do nothing;

create or replace function internal.restaurant_menu_import_assert_access()
returns uuid
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.import')
     and not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if not internal.restaurant_module_enabled(v_company_id)
     and not internal.super_admin_cross_company() then
    raise exception 'module_disabled';
  end if;
  return v_company_id;
end;
$$;

create or replace function internal.restaurant_menu_import_assert_job(
  p_job_id uuid,
  p_lock boolean default false
)
returns public.restaurant_menu_import_jobs
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_job public.restaurant_menu_import_jobs;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if coalesce(p_lock, false) then
    select * into v_job
    from public.restaurant_menu_import_jobs
    where id = p_job_id
      and company_id = v_company_id
    for update;
  else
    select * into v_job
    from public.restaurant_menu_import_jobs
    where id = p_job_id
      and company_id = v_company_id;
  end if;
  if v_job.id is null then
    raise exception 'job_forbidden';
  end if;
  return v_job;
end;
$$;

revoke all on function internal.restaurant_menu_import_assert_access() from public, anon;
revoke all on function internal.restaurant_menu_import_assert_job(uuid, boolean) from public, anon;

alter table public.restaurant_menu_import_jobs enable row level security;
alter table public.restaurant_menu_import_files enable row level security;

do $$
declare
  t text;
begin
  foreach t in array array[
    'restaurant_menu_import_jobs',
    'restaurant_menu_import_files'
  ]
  loop
    execute format('drop policy if exists %I_select on public.%I', t, t);
    execute format(
      'create policy %I_select on public.%I for select to authenticated using (
         internal.super_admin_cross_company()
         or (
           company_id = internal.current_company_id()
           and (
             internal.company_has_permission(company_id, ''restaurant.menu.view'')
             or internal.company_has_permission(company_id, ''restaurant.menu.edit'')
             or internal.company_has_permission(company_id, ''restaurant.menu.import'')
             or internal.company_has_permission(company_id, ''restaurant.menu.publish'')
             or internal.company_has_permission(company_id, ''restaurant.settings.view'')
             or internal.company_has_permission(company_id, ''restaurant.settings.manage'')
           )
         )
       )',
      t, t
    );
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
    execute format('grant select on table public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to service_role', t);
  end loop;
end $$;

create or replace function public.restaurant_menu_import_create()
returns public.restaurant_menu_import_jobs
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_job public.restaurant_menu_import_jobs;
begin
  v_company_id := internal.restaurant_menu_import_assert_access();
  insert into public.restaurant_menu_import_jobs (company_id, status, created_by)
  values (v_company_id, 'pending', auth.uid())
  returning * into v_job;
  return v_job;
end;
$$;

create or replace function public.restaurant_menu_import_attach_file(
  p_job_id uuid,
  p_storage_bucket text,
  p_storage_path text,
  p_file_name text,
  p_mime_type text,
  p_size_bytes bigint,
  p_page_count integer,
  p_checksum text
)
returns public.restaurant_menu_import_files
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_job public.restaurant_menu_import_jobs;
  v_file public.restaurant_menu_import_files;
  v_bucket text;
  v_path text;
  v_file_name text;
  v_mime text;
  v_file_count integer;
begin
  v_company_id := internal.restaurant_menu_import_assert_access();
  v_job := internal.restaurant_menu_import_assert_job(p_job_id, true);
  if v_job.status not in ('pending', 'uploading', 'failed') then
    raise exception 'invalid_status';
  end if;

  v_mime := lower(btrim(coalesce(p_mime_type, '')));
  if v_mime not in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf') then
    raise exception 'invalid_mime_type';
  end if;
  if p_size_bytes is null or p_size_bytes <= 0 or p_size_bytes > 10485760 then
    raise exception 'invalid_file_size';
  end if;
  if p_page_count is not null and (p_page_count < 1 or p_page_count > 20) then
    raise exception 'invalid_page_count';
  end if;

  v_bucket := coalesce(nullif(btrim(coalesce(p_storage_bucket, '')), ''), 'entity-files');
  v_path := nullif(btrim(coalesce(p_storage_path, '')), '');
  v_file_name := nullif(btrim(coalesce(p_file_name, '')), '');
  if v_path is null or v_file_name is null or char_length(v_path) > 1024 or char_length(v_file_name) > 512 then
    raise exception 'invalid_file';
  end if;

  select count(*)::integer into v_file_count
  from public.restaurant_menu_import_files
  where job_id = v_job.id;
  if v_file_count >= 10 then
    raise exception 'too_many_files';
  end if;
  if exists (
    select 1
    from public.restaurant_menu_import_files
    where job_id = v_job.id
      and storage_path = v_path
  ) then
    raise exception 'duplicate_file';
  end if;

  insert into public.restaurant_menu_import_files (
    job_id, company_id, storage_bucket, storage_path, file_name, mime_type,
    size_bytes, page_count, checksum
  ) values (
    v_job.id, v_company_id, v_bucket, v_path, v_file_name, v_mime,
    p_size_bytes, p_page_count, nullif(left(btrim(coalesce(p_checksum, '')), 256), '')
  )
  returning * into v_file;

  update public.restaurant_menu_import_jobs
  set status = 'uploading',
      error_code = null,
      error_message = null,
      updated_at = now()
  where id = v_job.id
    and company_id = v_company_id;

  return v_file;
end;
$$;

create or replace function public.restaurant_menu_import_mark_processing(p_job_id uuid)
returns public.restaurant_menu_import_jobs
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_job public.restaurant_menu_import_jobs;
begin
  v_company_id := internal.restaurant_menu_import_assert_access();
  v_job := internal.restaurant_menu_import_assert_job(p_job_id, true);
  if v_job.status not in ('pending', 'uploading', 'failed') then
    raise exception 'invalid_status';
  end if;

  update public.restaurant_menu_import_jobs
  set status = 'processing',
      error_code = null,
      error_message = null,
      updated_at = now()
  where id = v_job.id
    and company_id = v_company_id
  returning * into v_job;
  return v_job;
end;
$$;

create or replace function public.restaurant_menu_import_store_extraction(
  p_job_id uuid,
  p_provider_key text,
  p_model text,
  p_raw_provider_output jsonb,
  p_review_payload jsonb
)
returns public.restaurant_menu_import_jobs
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_job public.restaurant_menu_import_jobs;
begin
  v_company_id := internal.restaurant_menu_import_assert_access();
  v_job := internal.restaurant_menu_import_assert_job(p_job_id, true);
  if v_job.status <> 'processing' then
    raise exception 'invalid_status';
  end if;

  -- Keep the provider body and the editable review document in separate columns.
  update public.restaurant_menu_import_jobs
  set status = 'needs_review',
      provider_key = nullif(left(btrim(coalesce(p_provider_key, '')), 200), ''),
      model = nullif(left(btrim(coalesce(p_model, '')), 200), ''),
      raw_provider_output = p_raw_provider_output,
      review_payload = p_review_payload,
      error_code = null,
      error_message = null,
      updated_at = now()
  where id = v_job.id
    and company_id = v_company_id
    and status = 'processing'
  returning * into v_job;
  if v_job.id is null then
    raise exception 'invalid_status';
  end if;
  return v_job;
end;
$$;

create or replace function public.restaurant_menu_import_mark_failed(
  p_job_id uuid,
  p_error_code text,
  p_error_message text
)
returns public.restaurant_menu_import_jobs
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_job public.restaurant_menu_import_jobs;
begin
  v_company_id := internal.restaurant_menu_import_assert_access();
  v_job := internal.restaurant_menu_import_assert_job(p_job_id, true);
  if v_job.status not in ('processing', 'uploading', 'pending') then
    raise exception 'invalid_status';
  end if;

  update public.restaurant_menu_import_jobs
  set status = 'failed',
      error_code = nullif(left(btrim(coalesce(p_error_code, '')), 120), ''),
      error_message = nullif(left(btrim(coalesce(p_error_message, '')), 2000), ''),
      updated_at = now()
  where id = v_job.id
    and company_id = v_company_id
  returning * into v_job;
  return v_job;
end;
$$;

create or replace function public.restaurant_menu_import_save_review(
  p_job_id uuid,
  p_review_payload jsonb
)
returns public.restaurant_menu_import_jobs
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_job public.restaurant_menu_import_jobs;
begin
  v_company_id := internal.restaurant_menu_import_assert_access();
  v_job := internal.restaurant_menu_import_assert_job(p_job_id, true);
  if v_job.status <> 'needs_review' then
    raise exception 'invalid_status';
  end if;
  if p_review_payload is null or jsonb_typeof(p_review_payload) <> 'object' then
    raise exception 'invalid_review_payload';
  end if;

  update public.restaurant_menu_import_jobs
  set review_payload = p_review_payload,
      updated_at = now()
  where id = v_job.id
    and company_id = v_company_id
    and status = 'needs_review'
  returning * into v_job;
  if v_job.id is null then
    raise exception 'invalid_status';
  end if;
  return v_job;
end;
$$;

create or replace function public.restaurant_menu_import_confirm(
  p_job_id uuid,
  p_confirmation_token uuid
)
returns public.restaurant_menu_import_jobs
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_job public.restaurant_menu_import_jobs;
  v_draft public.restaurant_menu_versions;
  v_published public.restaurant_menu_versions;
  v_next integer;
  v_payload jsonb;
  v_currency text;
  v_language text;
  v_categories jsonb;
  v_items jsonb;
  v_groups jsonb;
  v_options jsonb;
  v_category jsonb;
  v_item jsonb;
  v_group jsonb;
  v_option jsonb;
  v_cat_name text;
  v_item_name text;
  v_group_name text;
  v_option_name text;
  v_slug text;
  v_sku text;
  v_description text;
  v_category_id uuid;
  v_product_id uuid;
  v_group_id uuid;
  v_price numeric;
  v_delta numeric;
  v_mod_price numeric;
  v_sort integer;
  v_sort_num numeric;
  v_option_count integer;
  v_category_count integer := 0;
  v_item_count integer := 0;
  v_i integer;
  v_j integer;
  v_k integer;
  v_n integer;
  v_option_sort integer;
begin
  if p_confirmation_token is null then
    raise exception 'invalid_confirmation_token';
  end if;
  v_company_id := internal.restaurant_menu_import_assert_access();
  v_job := internal.restaurant_menu_import_assert_job(p_job_id, true);

  -- Same confirmation_token after import is idempotent: return the existing job
  -- and do not write another draft category, item, variant, or modifier.
  if v_job.status = 'imported' then
    if v_job.confirmation_token = p_confirmation_token then
      return v_job;
    end if;
    raise exception 'import_already_confirmed';
  end if;
  if v_job.status not in ('needs_review', 'importing') then
    raise exception 'invalid_status';
  end if;

  v_payload := v_job.review_payload;
  if v_payload is null or jsonb_typeof(v_payload) <> 'object' then
    raise exception 'invalid_review_payload';
  end if;
  v_categories := v_payload->'categories';
  if v_categories is null or jsonb_typeof(v_categories) = 'null' then
    v_categories := '[]'::jsonb;
  elsif jsonb_typeof(v_categories) <> 'array' then
    raise exception 'invalid_review_payload';
  end if;

  v_currency := nullif(upper(btrim(coalesce(v_payload->>'currency', ''))), '');
  if v_currency is null then
    select coalesce(nullif(upper(btrim(coalesce(s.default_currency, ''))), ''), 'USD')
      into v_currency
    from public.restaurant_settings s
    where s.company_id = v_company_id;
    v_currency := coalesce(v_currency, 'USD');
  end if;
  if v_currency !~ '^[A-Z]{3}$' then
    raise exception 'invalid_currency';
  end if;

  v_language := coalesce(nullif(btrim(coalesce(v_payload->>'source_language', '')), ''), 'en');
  if v_language not in ('ar', 'en', 'de') then
    raise exception 'unsupported_language';
  end if;

  update public.restaurant_menu_import_jobs
  set status = 'importing',
      confirmation_token = p_confirmation_token,
      updated_at = now()
  where id = v_job.id
    and company_id = v_company_id;

  -- Draft only. The published version is read when a new draft must be cloned
  -- and is never updated here. Branch overrides are not applied to imported items.
  select * into v_draft
  from public.restaurant_menu_versions
  where company_id = v_company_id
    and status = 'draft'
  order by version_number desc
  limit 1
  for update;

  if v_draft.id is null then
    select coalesce(max(version_number), 0) + 1 into v_next
    from public.restaurant_menu_versions
    where company_id = v_company_id;

    insert into public.restaurant_menu_versions (company_id, version_number, status, created_by)
    values (v_company_id, v_next, 'draft', auth.uid())
    returning * into v_draft;

    select * into v_published
    from public.restaurant_menu_versions
    where company_id = v_company_id
      and status = 'published'
    order by version_number desc
    limit 1;

    if v_published.id is not null then
      perform internal.restaurant_menu_clone_version(v_company_id, v_published.id, v_draft.id);
    end if;

    perform internal.restaurant_audit(
      v_company_id, 'CREATE', 'restaurant_menu_versions', v_draft.id::text,
      jsonb_build_object('version_number', v_next, 'status', 'draft', 'cloned_from', v_published.id, 'source', 'menu_import')
    );
  end if;
  if v_draft.status is distinct from 'draft' then
    raise exception 'version_not_editable';
  end if;

  for v_i in 0 .. jsonb_array_length(v_categories) - 1 loop
    v_category := v_categories -> v_i;
    if jsonb_typeof(v_category) <> 'object' then
      continue;
    end if;
    if coalesce(v_category->'confirmed' = 'true'::jsonb, false) is not true then
      continue;
    end if;

    v_cat_name := nullif(btrim(coalesce(v_category->>'name', '')), '');
    if v_cat_name is null then
      raise exception 'invalid_name';
    end if;
    v_description := coalesce(v_category->>'description', '');
    v_sort := v_i;
    if jsonb_typeof(v_category->'sort_order') = 'number' then
      v_sort_num := (v_category->>'sort_order')::numeric;
      if v_sort_num >= -2147483648 and v_sort_num <= 2147483647 then
        v_sort := trunc(v_sort_num)::integer;
      end if;
    end if;

    v_slug := lower(regexp_replace(v_cat_name, '[^a-zA-Z0-9]+', '-', 'g'));
    v_slug := trim(both '-' from v_slug);
    if v_slug = '' then
      v_slug := 'menu-category';
    end if;
    v_slug := left(v_slug, 48) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);

    insert into public.product_categories (
      company_id, name, slug, description, sort_order, is_active, metadata, created_by, updated_by
    ) values (
      v_company_id, v_cat_name, v_slug, v_description, v_sort, true,
      jsonb_build_object('restaurant_menu', true), auth.uid(), auth.uid()
    )
    returning id into v_category_id;
    v_category_count := v_category_count + 1;

    v_items := v_category->'items';
    if v_items is null or jsonb_typeof(v_items) = 'null' then
      v_items := '[]'::jsonb;
    elsif jsonb_typeof(v_items) <> 'array' then
      raise exception 'invalid_review_payload';
    end if;

    for v_j in 0 .. jsonb_array_length(v_items) - 1 loop
      v_item := v_items -> v_j;
      if jsonb_typeof(v_item) <> 'object' then
        continue;
      end if;
      if coalesce(v_item->'confirmed' = 'true'::jsonb, false) is not true then
        continue;
      end if;

      v_item_name := nullif(btrim(coalesce(v_item->>'name', '')), '');
      if v_item_name is null then
        raise exception 'invalid_name';
      end if;
      -- Confirmed rows must carry a real price. Unconfirmed rows are skipped above.
      -- Missing or non-numeric prices are never invented.
      if coalesce(v_item->'price_missing' = 'true'::jsonb, false)
         or jsonb_typeof(v_item->'base_price') is distinct from 'number' then
        raise exception 'invalid_price';
      end if;
      v_price := round((v_item->>'base_price')::numeric, 2);
      if v_price < 0 or v_price > 999999999999.99 then
        raise exception 'invalid_price';
      end if;

      v_description := coalesce(v_item->>'description', '');
      v_sort := v_j;
      if jsonb_typeof(v_item->'sort_order') = 'number' then
        v_sort_num := (v_item->>'sort_order')::numeric;
        if v_sort_num >= -2147483648 and v_sort_num <= 2147483647 then
          v_sort := trunc(v_sort_num)::integer;
        end if;
      end if;

      v_sku := 'RM-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12);
      insert into public.catalog_products (
        company_id, category_id, product_type, name, sku, description, base_price, currency,
        image_urls, is_active, created_by, updated_by
      ) values (
        v_company_id, v_category_id, 'restaurant_menu', v_item_name, v_sku, v_description,
        v_price, v_currency, '{}'::text[], true, auth.uid(), auth.uid()
      )
      returning id into v_product_id;

      insert into public.restaurant_item_profiles (
        product_id, company_id, menu_version_id, sort_order, is_published, source_language
      ) values (
        v_product_id, v_company_id, v_draft.id, v_sort, false, v_language
      );
      v_item_count := v_item_count + 1;

      v_groups := v_item->'variants';
      if v_groups is null or jsonb_typeof(v_groups) = 'null' then
        v_groups := '[]'::jsonb;
      elsif jsonb_typeof(v_groups) <> 'array' then
        raise exception 'invalid_review_payload';
      end if;

      for v_k in 0 .. jsonb_array_length(v_groups) - 1 loop
        v_group := v_groups -> v_k;
        if jsonb_typeof(v_group) <> 'object' then
          continue;
        end if;
        v_group_name := nullif(btrim(coalesce(v_group->>'group_name', '')), '');
        v_options := v_group->'options';
        if v_group_name is null or jsonb_typeof(v_options) is distinct from 'array' then
          continue;
        end if;
        select count(*)::integer into v_option_count
        from jsonb_array_elements(v_options) as elem(value)
        where jsonb_typeof(elem.value) = 'object'
          and nullif(btrim(coalesce(elem.value->>'name', '')), '') is not null
          and jsonb_typeof(elem.value->'price_delta') = 'number';
        if v_option_count = 0 then
          continue;
        end if;

        insert into public.restaurant_variant_groups (
          company_id, product_id, name, required, min_select, max_select, sort_order
        ) values (
          v_company_id, v_product_id, v_group_name, true, 1, 1, v_k
        )
        returning id into v_group_id;

        v_option_sort := 0;
        for v_n in 0 .. jsonb_array_length(v_options) - 1 loop
          v_option := v_options -> v_n;
          if jsonb_typeof(v_option) <> 'object' then
            continue;
          end if;
          v_option_name := nullif(btrim(coalesce(v_option->>'name', '')), '');
          if v_option_name is null or jsonb_typeof(v_option->'price_delta') is distinct from 'number' then
            continue;
          end if;
          v_delta := round((v_option->>'price_delta')::numeric, 2);
          if v_delta < -9999999999.99 or v_delta > 9999999999.99 then
            raise exception 'invalid_price';
          end if;
          insert into public.restaurant_variants (
            company_id, group_id, name, price_delta, is_available, sort_order
          ) values (
            v_company_id, v_group_id, v_option_name, v_delta, true, v_option_sort
          );
          v_option_sort := v_option_sort + 1;
        end loop;
      end loop;

      v_groups := v_item->'modifiers';
      if v_groups is null or jsonb_typeof(v_groups) = 'null' then
        v_groups := '[]'::jsonb;
      elsif jsonb_typeof(v_groups) <> 'array' then
        raise exception 'invalid_review_payload';
      end if;

      for v_k in 0 .. jsonb_array_length(v_groups) - 1 loop
        v_group := v_groups -> v_k;
        if jsonb_typeof(v_group) <> 'object' then
          continue;
        end if;
        v_group_name := nullif(btrim(coalesce(v_group->>'group_name', '')), '');
        v_options := v_group->'options';
        if v_group_name is null or jsonb_typeof(v_options) is distinct from 'array' then
          continue;
        end if;
        select count(*)::integer into v_option_count
        from jsonb_array_elements(v_options) as elem(value)
        where jsonb_typeof(elem.value) = 'object'
          and nullif(btrim(coalesce(elem.value->>'name', '')), '') is not null
          and jsonb_typeof(elem.value->'price') = 'number';
        if v_option_count = 0 then
          continue;
        end if;

        insert into public.restaurant_modifier_groups (
          company_id, product_id, name, min_select, max_select, sort_order
        ) values (
          v_company_id, v_product_id, v_group_name, 0, v_option_count, v_k
        )
        returning id into v_group_id;

        v_option_sort := 0;
        for v_n in 0 .. jsonb_array_length(v_options) - 1 loop
          v_option := v_options -> v_n;
          if jsonb_typeof(v_option) <> 'object' then
            continue;
          end if;
          v_option_name := nullif(btrim(coalesce(v_option->>'name', '')), '');
          if v_option_name is null or jsonb_typeof(v_option->'price') is distinct from 'number' then
            continue;
          end if;
          v_mod_price := round((v_option->>'price')::numeric, 2);
          if v_mod_price < 0 or v_mod_price > 9999999999.99 then
            raise exception 'invalid_price';
          end if;
          insert into public.restaurant_modifiers (
            company_id, group_id, name, price, is_available, sort_order
          ) values (
            v_company_id, v_group_id, v_option_name, v_mod_price, true, v_option_sort
          );
          v_option_sort := v_option_sort + 1;
        end loop;
      end loop;
    end loop;
  end loop;

  update public.restaurant_menu_import_jobs
  set status = 'imported',
      menu_version_id = v_draft.id,
      confirmed_payload = review_payload,
      imported_at = now(),
      confirmation_token = p_confirmation_token,
      error_code = null,
      error_message = null,
      updated_at = now()
  where id = v_job.id
    and company_id = v_company_id
  returning * into v_job;

  perform internal.restaurant_audit(
    v_company_id, 'CREATE', 'restaurant_menu_import_jobs', v_job.id::text,
    jsonb_build_object(
      'status', 'imported',
      'menu_version_id', v_draft.id,
      'confirmation_token', p_confirmation_token,
      'category_count', v_category_count,
      'item_count', v_item_count
    )
  );
  return v_job;
end;
$$;

create or replace function public.restaurant_menu_import_discard(p_job_id uuid)
returns public.restaurant_menu_import_jobs
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_job public.restaurant_menu_import_jobs;
begin
  v_company_id := internal.restaurant_menu_import_assert_access();
  v_job := internal.restaurant_menu_import_assert_job(p_job_id, true);
  if v_job.status = 'imported' then
    raise exception 'import_already_confirmed';
  end if;
  if v_job.status = 'discarded' then
    return v_job;
  end if;

  update public.restaurant_menu_import_jobs
  set status = 'discarded',
      confirmation_token = null,
      updated_at = now()
  where id = v_job.id
    and company_id = v_company_id
  returning * into v_job;
  return v_job;
end;
$$;

create or replace function public.restaurant_menu_import_retry(p_job_id uuid)
returns public.restaurant_menu_import_jobs
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_job public.restaurant_menu_import_jobs;
begin
  v_company_id := internal.restaurant_menu_import_assert_access();
  v_job := internal.restaurant_menu_import_assert_job(p_job_id, true);
  if v_job.status not in ('failed', 'discarded') then
    raise exception 'invalid_status';
  end if;

  -- Clears the error and returns the job to pending. Attached files stay.
  -- This does not create menu categories, items, variants, or modifiers.
  update public.restaurant_menu_import_jobs
  set status = 'pending',
      error_code = null,
      error_message = null,
      confirmation_token = null,
      updated_at = now()
  where id = v_job.id
    and company_id = v_company_id
  returning * into v_job;
  return v_job;
end;
$$;

create or replace function public.restaurant_menu_import_list()
returns setof public.restaurant_menu_import_jobs
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.view')
     and not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.company_has_permission(v_company_id, 'restaurant.menu.import')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;

  return query
  select j.*
  from public.restaurant_menu_import_jobs j
  where j.company_id = v_company_id
  order by j.created_at desc
  limit 50;
end;
$$;

create or replace function public.restaurant_menu_import_get(p_job_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_job public.restaurant_menu_import_jobs;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.view')
     and not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.company_has_permission(v_company_id, 'restaurant.menu.import')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;

  v_job := internal.restaurant_menu_import_assert_job(p_job_id, false);
  return jsonb_build_object(
    'job', to_jsonb(v_job),
    'files', coalesce((
      select jsonb_agg(to_jsonb(f) order by f.created_at, f.id)
      from public.restaurant_menu_import_files f
      where f.job_id = v_job.id
        and f.company_id = v_company_id
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.restaurant_menu_import_create() from public, anon;
revoke all on function public.restaurant_menu_import_attach_file(uuid, text, text, text, text, bigint, integer, text) from public, anon;
revoke all on function public.restaurant_menu_import_mark_processing(uuid) from public, anon;
revoke all on function public.restaurant_menu_import_store_extraction(uuid, text, text, jsonb, jsonb) from public, anon;
revoke all on function public.restaurant_menu_import_mark_failed(uuid, text, text) from public, anon;
revoke all on function public.restaurant_menu_import_save_review(uuid, jsonb) from public, anon;
revoke all on function public.restaurant_menu_import_confirm(uuid, uuid) from public, anon;
revoke all on function public.restaurant_menu_import_discard(uuid) from public, anon;
revoke all on function public.restaurant_menu_import_retry(uuid) from public, anon;
revoke all on function public.restaurant_menu_import_list() from public, anon;
revoke all on function public.restaurant_menu_import_get(uuid) from public, anon;

grant execute on function public.restaurant_menu_import_create() to authenticated, service_role;
grant execute on function public.restaurant_menu_import_attach_file(uuid, text, text, text, text, bigint, integer, text) to authenticated, service_role;
grant execute on function public.restaurant_menu_import_mark_processing(uuid) to authenticated, service_role;
grant execute on function public.restaurant_menu_import_store_extraction(uuid, text, text, jsonb, jsonb) to authenticated, service_role;
grant execute on function public.restaurant_menu_import_mark_failed(uuid, text, text) to authenticated, service_role;
grant execute on function public.restaurant_menu_import_save_review(uuid, jsonb) to authenticated, service_role;
grant execute on function public.restaurant_menu_import_confirm(uuid, uuid) to authenticated, service_role;
grant execute on function public.restaurant_menu_import_discard(uuid) to authenticated, service_role;
grant execute on function public.restaurant_menu_import_retry(uuid) to authenticated, service_role;
grant execute on function public.restaurant_menu_import_list() to authenticated, service_role;
grant execute on function public.restaurant_menu_import_get(uuid) to authenticated, service_role;

do $$
declare
  v_missing integer;
begin
  if to_regclass('public.restaurant_menu_import_jobs') is null
     or to_regclass('public.restaurant_menu_import_files') is null then
    raise exception '535 fail-closed: import tables missing';
  end if;

  select count(*)::int into v_missing
  from (values ('restaurant.menu.import')) as required(code)
  where not exists (select 1 from public.permissions p where p.code = required.code);
  if v_missing <> 0 then
    raise exception '535 fail-closed: missing restaurant menu import permission';
  end if;

  if not exists (
    select 1
    from public.feature_definition_permissions
    where feature_code = 'restaurants'
      and permission_code = 'restaurant.menu.import'
  ) then
    raise exception '535 fail-closed: restaurant.menu.import not mapped to restaurants';
  end if;

  if (
    select count(*)
    from public.platform_role_template_permissions
    where permission_code = 'restaurant.menu.import'
      and template_key in ('admin', 'manager')
  ) <> 2 then
    raise exception '535 fail-closed: admin or manager template missing restaurant.menu.import';
  end if;
end $$;
