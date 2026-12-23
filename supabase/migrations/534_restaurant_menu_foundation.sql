-- =============================================================================
-- 534 — Restaurant menu foundation (Phase 2)
-- =============================================================================
-- Reuses catalog_products and product_categories. Restaurant items use
-- product_type = restaurant_menu and restaurant_item_profiles. OCR upload and
-- extraction tables are deferred to a later phase. Online payment, carts,
-- orders, and website menu RPCs are out of scope.
-- =============================================================================

alter table public.catalog_products
  drop constraint if exists catalog_products_product_type_check;

alter table public.catalog_products
  add constraint catalog_products_product_type_check
  check (
    product_type in (
      'product',
      'service',
      'subscription',
      'bundle',
      'addon',
      'real_estate',
      'restaurant_menu'
    )
  );

create table if not exists public.restaurant_menu_versions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  version_number integer not null,
  status text not null default 'draft'
    check (status in ('draft', 'review', 'published', 'archived')),
  label text,
  published_at timestamptz,
  published_by uuid references auth.users(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, version_number)
);

create unique index if not exists idx_restaurant_menu_versions_one_published
  on public.restaurant_menu_versions (company_id)
  where status = 'published';

create index if not exists idx_restaurant_menu_versions_company_status
  on public.restaurant_menu_versions (company_id, status);

create table if not exists public.restaurant_item_profiles (
  product_id uuid primary key references public.catalog_products(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  menu_version_id uuid not null references public.restaurant_menu_versions(id) on delete cascade,
  sort_order integer not null default 0,
  is_published boolean not null default false,
  source_language text not null default 'en'
    check (source_language in ('ar', 'en', 'de')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_restaurant_item_profiles_company_version
  on public.restaurant_item_profiles (company_id, menu_version_id, sort_order);

create table if not exists public.restaurant_variant_groups (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  product_id uuid not null references public.catalog_products(id) on delete cascade,
  name text not null check (char_length(trim(name)) > 0),
  required boolean not null default true,
  min_select integer not null default 1 check (min_select >= 0),
  max_select integer not null default 1 check (max_select >= 1),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint restaurant_variant_groups_select_range check (max_select >= min_select)
);

create index if not exists idx_restaurant_variant_groups_product
  on public.restaurant_variant_groups (product_id, sort_order);

create table if not exists public.restaurant_variants (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  group_id uuid not null references public.restaurant_variant_groups(id) on delete cascade,
  name text not null check (char_length(trim(name)) > 0),
  price_delta numeric(12,2) not null default 0,
  is_available boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_restaurant_variants_group
  on public.restaurant_variants (group_id, sort_order);

create table if not exists public.restaurant_modifier_groups (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  product_id uuid not null references public.catalog_products(id) on delete cascade,
  name text not null check (char_length(trim(name)) > 0),
  min_select integer not null default 0 check (min_select >= 0),
  max_select integer not null default 1 check (max_select >= 0),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint restaurant_modifier_groups_select_range check (max_select >= min_select)
);

create index if not exists idx_restaurant_modifier_groups_product
  on public.restaurant_modifier_groups (product_id, sort_order);

create table if not exists public.restaurant_modifiers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  group_id uuid not null references public.restaurant_modifier_groups(id) on delete cascade,
  name text not null check (char_length(trim(name)) > 0),
  price numeric(12,2) not null default 0 check (price >= 0),
  is_available boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_restaurant_modifiers_group
  on public.restaurant_modifiers (group_id, sort_order);

create table if not exists public.restaurant_branch_item_overrides (
  branch_id uuid not null references public.branches(id) on delete cascade,
  product_id uuid not null references public.catalog_products(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  price_override numeric(12,2) check (price_override is null or price_override >= 0),
  is_available boolean not null default true,
  is_listed boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (branch_id, product_id)
);

create index if not exists idx_restaurant_branch_item_overrides_company
  on public.restaurant_branch_item_overrides (company_id, product_id);

create table if not exists public.restaurant_branch_variant_overrides (
  branch_id uuid not null references public.branches(id) on delete cascade,
  variant_id uuid not null references public.restaurant_variants(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  is_available boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (branch_id, variant_id)
);

create table if not exists public.restaurant_branch_modifier_overrides (
  branch_id uuid not null references public.branches(id) on delete cascade,
  modifier_id uuid not null references public.restaurant_modifiers(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  is_available boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (branch_id, modifier_id)
);

create table if not exists public.restaurant_content_translations (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  entity_type text not null
    check (entity_type in (
      'product_category',
      'catalog_product',
      'restaurant_variant',
      'restaurant_modifier',
      'restaurant_settings',
      'restaurant_variant_group',
      'restaurant_modifier_group'
    )),
  entity_id uuid not null,
  field_name text not null check (char_length(trim(field_name)) > 0),
  language text not null check (language in ('ar', 'en', 'de')),
  value text not null check (char_length(trim(value)) > 0),
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (entity_type, entity_id, field_name, language)
);

create index if not exists idx_restaurant_content_translations_lookup
  on public.restaurant_content_translations (company_id, language, entity_type, entity_id);

drop trigger if exists restaurant_menu_versions_updated_at on public.restaurant_menu_versions;
create trigger restaurant_menu_versions_updated_at
  before update on public.restaurant_menu_versions
  for each row execute function public.set_updated_at();

drop trigger if exists restaurant_item_profiles_updated_at on public.restaurant_item_profiles;
create trigger restaurant_item_profiles_updated_at
  before update on public.restaurant_item_profiles
  for each row execute function public.set_updated_at();

drop trigger if exists restaurant_variant_groups_updated_at on public.restaurant_variant_groups;
create trigger restaurant_variant_groups_updated_at
  before update on public.restaurant_variant_groups
  for each row execute function public.set_updated_at();

drop trigger if exists restaurant_variants_updated_at on public.restaurant_variants;
create trigger restaurant_variants_updated_at
  before update on public.restaurant_variants
  for each row execute function public.set_updated_at();

drop trigger if exists restaurant_modifier_groups_updated_at on public.restaurant_modifier_groups;
create trigger restaurant_modifier_groups_updated_at
  before update on public.restaurant_modifier_groups
  for each row execute function public.set_updated_at();

drop trigger if exists restaurant_modifiers_updated_at on public.restaurant_modifiers;
create trigger restaurant_modifiers_updated_at
  before update on public.restaurant_modifiers
  for each row execute function public.set_updated_at();

drop trigger if exists restaurant_branch_item_overrides_updated_at on public.restaurant_branch_item_overrides;
create trigger restaurant_branch_item_overrides_updated_at
  before update on public.restaurant_branch_item_overrides
  for each row execute function public.set_updated_at();

drop trigger if exists restaurant_branch_variant_overrides_updated_at on public.restaurant_branch_variant_overrides;
create trigger restaurant_branch_variant_overrides_updated_at
  before update on public.restaurant_branch_variant_overrides
  for each row execute function public.set_updated_at();

drop trigger if exists restaurant_branch_modifier_overrides_updated_at on public.restaurant_branch_modifier_overrides;
create trigger restaurant_branch_modifier_overrides_updated_at
  before update on public.restaurant_branch_modifier_overrides
  for each row execute function public.set_updated_at();

drop trigger if exists restaurant_content_translations_updated_at on public.restaurant_content_translations;
create trigger restaurant_content_translations_updated_at
  before update on public.restaurant_content_translations
  for each row execute function public.set_updated_at();

insert into public.permissions (code, category, module, action, description)
values
  ('restaurant.menu.view', 'Restaurants', 'Restaurants', 'View', 'View restaurant menu drafts and published items'),
  ('restaurant.menu.edit', 'Restaurants', 'Restaurants', 'Edit', 'Create and edit restaurant menu categories, items, variants, and translations'),
  ('restaurant.menu.publish', 'Restaurants', 'Restaurants', 'Publish', 'Publish or archive restaurant menu versions')
on conflict (code) do update
set category = excluded.category,
    module = excluded.module,
    action = excluded.action,
    description = excluded.description,
    updated_at = now();

insert into public.feature_definition_permissions (feature_code, permission_code)
values
  ('restaurants', 'restaurant.menu.view'),
  ('restaurants', 'restaurant.menu.edit'),
  ('restaurants', 'restaurant.menu.publish')
on conflict (feature_code, permission_code) do nothing;

insert into public.platform_role_template_permissions (template_key, permission_code)
select v.template_key, v.permission_code
from (
  values
    ('admin', 'restaurant.menu.view'),
    ('admin', 'restaurant.menu.edit'),
    ('admin', 'restaurant.menu.publish'),
    ('manager', 'restaurant.menu.view'),
    ('manager', 'restaurant.menu.edit'),
    ('manager', 'restaurant.menu.publish')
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
  and p.code in ('restaurant.menu.view', 'restaurant.menu.edit', 'restaurant.menu.publish')
on conflict do nothing;

create or replace function internal.restaurant_module_enabled(p_company_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, internal
as $$
  select exists (
    select 1
    from public.restaurant_settings s
    where s.company_id = p_company_id
      and s.enabled = true
      and s.status = 'active'
  )
  and public.is_feature_enabled(p_company_id, 'restaurants');
$$;

create or replace function internal.restaurant_resolve_text(
  p_company_id uuid,
  p_entity_type text,
  p_entity_id uuid,
  p_field_name text,
  p_requested_language text,
  p_default_language text,
  p_original text
)
returns text
language sql
stable
security definer
set search_path = public, internal
as $$
  select coalesce(
    (
      select t.value
      from public.restaurant_content_translations t
      where t.company_id = p_company_id
        and t.entity_type = p_entity_type
        and t.entity_id = p_entity_id
        and t.field_name = p_field_name
        and t.language = p_requested_language
      limit 1
    ),
    case
      when p_default_language is not null and p_default_language <> coalesce(p_requested_language, '') then (
        select t.value
        from public.restaurant_content_translations t
        where t.company_id = p_company_id
          and t.entity_type = p_entity_type
          and t.entity_id = p_entity_id
          and t.field_name = p_field_name
          and t.language = p_default_language
        limit 1
      )
      else null
    end,
    nullif(btrim(coalesce(p_original, '')), '')
  );
$$;

create or replace function internal.restaurant_audit(
  p_company_id uuid,
  p_action text,
  p_entity text,
  p_entity_id text,
  p_metadata jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.audit_logs (user_id, company_id, action, entity, entity_id, metadata)
  values (
    auth.uid(),
    p_company_id,
    p_action,
    p_entity,
    p_entity_id,
    coalesce(p_metadata, '{}'::jsonb)
  );
exception
  when others then
    null;
end;
$$;

revoke all on function internal.restaurant_module_enabled(uuid) from public, anon;
revoke all on function internal.restaurant_resolve_text(uuid, text, uuid, text, text, text, text) from public, anon;
revoke all on function internal.restaurant_audit(uuid, text, text, text, jsonb) from public, anon;
grant execute on function internal.restaurant_module_enabled(uuid) to authenticated, service_role;
grant execute on function internal.restaurant_resolve_text(uuid, text, uuid, text, text, text, text) to authenticated, service_role;

alter table public.restaurant_menu_versions enable row level security;
alter table public.restaurant_item_profiles enable row level security;
alter table public.restaurant_variant_groups enable row level security;
alter table public.restaurant_variants enable row level security;
alter table public.restaurant_modifier_groups enable row level security;
alter table public.restaurant_modifiers enable row level security;
alter table public.restaurant_branch_item_overrides enable row level security;
alter table public.restaurant_branch_variant_overrides enable row level security;
alter table public.restaurant_branch_modifier_overrides enable row level security;
alter table public.restaurant_content_translations enable row level security;

do $$
declare
  t text;
begin
  foreach t in array array[
    'restaurant_menu_versions',
    'restaurant_item_profiles',
    'restaurant_variant_groups',
    'restaurant_variants',
    'restaurant_modifier_groups',
    'restaurant_modifiers',
    'restaurant_branch_item_overrides',
    'restaurant_branch_variant_overrides',
    'restaurant_branch_modifier_overrides',
    'restaurant_content_translations'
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

create or replace function public.restaurant_menu_ensure_draft()
returns public.restaurant_menu_versions
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.restaurant_menu_versions;
  v_next integer;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.company_has_permission(v_company_id, 'restaurant.menu.view')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if not internal.restaurant_module_enabled(v_company_id)
     and not internal.super_admin_cross_company() then
    raise exception 'module_disabled';
  end if;

  select * into v_row
  from public.restaurant_menu_versions
  where company_id = v_company_id
    and status = 'draft'
  order by version_number desc
  limit 1;

  if v_row.id is not null then
    return v_row;
  end if;

  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;

  select coalesce(max(version_number), 0) + 1 into v_next
  from public.restaurant_menu_versions
  where company_id = v_company_id;

  insert into public.restaurant_menu_versions (company_id, version_number, status, created_by)
  values (v_company_id, v_next, 'draft', auth.uid())
  returning * into v_row;

  perform internal.restaurant_audit(
    v_company_id, 'CREATE', 'restaurant_menu_versions', v_row.id::text,
    jsonb_build_object('version_number', v_next, 'status', 'draft')
  );
  return v_row;
end;
$$;

create or replace function public.restaurant_menu_category_save(
  p_id uuid,
  p_name text,
  p_description text,
  p_sort_order integer,
  p_is_active boolean
)
returns public.product_categories
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_slug text;
  v_row public.product_categories;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if not internal.restaurant_module_enabled(v_company_id)
     and not internal.super_admin_cross_company() then
    raise exception 'module_disabled';
  end if;
  if v_name is null then raise exception 'invalid_name'; end if;

  v_slug := lower(regexp_replace(v_name, '[^a-zA-Z0-9]+', '-', 'g'));
  v_slug := trim(both '-' from v_slug);
  if v_slug = '' then
    v_slug := 'menu-category';
  end if;
  v_slug := left(v_slug, 48) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);

  if p_id is null then
    insert into public.product_categories (
      company_id, name, slug, description, sort_order, is_active, metadata, created_by, updated_by
    ) values (
      v_company_id, v_name, v_slug, coalesce(p_description, ''), coalesce(p_sort_order, 0),
      coalesce(p_is_active, true), jsonb_build_object('restaurant_menu', true), auth.uid(), auth.uid()
    )
    returning * into v_row;
    perform internal.restaurant_audit(v_company_id, 'CREATE', 'product_categories', v_row.id::text,
      jsonb_build_object('restaurant_menu', true));
  else
    update public.product_categories
    set name = v_name,
        description = coalesce(p_description, description),
        sort_order = coalesce(p_sort_order, sort_order),
        is_active = coalesce(p_is_active, is_active),
        metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('restaurant_menu', true),
        updated_by = auth.uid(),
        updated_at = now()
    where id = p_id
      and company_id = v_company_id
      and deleted_at is null
      and coalesce(metadata->>'restaurant_menu', 'false') = 'true'
    returning * into v_row;
    if v_row.id is null then raise exception 'category_forbidden'; end if;
    perform internal.restaurant_audit(v_company_id, 'UPDATE', 'product_categories', v_row.id::text,
      jsonb_build_object('restaurant_menu', true));
  end if;
  return v_row;
end;
$$;

create or replace function public.restaurant_menu_item_save(
  p_product_id uuid,
  p_menu_version_id uuid,
  p_category_id uuid,
  p_name text,
  p_description text,
  p_base_price numeric,
  p_currency text,
  p_image_urls text[],
  p_is_active boolean,
  p_sort_order integer,
  p_source_language text,
  p_is_published boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_language text := coalesce(nullif(btrim(coalesce(p_source_language, '')), ''), 'en');
  v_currency text;
  v_version public.restaurant_menu_versions;
  v_product public.catalog_products;
  v_profile public.restaurant_item_profiles;
  v_sku text;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if not internal.restaurant_module_enabled(v_company_id)
     and not internal.super_admin_cross_company() then
    raise exception 'module_disabled';
  end if;
  if v_name is null then raise exception 'invalid_name'; end if;
  if v_language not in ('ar', 'en', 'de') then raise exception 'unsupported_language'; end if;
  if p_base_price is null or p_base_price < 0 then raise exception 'invalid_price'; end if;

  select * into v_version
  from public.restaurant_menu_versions
  where id = p_menu_version_id
    and company_id = v_company_id;
  if v_version.id is null then raise exception 'version_forbidden'; end if;
  if v_version.status not in ('draft', 'review') then raise exception 'version_not_editable'; end if;

  if p_category_id is not null then
    if not exists (
      select 1 from public.product_categories c
      where c.id = p_category_id
        and c.company_id = v_company_id
        and c.deleted_at is null
        and coalesce(c.metadata->>'restaurant_menu', 'false') = 'true'
    ) then
      raise exception 'category_forbidden';
    end if;
  end if;

  select coalesce(nullif(upper(btrim(coalesce(p_currency, ''))), ''), s.default_currency, 'USD')
    into v_currency
  from public.restaurant_settings s
  where s.company_id = v_company_id;
  v_currency := coalesce(v_currency, 'USD');
  if v_currency !~ '^[A-Z]{3}$' then raise exception 'invalid_currency'; end if;

  if p_product_id is null then
    v_sku := 'RM-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12);
    insert into public.catalog_products (
      company_id, category_id, product_type, name, sku, description, base_price, currency,
      image_urls, is_active, created_by, updated_by
    ) values (
      v_company_id, p_category_id, 'restaurant_menu', v_name, v_sku, coalesce(p_description, ''),
      p_base_price, v_currency, coalesce(p_image_urls, '{}'::text[]), coalesce(p_is_active, true),
      auth.uid(), auth.uid()
    )
    returning * into v_product;

    insert into public.restaurant_item_profiles (
      product_id, company_id, menu_version_id, sort_order, is_published, source_language
    ) values (
      v_product.id, v_company_id, p_menu_version_id, coalesce(p_sort_order, 0),
      coalesce(p_is_published, false), v_language
    )
    returning * into v_profile;

    perform internal.restaurant_audit(v_company_id, 'CREATE', 'catalog_products', v_product.id::text,
      jsonb_build_object('restaurant_menu', true, 'menu_version_id', p_menu_version_id));
  else
    update public.catalog_products
    set category_id = p_category_id,
        name = v_name,
        description = coalesce(p_description, description),
        base_price = p_base_price,
        currency = v_currency,
        image_urls = coalesce(p_image_urls, image_urls),
        is_active = coalesce(p_is_active, is_active),
        updated_by = auth.uid(),
        updated_at = now()
    where id = p_product_id
      and company_id = v_company_id
      and product_type = 'restaurant_menu'
      and deleted_at is null
    returning * into v_product;
    if v_product.id is null then raise exception 'item_forbidden'; end if;

    update public.restaurant_item_profiles
    set menu_version_id = p_menu_version_id,
        sort_order = coalesce(p_sort_order, sort_order),
        is_published = coalesce(p_is_published, is_published),
        source_language = v_language,
        updated_at = now()
    where product_id = p_product_id
      and company_id = v_company_id
    returning * into v_profile;
    if v_profile.product_id is null then raise exception 'item_forbidden'; end if;

    perform internal.restaurant_audit(v_company_id, 'UPDATE', 'catalog_products', v_product.id::text,
      jsonb_build_object('restaurant_menu', true, 'menu_version_id', p_menu_version_id));
  end if;

  return jsonb_build_object('product', to_jsonb(v_product), 'profile', to_jsonb(v_profile));
end;
$$;

create or replace function public.restaurant_menu_item_archive(p_product_id uuid)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  update public.catalog_products
  set deleted_at = now(), is_active = false, updated_by = auth.uid(), updated_at = now()
  where id = p_product_id
    and company_id = v_company_id
    and product_type = 'restaurant_menu'
    and deleted_at is null;
  if not found then raise exception 'item_forbidden'; end if;
  perform internal.restaurant_audit(v_company_id, 'DELETE', 'catalog_products', p_product_id::text,
    jsonb_build_object('restaurant_menu', true));
end;
$$;

create or replace function public.restaurant_variant_group_save(
  p_id uuid,
  p_product_id uuid,
  p_name text,
  p_required boolean,
  p_min_select integer,
  p_max_select integer,
  p_sort_order integer
)
returns public.restaurant_variant_groups
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_row public.restaurant_variant_groups;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if v_name is null then raise exception 'invalid_name'; end if;
  if coalesce(p_max_select, 1) < coalesce(p_min_select, 1) then raise exception 'invalid_select_range'; end if;
  if not exists (
    select 1 from public.restaurant_item_profiles p
    where p.product_id = p_product_id and p.company_id = v_company_id
  ) then raise exception 'item_forbidden'; end if;

  if p_id is null then
    insert into public.restaurant_variant_groups (
      company_id, product_id, name, required, min_select, max_select, sort_order
    ) values (
      v_company_id, p_product_id, v_name, coalesce(p_required, true),
      coalesce(p_min_select, 1), coalesce(p_max_select, 1), coalesce(p_sort_order, 0)
    ) returning * into v_row;
  else
    update public.restaurant_variant_groups
    set name = v_name,
        required = coalesce(p_required, required),
        min_select = coalesce(p_min_select, min_select),
        max_select = coalesce(p_max_select, max_select),
        sort_order = coalesce(p_sort_order, sort_order),
        updated_at = now()
    where id = p_id and company_id = v_company_id and product_id = p_product_id
    returning * into v_row;
    if v_row.id is null then raise exception 'variant_group_forbidden'; end if;
  end if;
  return v_row;
end;
$$;

create or replace function public.restaurant_variant_save(
  p_id uuid,
  p_group_id uuid,
  p_name text,
  p_price_delta numeric,
  p_is_available boolean,
  p_sort_order integer
)
returns public.restaurant_variants
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_group public.restaurant_variant_groups;
  v_row public.restaurant_variants;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if v_name is null then raise exception 'invalid_name'; end if;
  select * into v_group from public.restaurant_variant_groups
  where id = p_group_id and company_id = v_company_id;
  if v_group.id is null then raise exception 'variant_group_forbidden'; end if;

  if p_id is null then
    insert into public.restaurant_variants (
      company_id, group_id, name, price_delta, is_available, sort_order
    ) values (
      v_company_id, p_group_id, v_name, coalesce(p_price_delta, 0),
      coalesce(p_is_available, true), coalesce(p_sort_order, 0)
    ) returning * into v_row;
  else
    update public.restaurant_variants
    set name = v_name,
        price_delta = coalesce(p_price_delta, price_delta),
        is_available = coalesce(p_is_available, is_available),
        sort_order = coalesce(p_sort_order, sort_order),
        updated_at = now()
    where id = p_id and company_id = v_company_id and group_id = p_group_id
    returning * into v_row;
    if v_row.id is null then raise exception 'variant_forbidden'; end if;
  end if;
  return v_row;
end;
$$;

create or replace function public.restaurant_modifier_group_save(
  p_id uuid,
  p_product_id uuid,
  p_name text,
  p_min_select integer,
  p_max_select integer,
  p_sort_order integer
)
returns public.restaurant_modifier_groups
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_row public.restaurant_modifier_groups;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if v_name is null then raise exception 'invalid_name'; end if;
  if coalesce(p_max_select, 1) < coalesce(p_min_select, 0) then raise exception 'invalid_select_range'; end if;
  if not exists (
    select 1 from public.restaurant_item_profiles p
    where p.product_id = p_product_id and p.company_id = v_company_id
  ) then raise exception 'item_forbidden'; end if;

  if p_id is null then
    insert into public.restaurant_modifier_groups (
      company_id, product_id, name, min_select, max_select, sort_order
    ) values (
      v_company_id, p_product_id, v_name, coalesce(p_min_select, 0),
      coalesce(p_max_select, 1), coalesce(p_sort_order, 0)
    ) returning * into v_row;
  else
    update public.restaurant_modifier_groups
    set name = v_name,
        min_select = coalesce(p_min_select, min_select),
        max_select = coalesce(p_max_select, max_select),
        sort_order = coalesce(p_sort_order, sort_order),
        updated_at = now()
    where id = p_id and company_id = v_company_id and product_id = p_product_id
    returning * into v_row;
    if v_row.id is null then raise exception 'modifier_group_forbidden'; end if;
  end if;
  return v_row;
end;
$$;

create or replace function public.restaurant_modifier_save(
  p_id uuid,
  p_group_id uuid,
  p_name text,
  p_price numeric,
  p_is_available boolean,
  p_sort_order integer
)
returns public.restaurant_modifiers
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_group public.restaurant_modifier_groups;
  v_row public.restaurant_modifiers;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if v_name is null then raise exception 'invalid_name'; end if;
  if p_price is not null and p_price < 0 then raise exception 'invalid_price'; end if;
  select * into v_group from public.restaurant_modifier_groups
  where id = p_group_id and company_id = v_company_id;
  if v_group.id is null then raise exception 'modifier_group_forbidden'; end if;

  if p_id is null then
    insert into public.restaurant_modifiers (
      company_id, group_id, name, price, is_available, sort_order
    ) values (
      v_company_id, p_group_id, v_name, coalesce(p_price, 0),
      coalesce(p_is_available, true), coalesce(p_sort_order, 0)
    ) returning * into v_row;
  else
    update public.restaurant_modifiers
    set name = v_name,
        price = coalesce(p_price, price),
        is_available = coalesce(p_is_available, is_available),
        sort_order = coalesce(p_sort_order, sort_order),
        updated_at = now()
    where id = p_id and company_id = v_company_id and group_id = p_group_id
    returning * into v_row;
    if v_row.id is null then raise exception 'modifier_forbidden'; end if;
  end if;
  return v_row;
end;
$$;

create or replace function public.restaurant_branch_item_override_save(
  p_branch_id uuid,
  p_product_id uuid,
  p_price_override numeric,
  p_is_available boolean,
  p_is_listed boolean
)
returns public.restaurant_branch_item_overrides
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.restaurant_branch_item_overrides;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if not internal.restaurant_can_access_branch(p_branch_id) then
    raise exception 'branch_forbidden';
  end if;
  if p_price_override is not null and p_price_override < 0 then raise exception 'invalid_price'; end if;
  if not exists (
    select 1 from public.restaurant_item_profiles p
    where p.product_id = p_product_id and p.company_id = v_company_id
  ) then raise exception 'item_forbidden'; end if;

  insert into public.restaurant_branch_item_overrides (
    branch_id, product_id, company_id, price_override, is_available, is_listed
  ) values (
    p_branch_id, p_product_id, v_company_id, p_price_override,
    coalesce(p_is_available, true), coalesce(p_is_listed, true)
  )
  on conflict (branch_id, product_id) do update
  set price_override = excluded.price_override,
      is_available = excluded.is_available,
      is_listed = excluded.is_listed,
      updated_at = now()
  returning * into v_row;
  return v_row;
end;
$$;

create or replace function public.restaurant_content_translation_save(
  p_entity_type text,
  p_entity_id uuid,
  p_field_name text,
  p_language text,
  p_value text
)
returns public.restaurant_content_translations
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_value text := nullif(btrim(coalesce(p_value, '')), '');
  v_row public.restaurant_content_translations;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if p_language not in ('ar', 'en', 'de') then raise exception 'unsupported_language'; end if;
  if v_value is null then raise exception 'invalid_value'; end if;
  if p_entity_type not in (
    'product_category', 'catalog_product', 'restaurant_variant', 'restaurant_modifier',
    'restaurant_settings', 'restaurant_variant_group', 'restaurant_modifier_group'
  ) then raise exception 'invalid_entity_type'; end if;

  insert into public.restaurant_content_translations (
    company_id, entity_type, entity_id, field_name, language, value, updated_by
  ) values (
    v_company_id, p_entity_type, p_entity_id, p_field_name, p_language, v_value, auth.uid()
  )
  on conflict (entity_type, entity_id, field_name, language) do update
  set value = excluded.value,
      updated_by = auth.uid(),
      updated_at = now()
  where restaurant_content_translations.company_id = v_company_id
  returning * into v_row;
  if v_row.id is null then raise exception 'translation_forbidden'; end if;
  perform internal.restaurant_audit(v_company_id, 'UPDATE', 'restaurant_content_translations', v_row.id::text,
    jsonb_build_object('entity_type', p_entity_type, 'language', p_language, 'field_name', p_field_name));
  return v_row;
end;
$$;

create or replace function public.restaurant_menu_publish(p_version_id uuid)
returns public.restaurant_menu_versions
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_version public.restaurant_menu_versions;
  v_default_language text;
  v_missing integer;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.publish')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if not internal.restaurant_module_enabled(v_company_id)
     and not internal.super_admin_cross_company() then
    raise exception 'module_disabled';
  end if;

  select * into v_version
  from public.restaurant_menu_versions
  where id = p_version_id and company_id = v_company_id;
  if v_version.id is null then raise exception 'version_forbidden'; end if;
  if v_version.status not in ('draft', 'review') then raise exception 'version_not_publishable'; end if;

  select s.default_content_language into v_default_language
  from public.restaurant_settings s
  where s.company_id = v_company_id;
  if v_default_language is null then raise exception 'default_content_language_required'; end if;

  select count(*)::int into v_missing
  from public.restaurant_item_profiles p
  join public.catalog_products c on c.id = p.product_id
  where p.company_id = v_company_id
    and p.menu_version_id = p_version_id
    and p.is_published = true
    and c.deleted_at is null
    and (
      case
        when p.source_language = v_default_language then nullif(btrim(c.name), '') is null
        else not exists (
          select 1 from public.restaurant_content_translations t
          where t.company_id = v_company_id
            and t.entity_type = 'catalog_product'
            and t.entity_id = c.id
            and t.field_name = 'name'
            and t.language = v_default_language
        )
      end
    );
  if v_missing > 0 then raise exception 'default_language_name_required'; end if;

  update public.restaurant_menu_versions
  set status = 'archived', updated_at = now()
  where company_id = v_company_id
    and status = 'published'
    and id <> p_version_id;

  update public.restaurant_menu_versions
  set status = 'published',
      published_at = now(),
      published_by = auth.uid(),
      updated_at = now()
  where id = p_version_id
  returning * into v_version;

  perform internal.restaurant_audit(v_company_id, 'UPDATE', 'restaurant_menu_versions', v_version.id::text,
    jsonb_build_object('status', 'published', 'version_number', v_version.version_number));
  return v_version;
end;
$$;

create or replace function public.restaurant_resolve_content_text(
  p_entity_type text,
  p_entity_id uuid,
  p_field_name text,
  p_requested_language text,
  p_original text
)
returns text
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_default text;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  select s.default_content_language into v_default
  from public.restaurant_settings s
  where s.company_id = v_company_id;
  return internal.restaurant_resolve_text(
    v_company_id, p_entity_type, p_entity_id, p_field_name,
    nullif(btrim(coalesce(p_requested_language, '')), ''),
    v_default,
    p_original
  );
end;
$$;

revoke all on function public.restaurant_menu_ensure_draft() from public, anon;
revoke all on function public.restaurant_menu_category_save(uuid, text, text, integer, boolean) from public, anon;
revoke all on function public.restaurant_menu_item_save(uuid, uuid, uuid, text, text, numeric, text, text[], boolean, integer, text, boolean) from public, anon;
revoke all on function public.restaurant_menu_item_archive(uuid) from public, anon;
revoke all on function public.restaurant_variant_group_save(uuid, uuid, text, boolean, integer, integer, integer) from public, anon;
revoke all on function public.restaurant_variant_save(uuid, uuid, text, numeric, boolean, integer) from public, anon;
revoke all on function public.restaurant_modifier_group_save(uuid, uuid, text, integer, integer, integer) from public, anon;
revoke all on function public.restaurant_modifier_save(uuid, uuid, text, numeric, boolean, integer) from public, anon;
revoke all on function public.restaurant_branch_item_override_save(uuid, uuid, numeric, boolean, boolean) from public, anon;
revoke all on function public.restaurant_content_translation_save(text, uuid, text, text, text) from public, anon;
revoke all on function public.restaurant_menu_publish(uuid) from public, anon;
revoke all on function public.restaurant_resolve_content_text(text, uuid, text, text, text) from public, anon;

grant execute on function public.restaurant_menu_ensure_draft() to authenticated, service_role;
grant execute on function public.restaurant_menu_category_save(uuid, text, text, integer, boolean) to authenticated, service_role;
grant execute on function public.restaurant_menu_item_save(uuid, uuid, uuid, text, text, numeric, text, text[], boolean, integer, text, boolean) to authenticated, service_role;
grant execute on function public.restaurant_menu_item_archive(uuid) to authenticated, service_role;
grant execute on function public.restaurant_variant_group_save(uuid, uuid, text, boolean, integer, integer, integer) to authenticated, service_role;
grant execute on function public.restaurant_variant_save(uuid, uuid, text, numeric, boolean, integer) to authenticated, service_role;
grant execute on function public.restaurant_modifier_group_save(uuid, uuid, text, integer, integer, integer) to authenticated, service_role;
grant execute on function public.restaurant_modifier_save(uuid, uuid, text, numeric, boolean, integer) to authenticated, service_role;
grant execute on function public.restaurant_branch_item_override_save(uuid, uuid, numeric, boolean, boolean) to authenticated, service_role;
grant execute on function public.restaurant_content_translation_save(text, uuid, text, text, text) to authenticated, service_role;
grant execute on function public.restaurant_menu_publish(uuid) to authenticated, service_role;
grant execute on function public.restaurant_resolve_content_text(text, uuid, text, text, text) to authenticated, service_role;

-- Phase 2 isolation and list/publish continuity fixes (appended to 534)

create or replace function public.website_public_products(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_ctx record;
  v_content jsonb;
  v_ids_raw jsonb;
  v_selected uuid[] := '{}'::uuid[];
  v_use_selected boolean := false;
begin
  select * into v_ctx from internal.website_published_context(p_slug) limit 1;
  if not found or coalesce((v_ctx.sections->>'products')::boolean, false) is not true then
    return '[]'::jsonb;
  end if;

  select coalesce(p.content, '{}'::jsonb)
    into v_content
  from public.web_presence_pages p
  where p.company_id = v_ctx.company_id;

  v_ids_raw := v_content #> '{products,ids}';
  if coalesce(v_content #>> '{products,mode}', 'all') = 'selected'
     and jsonb_typeof(v_ids_raw) = 'array' then
    select coalesce(array_agg(d.id order by d.ord), '{}'::uuid[])
    into v_selected
    from (
      select e.id, min(e.ord) as ord
      from (
        select
          case
            when t.value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              then t.value::uuid
            else null
          end as id,
          t.ord
        from jsonb_array_elements_text(v_ids_raw) with ordinality as t(value, ord)
        where t.ord <= 48
      ) e
      where e.id is not null
      group by e.id
    ) d;
    v_use_selected := coalesce(cardinality(v_selected), 0) > 0;
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', item.id,
      'name', item.name,
      'description', left(coalesce(item.description, ''), 1000),
      'price', item.customer_price,
      'currency', coalesce(nullif(btrim(item.currency), ''), 'USD'),
      'imageUrl', item.image_url,
      'imageUrls', item.image_urls
    ) order by item.sort_ord nulls last, item.name, item.id)
    from (
      select
        p.id,
        p.name,
        p.description,
        sel.ord as sort_ord,
        case
          when coalesce(p.tax_percent, 0) <= 0 then p.base_price
          when coalesce(p.price_tax_mode, 'inclusive') = 'exclusive'
            then round((p.base_price * (1 + p.tax_percent / 100.0))::numeric, 2)
          else p.base_price
        end as customer_price,
        p.currency,
        (
          select img
          from unnest(p.image_urls) as img
          where img ~ '^(https://[^[:space:]]+|http://(localhost|127\.0\.0\.1)(:[0-9]+)?/storage/v1/object/public/company-branding/[^[:space:]]+)$'
          limit 1
        ) as image_url,
        coalesce((
          select jsonb_agg(photo.img order by photo.ord)
          from (
            select img, ord
            from unnest(p.image_urls) with ordinality as listed(img, ord)
            where img ~ '^(https://[^[:space:]]+|http://(localhost|127\.0\.0\.1)(:[0-9]+)?/storage/v1/object/public/company-branding/[^[:space:]]+)$'
            limit 5
          ) photo
        ), '[]'::jsonb) as image_urls
      from public.catalog_products p
      left join unnest(v_selected) with ordinality as sel(id, ord) on sel.id = p.id
      where p.company_id = v_ctx.company_id
        and p.is_active
        and p.deleted_at is null
        and p.product_type <> 'restaurant_menu'
        and (not v_use_selected or sel.id is not null)
      order by sel.ord nulls last, p.name, p.id
      limit case when v_use_selected then 48 else 24 end
    ) item
  ), '[]'::jsonb);
end;
$$;

comment on function public.website_public_products(text) is
  'Active non-restaurant catalog products for a published company website. Restaurant menu items stay on restaurant public menu RPCs.';

create or replace function internal.restaurant_menu_clone_version(
  p_company_id uuid,
  p_source_version_id uuid,
  p_target_version_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_src record;
  v_new_product_id uuid;
  v_group record;
  v_new_group_id uuid;
  v_opt record;
  v_new_opt_id uuid;
  v_mod_group record;
  v_new_mod_group_id uuid;
  v_mod record;
  v_new_mod_id uuid;
  v_map jsonb := '{}'::jsonb;
begin
  for v_src in
    select p.*, c.name, c.description, c.base_price, c.currency, c.image_urls, c.category_id, c.is_active
    from public.restaurant_item_profiles p
    join public.catalog_products c on c.id = p.product_id
    where p.company_id = p_company_id
      and p.menu_version_id = p_source_version_id
      and c.deleted_at is null
  loop
    insert into public.catalog_products (
      company_id, category_id, product_type, name, sku, description, base_price, currency,
      image_urls, is_active, created_by, updated_by
    ) values (
      p_company_id, v_src.category_id, 'restaurant_menu', v_src.name,
      'RM-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
      coalesce(v_src.description, ''), v_src.base_price, v_src.currency,
      coalesce(v_src.image_urls, '{}'::text[]), v_src.is_active, auth.uid(), auth.uid()
    )
    returning id into v_new_product_id;

    insert into public.restaurant_item_profiles (
      product_id, company_id, menu_version_id, sort_order, is_published, source_language
    ) values (
      v_new_product_id, p_company_id, p_target_version_id, v_src.sort_order, v_src.is_published, v_src.source_language
    );

    insert into public.restaurant_content_translations (
      company_id, entity_type, entity_id, field_name, language, value, updated_by
    )
    select t.company_id, t.entity_type, v_new_product_id, t.field_name, t.language, t.value, auth.uid()
    from public.restaurant_content_translations t
    where t.company_id = p_company_id
      and t.entity_type = 'catalog_product'
      and t.entity_id = v_src.product_id;

    for v_group in
      select * from public.restaurant_variant_groups
      where company_id = p_company_id and product_id = v_src.product_id
      order by sort_order
    loop
      insert into public.restaurant_variant_groups (
        company_id, product_id, name, required, min_select, max_select, sort_order
      ) values (
        p_company_id, v_new_product_id, v_group.name, v_group.required, v_group.min_select, v_group.max_select, v_group.sort_order
      ) returning id into v_new_group_id;

      for v_opt in
        select * from public.restaurant_variants
        where company_id = p_company_id and group_id = v_group.id
        order by sort_order
      loop
        insert into public.restaurant_variants (
          company_id, group_id, name, price_delta, is_available, sort_order
        ) values (
          p_company_id, v_new_group_id, v_opt.name, v_opt.price_delta, v_opt.is_available, v_opt.sort_order
        ) returning id into v_new_opt_id;
        v_map := v_map || jsonb_build_object(v_opt.id::text, v_new_opt_id::text);
      end loop;
    end loop;

    for v_mod_group in
      select * from public.restaurant_modifier_groups
      where company_id = p_company_id and product_id = v_src.product_id
      order by sort_order
    loop
      insert into public.restaurant_modifier_groups (
        company_id, product_id, name, min_select, max_select, sort_order
      ) values (
        p_company_id, v_new_product_id, v_mod_group.name, v_mod_group.min_select, v_mod_group.max_select, v_mod_group.sort_order
      ) returning id into v_new_mod_group_id;

      for v_mod in
        select * from public.restaurant_modifiers
        where company_id = p_company_id and group_id = v_mod_group.id
        order by sort_order
      loop
        insert into public.restaurant_modifiers (
          company_id, group_id, name, price, is_available, sort_order
        ) values (
          p_company_id, v_new_mod_group_id, v_mod.name, v_mod.price, v_mod.is_available, v_mod.sort_order
        ) returning id into v_new_mod_id;
        v_map := v_map || jsonb_build_object(v_mod.id::text, v_new_mod_id::text);
      end loop;
    end loop;

    insert into public.restaurant_branch_item_overrides (
      branch_id, product_id, company_id, price_override, is_available, is_listed
    )
    select o.branch_id, v_new_product_id, o.company_id, o.price_override, o.is_available, o.is_listed
    from public.restaurant_branch_item_overrides o
    where o.company_id = p_company_id and o.product_id = v_src.product_id;
  end loop;
end;
$$;

create or replace function public.restaurant_menu_ensure_draft()
returns public.restaurant_menu_versions
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.restaurant_menu_versions;
  v_published public.restaurant_menu_versions;
  v_next integer;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.company_has_permission(v_company_id, 'restaurant.menu.view')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if not internal.restaurant_module_enabled(v_company_id)
     and not internal.super_admin_cross_company() then
    raise exception 'module_disabled';
  end if;

  select * into v_row
  from public.restaurant_menu_versions
  where company_id = v_company_id
    and status = 'draft'
  order by version_number desc
  limit 1;
  if v_row.id is not null then
    return v_row;
  end if;

  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;

  select coalesce(max(version_number), 0) + 1 into v_next
  from public.restaurant_menu_versions
  where company_id = v_company_id;

  insert into public.restaurant_menu_versions (company_id, version_number, status, created_by)
  values (v_company_id, v_next, 'draft', auth.uid())
  returning * into v_row;

  select * into v_published
  from public.restaurant_menu_versions
  where company_id = v_company_id
    and status = 'published'
  order by version_number desc
  limit 1;

  if v_published.id is not null then
    perform internal.restaurant_menu_clone_version(v_company_id, v_published.id, v_row.id);
  end if;

  perform internal.restaurant_audit(
    v_company_id, 'CREATE', 'restaurant_menu_versions', v_row.id::text,
    jsonb_build_object('version_number', v_next, 'status', 'draft', 'cloned_from', v_published.id)
  );
  return v_row;
end;
$$;

create or replace function public.restaurant_menu_item_archive(p_product_id uuid)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_id uuid;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  update public.catalog_products
  set deleted_at = now(), is_active = false, updated_by = auth.uid(), updated_at = now()
  where id = p_product_id
    and company_id = v_company_id
    and product_type = 'restaurant_menu'
    and deleted_at is null
  returning id into v_id;
  if v_id is null then raise exception 'item_forbidden'; end if;
  perform internal.restaurant_audit(v_company_id, 'DELETE', 'catalog_products', p_product_id::text,
    jsonb_build_object('restaurant_menu', true));
end;
$$;

create or replace function public.restaurant_menu_list_categories()
returns setof public.product_categories
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.view')
     and not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  return query
  select c.*
  from public.product_categories c
  where c.company_id = v_company_id
    and c.deleted_at is null
    and coalesce(c.metadata->>'restaurant_menu', 'false') = 'true'
  order by c.sort_order, c.name;
end;
$$;

create or replace function public.restaurant_menu_list_items(p_menu_version_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.view')
     and not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if not exists (
    select 1 from public.restaurant_menu_versions v
    where v.id = p_menu_version_id and v.company_id = v_company_id
  ) then
    raise exception 'version_forbidden';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'product', to_jsonb(c),
      'profile', to_jsonb(p)
    ) order by p.sort_order, c.name)
    from public.restaurant_item_profiles p
    join public.catalog_products c on c.id = p.product_id
    where p.company_id = v_company_id
      and p.menu_version_id = p_menu_version_id
      and c.deleted_at is null
      and c.product_type = 'restaurant_menu'
  ), '[]'::jsonb);
end;
$$;

revoke all on function internal.restaurant_menu_clone_version(uuid, uuid, uuid) from public, anon;
revoke all on function public.restaurant_menu_list_categories() from public, anon;
revoke all on function public.restaurant_menu_list_items(uuid) from public, anon;
grant execute on function public.restaurant_menu_list_categories() to authenticated, service_role;
grant execute on function public.restaurant_menu_list_items(uuid) to authenticated, service_role;


-- Phase 2 write-safety: draft-only mutations, deletes, clear translation, clone fidelity

create or replace function internal.restaurant_menu_assert_editable_product(p_product_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_status text;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  select v.status into v_status
  from public.restaurant_item_profiles p
  join public.restaurant_menu_versions v on v.id = p.menu_version_id
  where p.product_id = p_product_id
    and p.company_id = v_company_id;
  if v_status is null then raise exception 'item_forbidden'; end if;
  if v_status not in ('draft', 'review') then raise exception 'version_not_editable'; end if;
  return p_product_id;
end;
$$;

create or replace function public.restaurant_menu_item_archive(p_product_id uuid)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_id uuid;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  perform internal.restaurant_menu_assert_editable_product(p_product_id);
  update public.catalog_products
  set deleted_at = now(), is_active = false, updated_by = auth.uid(), updated_at = now()
  where id = p_product_id
    and company_id = v_company_id
    and product_type = 'restaurant_menu'
    and deleted_at is null
  returning id into v_id;
  if v_id is null then raise exception 'item_forbidden'; end if;
  delete from public.restaurant_content_translations
  where company_id = v_company_id
    and entity_type = 'catalog_product'
    and entity_id = p_product_id;
  perform internal.restaurant_audit(v_company_id, 'DELETE', 'catalog_products', p_product_id::text,
    jsonb_build_object('restaurant_menu', true));
end;
$$;

create or replace function public.restaurant_menu_item_save(
  p_product_id uuid,
  p_menu_version_id uuid,
  p_category_id uuid,
  p_name text,
  p_description text,
  p_base_price numeric,
  p_currency text,
  p_image_urls text[],
  p_is_active boolean,
  p_sort_order integer,
  p_source_language text,
  p_is_published boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_language text := coalesce(nullif(btrim(coalesce(p_source_language, '')), ''), 'en');
  v_currency text;
  v_version public.restaurant_menu_versions;
  v_product public.catalog_products;
  v_profile public.restaurant_item_profiles;
  v_sku text;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if not internal.restaurant_module_enabled(v_company_id)
     and not internal.super_admin_cross_company() then
    raise exception 'module_disabled';
  end if;
  if v_name is null then raise exception 'invalid_name'; end if;
  if v_language not in ('ar', 'en', 'de') then raise exception 'unsupported_language'; end if;
  if p_base_price is null or p_base_price < 0 then raise exception 'invalid_price'; end if;

  select * into v_version
  from public.restaurant_menu_versions
  where id = p_menu_version_id
    and company_id = v_company_id;
  if v_version.id is null then raise exception 'version_forbidden'; end if;
  if v_version.status not in ('draft', 'review') then raise exception 'version_not_editable'; end if;

  if p_category_id is not null then
    if not exists (
      select 1 from public.product_categories c
      where c.id = p_category_id
        and c.company_id = v_company_id
        and c.deleted_at is null
        and coalesce(c.metadata->>'restaurant_menu', 'false') = 'true'
    ) then
      raise exception 'category_forbidden';
    end if;
  end if;

  select coalesce(nullif(upper(btrim(coalesce(p_currency, ''))), ''), s.default_currency, 'USD')
    into v_currency
  from public.restaurant_settings s
  where s.company_id = v_company_id;
  v_currency := coalesce(v_currency, 'USD');
  if v_currency !~ '^[A-Z]{3}$' then raise exception 'invalid_currency'; end if;

  if p_product_id is null then
    v_sku := 'RM-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12);
    insert into public.catalog_products (
      company_id, category_id, product_type, name, sku, description, base_price, currency,
      image_urls, is_active, created_by, updated_by
    ) values (
      v_company_id, p_category_id, 'restaurant_menu', v_name, v_sku, coalesce(p_description, ''),
      p_base_price, v_currency, coalesce(p_image_urls, '{}'::text[]), coalesce(p_is_active, true),
      auth.uid(), auth.uid()
    )
    returning * into v_product;

    insert into public.restaurant_item_profiles (
      product_id, company_id, menu_version_id, sort_order, is_published, source_language
    ) values (
      v_product.id, v_company_id, p_menu_version_id, coalesce(p_sort_order, 0),
      coalesce(p_is_published, false), v_language
    )
    returning * into v_profile;

    perform internal.restaurant_audit(v_company_id, 'CREATE', 'catalog_products', v_product.id::text,
      jsonb_build_object('restaurant_menu', true, 'menu_version_id', p_menu_version_id));
  else
    select * into v_profile
    from public.restaurant_item_profiles
    where product_id = p_product_id and company_id = v_company_id;
    if v_profile.product_id is null then raise exception 'item_forbidden'; end if;
    if v_profile.menu_version_id <> p_menu_version_id then raise exception 'version_not_editable'; end if;
    perform internal.restaurant_menu_assert_editable_product(p_product_id);

    update public.catalog_products
    set category_id = p_category_id,
        name = v_name,
        description = coalesce(p_description, description),
        base_price = p_base_price,
        currency = v_currency,
        image_urls = coalesce(p_image_urls, image_urls),
        is_active = coalesce(p_is_active, is_active),
        updated_by = auth.uid(),
        updated_at = now()
    where id = p_product_id
      and company_id = v_company_id
      and product_type = 'restaurant_menu'
      and deleted_at is null
    returning * into v_product;
    if v_product.id is null then raise exception 'item_forbidden'; end if;

    update public.restaurant_item_profiles
    set sort_order = coalesce(p_sort_order, sort_order),
        is_published = coalesce(p_is_published, is_published),
        source_language = v_language,
        updated_at = now()
    where product_id = p_product_id
      and company_id = v_company_id
    returning * into v_profile;

    perform internal.restaurant_audit(v_company_id, 'UPDATE', 'catalog_products', v_product.id::text,
      jsonb_build_object('restaurant_menu', true, 'menu_version_id', p_menu_version_id));
  end if;

  return jsonb_build_object('product', to_jsonb(v_product), 'profile', to_jsonb(v_profile));
end;
$$;

create or replace function public.restaurant_variant_group_save(
  p_id uuid,
  p_product_id uuid,
  p_name text,
  p_required boolean,
  p_min_select integer,
  p_max_select integer,
  p_sort_order integer
)
returns public.restaurant_variant_groups
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_row public.restaurant_variant_groups;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  perform internal.restaurant_menu_assert_editable_product(p_product_id);
  if v_name is null then raise exception 'invalid_name'; end if;
  if coalesce(p_max_select, 1) < coalesce(p_min_select, 1) then raise exception 'invalid_select_range'; end if;

  if p_id is null then
    insert into public.restaurant_variant_groups (
      company_id, product_id, name, required, min_select, max_select, sort_order
    ) values (
      v_company_id, p_product_id, v_name, coalesce(p_required, true),
      coalesce(p_min_select, 1), coalesce(p_max_select, 1), coalesce(p_sort_order, 0)
    ) returning * into v_row;
  else
    update public.restaurant_variant_groups
    set name = v_name,
        required = coalesce(p_required, required),
        min_select = coalesce(p_min_select, min_select),
        max_select = coalesce(p_max_select, max_select),
        sort_order = coalesce(p_sort_order, sort_order),
        updated_at = now()
    where id = p_id and company_id = v_company_id and product_id = p_product_id
    returning * into v_row;
    if v_row.id is null then raise exception 'variant_group_forbidden'; end if;
  end if;
  return v_row;
end;
$$;

create or replace function public.restaurant_variant_save(
  p_id uuid,
  p_group_id uuid,
  p_name text,
  p_price_delta numeric,
  p_is_available boolean,
  p_sort_order integer
)
returns public.restaurant_variants
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_group public.restaurant_variant_groups;
  v_row public.restaurant_variants;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if v_name is null then raise exception 'invalid_name'; end if;
  select * into v_group from public.restaurant_variant_groups
  where id = p_group_id and company_id = v_company_id;
  if v_group.id is null then raise exception 'variant_group_forbidden'; end if;
  perform internal.restaurant_menu_assert_editable_product(v_group.product_id);

  if p_id is null then
    insert into public.restaurant_variants (
      company_id, group_id, name, price_delta, is_available, sort_order
    ) values (
      v_company_id, p_group_id, v_name, coalesce(p_price_delta, 0),
      coalesce(p_is_available, true), coalesce(p_sort_order, 0)
    ) returning * into v_row;
  else
    update public.restaurant_variants
    set name = v_name,
        price_delta = coalesce(p_price_delta, price_delta),
        is_available = coalesce(p_is_available, is_available),
        sort_order = coalesce(p_sort_order, sort_order),
        updated_at = now()
    where id = p_id and company_id = v_company_id and group_id = p_group_id
    returning * into v_row;
    if v_row.id is null then raise exception 'variant_forbidden'; end if;
  end if;
  return v_row;
end;
$$;

create or replace function public.restaurant_modifier_group_save(
  p_id uuid,
  p_product_id uuid,
  p_name text,
  p_min_select integer,
  p_max_select integer,
  p_sort_order integer
)
returns public.restaurant_modifier_groups
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_row public.restaurant_modifier_groups;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  perform internal.restaurant_menu_assert_editable_product(p_product_id);
  if v_name is null then raise exception 'invalid_name'; end if;
  if coalesce(p_max_select, 1) < coalesce(p_min_select, 0) then raise exception 'invalid_select_range'; end if;

  if p_id is null then
    insert into public.restaurant_modifier_groups (
      company_id, product_id, name, min_select, max_select, sort_order
    ) values (
      v_company_id, p_product_id, v_name, coalesce(p_min_select, 0),
      coalesce(p_max_select, 1), coalesce(p_sort_order, 0)
    ) returning * into v_row;
  else
    update public.restaurant_modifier_groups
    set name = v_name,
        min_select = coalesce(p_min_select, min_select),
        max_select = coalesce(p_max_select, max_select),
        sort_order = coalesce(p_sort_order, sort_order),
        updated_at = now()
    where id = p_id and company_id = v_company_id and product_id = p_product_id
    returning * into v_row;
    if v_row.id is null then raise exception 'modifier_group_forbidden'; end if;
  end if;
  return v_row;
end;
$$;

create or replace function public.restaurant_modifier_save(
  p_id uuid,
  p_group_id uuid,
  p_name text,
  p_price numeric,
  p_is_available boolean,
  p_sort_order integer
)
returns public.restaurant_modifiers
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_group public.restaurant_modifier_groups;
  v_row public.restaurant_modifiers;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if v_name is null then raise exception 'invalid_name'; end if;
  if p_price is not null and p_price < 0 then raise exception 'invalid_price'; end if;
  select * into v_group from public.restaurant_modifier_groups
  where id = p_group_id and company_id = v_company_id;
  if v_group.id is null then raise exception 'modifier_group_forbidden'; end if;
  perform internal.restaurant_menu_assert_editable_product(v_group.product_id);

  if p_id is null then
    insert into public.restaurant_modifiers (
      company_id, group_id, name, price, is_available, sort_order
    ) values (
      v_company_id, p_group_id, v_name, coalesce(p_price, 0),
      coalesce(p_is_available, true), coalesce(p_sort_order, 0)
    ) returning * into v_row;
  else
    update public.restaurant_modifiers
    set name = v_name,
        price = coalesce(p_price, price),
        is_available = coalesce(p_is_available, is_available),
        sort_order = coalesce(p_sort_order, sort_order),
        updated_at = now()
    where id = p_id and company_id = v_company_id and group_id = p_group_id
    returning * into v_row;
    if v_row.id is null then raise exception 'modifier_forbidden'; end if;
  end if;
  return v_row;
end;
$$;

create or replace function public.restaurant_branch_item_override_save(
  p_branch_id uuid,
  p_product_id uuid,
  p_price_override numeric,
  p_is_available boolean,
  p_is_listed boolean
)
returns public.restaurant_branch_item_overrides
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.restaurant_branch_item_overrides;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if not internal.restaurant_can_access_branch(p_branch_id) then
    raise exception 'branch_forbidden';
  end if;
  perform internal.restaurant_menu_assert_editable_product(p_product_id);
  if p_price_override is not null and p_price_override < 0 then raise exception 'invalid_price'; end if;

  insert into public.restaurant_branch_item_overrides (
    branch_id, product_id, company_id, price_override, is_available, is_listed
  ) values (
    p_branch_id, p_product_id, v_company_id, p_price_override,
    coalesce(p_is_available, true), coalesce(p_is_listed, true)
  )
  on conflict (branch_id, product_id) do update
  set price_override = excluded.price_override,
      is_available = excluded.is_available,
      is_listed = excluded.is_listed,
      updated_at = now()
  returning * into v_row;
  return v_row;
end;
$$;

create or replace function public.restaurant_variant_group_delete(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.restaurant_variant_groups;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  select * into v_row from public.restaurant_variant_groups
  where id = p_id and company_id = v_company_id;
  if v_row.id is null then raise exception 'variant_group_forbidden'; end if;
  perform internal.restaurant_menu_assert_editable_product(v_row.product_id);
  delete from public.restaurant_content_translations
  where company_id = v_company_id
    and entity_type in ('restaurant_variant_group', 'restaurant_variant')
    and (
      entity_id = p_id
      or entity_id in (select id from public.restaurant_variants where group_id = p_id)
    );
  delete from public.restaurant_variant_groups where id = p_id and company_id = v_company_id;
  perform internal.restaurant_audit(v_company_id, 'DELETE', 'restaurant_variant_groups', p_id::text, '{}'::jsonb);
end;
$$;

create or replace function public.restaurant_variant_delete(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.restaurant_variants;
  v_group public.restaurant_variant_groups;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  select * into v_row from public.restaurant_variants
  where id = p_id and company_id = v_company_id;
  if v_row.id is null then raise exception 'variant_forbidden'; end if;
  select * into v_group from public.restaurant_variant_groups
  where id = v_row.group_id and company_id = v_company_id;
  if v_group.id is null then raise exception 'variant_group_forbidden'; end if;
  perform internal.restaurant_menu_assert_editable_product(v_group.product_id);
  delete from public.restaurant_content_translations
  where company_id = v_company_id and entity_type = 'restaurant_variant' and entity_id = p_id;
  delete from public.restaurant_variants where id = p_id and company_id = v_company_id;
  perform internal.restaurant_audit(v_company_id, 'DELETE', 'restaurant_variants', p_id::text, '{}'::jsonb);
end;
$$;

create or replace function public.restaurant_modifier_group_delete(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.restaurant_modifier_groups;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  select * into v_row from public.restaurant_modifier_groups
  where id = p_id and company_id = v_company_id;
  if v_row.id is null then raise exception 'modifier_group_forbidden'; end if;
  perform internal.restaurant_menu_assert_editable_product(v_row.product_id);
  delete from public.restaurant_content_translations
  where company_id = v_company_id
    and entity_type in ('restaurant_modifier_group', 'restaurant_modifier')
    and (
      entity_id = p_id
      or entity_id in (select id from public.restaurant_modifiers where group_id = p_id)
    );
  delete from public.restaurant_modifier_groups where id = p_id and company_id = v_company_id;
  perform internal.restaurant_audit(v_company_id, 'DELETE', 'restaurant_modifier_groups', p_id::text, '{}'::jsonb);
end;
$$;

create or replace function public.restaurant_modifier_delete(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.restaurant_modifiers;
  v_group public.restaurant_modifier_groups;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  select * into v_row from public.restaurant_modifiers
  where id = p_id and company_id = v_company_id;
  if v_row.id is null then raise exception 'modifier_forbidden'; end if;
  select * into v_group from public.restaurant_modifier_groups
  where id = v_row.group_id and company_id = v_company_id;
  if v_group.id is null then raise exception 'modifier_group_forbidden'; end if;
  perform internal.restaurant_menu_assert_editable_product(v_group.product_id);
  delete from public.restaurant_content_translations
  where company_id = v_company_id and entity_type = 'restaurant_modifier' and entity_id = p_id;
  delete from public.restaurant_modifiers where id = p_id and company_id = v_company_id;
  perform internal.restaurant_audit(v_company_id, 'DELETE', 'restaurant_modifiers', p_id::text, '{}'::jsonb);
end;
$$;

create or replace function public.restaurant_content_translation_clear(
  p_entity_type text,
  p_entity_id uuid,
  p_field_name text,
  p_language text
)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_deleted integer;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if p_language not in ('ar', 'en', 'de') then raise exception 'unsupported_language'; end if;
  if p_entity_type not in (
    'product_category', 'catalog_product', 'restaurant_variant', 'restaurant_modifier',
    'restaurant_settings', 'restaurant_variant_group', 'restaurant_modifier_group'
  ) then raise exception 'invalid_entity_type'; end if;

  if p_entity_type = 'catalog_product' then
    perform internal.restaurant_menu_assert_editable_product(p_entity_id);
  end if;

  delete from public.restaurant_content_translations
  where company_id = v_company_id
    and entity_type = p_entity_type
    and entity_id = p_entity_id
    and field_name = p_field_name
    and language = p_language;
  get diagnostics v_deleted = row_count;
  if v_deleted > 0 then
    perform internal.restaurant_audit(v_company_id, 'DELETE', 'restaurant_content_translations', p_entity_id::text,
      jsonb_build_object('entity_type', p_entity_type, 'language', p_language, 'field_name', p_field_name));
  end if;
end;
$$;

create or replace function internal.restaurant_menu_clone_version(
  p_company_id uuid,
  p_source_version_id uuid,
  p_target_version_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_src record;
  v_new_product_id uuid;
  v_group record;
  v_new_group_id uuid;
  v_opt record;
  v_new_opt_id uuid;
  v_mod_group record;
  v_new_mod_group_id uuid;
  v_mod record;
  v_new_mod_id uuid;
begin
  for v_src in
    select p.*, c.name, c.description, c.base_price, c.currency, c.image_urls, c.category_id, c.is_active
    from public.restaurant_item_profiles p
    join public.catalog_products c on c.id = p.product_id
    where p.company_id = p_company_id
      and p.menu_version_id = p_source_version_id
      and c.deleted_at is null
  loop
    insert into public.catalog_products (
      company_id, category_id, product_type, name, sku, description, base_price, currency,
      image_urls, is_active, created_by, updated_by
    ) values (
      p_company_id, v_src.category_id, 'restaurant_menu', v_src.name,
      'RM-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
      coalesce(v_src.description, ''), v_src.base_price, v_src.currency,
      coalesce(v_src.image_urls, '{}'::text[]), v_src.is_active, auth.uid(), auth.uid()
    )
    returning id into v_new_product_id;

    insert into public.restaurant_item_profiles (
      product_id, company_id, menu_version_id, sort_order, is_published, source_language
    ) values (
      v_new_product_id, p_company_id, p_target_version_id, v_src.sort_order, v_src.is_published, v_src.source_language
    );

    insert into public.restaurant_content_translations (
      company_id, entity_type, entity_id, field_name, language, value, updated_by
    )
    select t.company_id, t.entity_type, v_new_product_id, t.field_name, t.language, t.value, auth.uid()
    from public.restaurant_content_translations t
    where t.company_id = p_company_id
      and t.entity_type = 'catalog_product'
      and t.entity_id = v_src.product_id;

    for v_group in
      select * from public.restaurant_variant_groups
      where company_id = p_company_id and product_id = v_src.product_id
      order by sort_order
    loop
      insert into public.restaurant_variant_groups (
        company_id, product_id, name, required, min_select, max_select, sort_order
      ) values (
        p_company_id, v_new_product_id, v_group.name, v_group.required, v_group.min_select, v_group.max_select, v_group.sort_order
      ) returning id into v_new_group_id;

      insert into public.restaurant_content_translations (
        company_id, entity_type, entity_id, field_name, language, value, updated_by
      )
      select t.company_id, t.entity_type, v_new_group_id, t.field_name, t.language, t.value, auth.uid()
      from public.restaurant_content_translations t
      where t.company_id = p_company_id
        and t.entity_type = 'restaurant_variant_group'
        and t.entity_id = v_group.id;

      for v_opt in
        select * from public.restaurant_variants
        where company_id = p_company_id and group_id = v_group.id
        order by sort_order
      loop
        insert into public.restaurant_variants (
          company_id, group_id, name, price_delta, is_available, sort_order
        ) values (
          p_company_id, v_new_group_id, v_opt.name, v_opt.price_delta, v_opt.is_available, v_opt.sort_order
        ) returning id into v_new_opt_id;

        insert into public.restaurant_content_translations (
          company_id, entity_type, entity_id, field_name, language, value, updated_by
        )
        select t.company_id, t.entity_type, v_new_opt_id, t.field_name, t.language, t.value, auth.uid()
        from public.restaurant_content_translations t
        where t.company_id = p_company_id
          and t.entity_type = 'restaurant_variant'
          and t.entity_id = v_opt.id;
      end loop;
    end loop;

    for v_mod_group in
      select * from public.restaurant_modifier_groups
      where company_id = p_company_id and product_id = v_src.product_id
      order by sort_order
    loop
      insert into public.restaurant_modifier_groups (
        company_id, product_id, name, min_select, max_select, sort_order
      ) values (
        p_company_id, v_new_product_id, v_mod_group.name, v_mod_group.min_select, v_mod_group.max_select, v_mod_group.sort_order
      ) returning id into v_new_mod_group_id;

      insert into public.restaurant_content_translations (
        company_id, entity_type, entity_id, field_name, language, value, updated_by
      )
      select t.company_id, t.entity_type, v_new_mod_group_id, t.field_name, t.language, t.value, auth.uid()
      from public.restaurant_content_translations t
      where t.company_id = p_company_id
        and t.entity_type = 'restaurant_modifier_group'
        and t.entity_id = v_mod_group.id;

      for v_mod in
        select * from public.restaurant_modifiers
        where company_id = p_company_id and group_id = v_mod_group.id
        order by sort_order
      loop
        insert into public.restaurant_modifiers (
          company_id, group_id, name, price, is_available, sort_order
        ) values (
          p_company_id, v_new_mod_group_id, v_mod.name, v_mod.price, v_mod.is_available, v_mod.sort_order
        ) returning id into v_new_mod_id;

        insert into public.restaurant_content_translations (
          company_id, entity_type, entity_id, field_name, language, value, updated_by
        )
        select t.company_id, t.entity_type, v_new_mod_id, t.field_name, t.language, t.value, auth.uid()
        from public.restaurant_content_translations t
        where t.company_id = p_company_id
          and t.entity_type = 'restaurant_modifier'
          and t.entity_id = v_mod.id;
      end loop;
    end loop;

    insert into public.restaurant_branch_item_overrides (
      branch_id, product_id, company_id, price_override, is_available, is_listed
    )
    select o.branch_id, v_new_product_id, o.company_id, o.price_override, o.is_available, o.is_listed
    from public.restaurant_branch_item_overrides o
    where o.company_id = p_company_id and o.product_id = v_src.product_id;
  end loop;
end;
$$;

revoke all on function public.restaurant_variant_group_delete(uuid) from public, anon;
revoke all on function public.restaurant_variant_delete(uuid) from public, anon;
revoke all on function public.restaurant_modifier_group_delete(uuid) from public, anon;
revoke all on function public.restaurant_modifier_delete(uuid) from public, anon;
revoke all on function public.restaurant_content_translation_clear(text, uuid, text, text) from public, anon;
grant execute on function public.restaurant_variant_group_delete(uuid) to authenticated, service_role;
grant execute on function public.restaurant_variant_delete(uuid) to authenticated, service_role;
grant execute on function public.restaurant_modifier_group_delete(uuid) to authenticated, service_role;
grant execute on function public.restaurant_modifier_delete(uuid) to authenticated, service_role;
grant execute on function public.restaurant_content_translation_clear(text, uuid, text, text) to authenticated, service_role;

do $$
declare
  v_missing integer;
begin
  select count(*)::int into v_missing
  from (values
    ('restaurant.menu.view'),
    ('restaurant.menu.edit'),
    ('restaurant.menu.publish')
  ) as required(code)
  where not exists (select 1 from public.permissions p where p.code = required.code);
  if v_missing <> 0 then
    raise exception '534 fail-closed: missing restaurant menu permissions';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'catalog_products'
  ) then
    raise exception '534 fail-closed: catalog_products missing';
  end if;
end $$;
