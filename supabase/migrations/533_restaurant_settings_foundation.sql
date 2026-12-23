-- =============================================================================
-- 533 — Restaurant settings foundation (Phase 1)
-- =============================================================================
-- Reuses companies and branches. Does not create restaurants, restaurant_branches,
-- customers, or website tables. No company receives a settings row automatically.
-- Feature restaurants is defined and left disabled until a company is entitled.
-- Online payment provider, phone identity linking, promotions, and automatic
-- branch selection are intentionally absent.
-- =============================================================================

alter table public.branches
  add column if not exists latitude numeric(9,6),
  add column if not exists longitude numeric(9,6);

alter table public.branches
  drop constraint if exists branches_latitude_range,
  drop constraint if exists branches_longitude_range;

alter table public.branches
  add constraint branches_latitude_range
    check (latitude is null or (latitude >= -90 and latitude <= 90)),
  add constraint branches_longitude_range
    check (longitude is null or (longitude >= -180 and longitude <= 180));

comment on column public.branches.latitude is
  'Optional restaurant branch latitude. Null for existing branches. Not used for automatic branch selection.';
comment on column public.branches.longitude is
  'Optional restaurant branch longitude. Null for existing branches. Not used for automatic branch selection.';

create table if not exists public.restaurant_settings (
  company_id uuid primary key references public.companies(id) on delete cascade,
  enabled boolean not null default false,
  business_type text not null default 'restaurant'
    check (business_type in ('restaurant', 'cafe')),
  default_currency text,
  default_content_language text
    check (default_content_language is null or default_content_language in ('ar', 'en', 'de')),
  tax_mode text
    check (tax_mode is null or tax_mode in ('inclusive', 'exclusive')),
  tax_percent numeric(6,3) not null default 0
    check (tax_percent >= 0 and tax_percent <= 100),
  cart_ttl_minutes integer
    check (cart_ttl_minutes is null or cart_ttl_minutes > 0),
  logo_path text,
  description text,
  ordering_instructions text,
  status text not null default 'active'
    check (status in ('active', 'disabled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint restaurant_settings_currency_format
    check (default_currency is null or default_currency ~ '^[A-Z]{3}$')
);

comment on table public.restaurant_settings is
  'Optional restaurant module settings for an existing company. No row is created until the company saves settings.';
comment on column public.restaurant_settings.default_content_language is
  'Restaurant content language. Null until chosen. Not inferred from country.';
comment on column public.restaurant_settings.cart_ttl_minutes is
  'Cart lifetime in minutes. Null until a product default is chosen.';

create table if not exists public.restaurant_branch_settings (
  branch_id uuid primary key references public.branches(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  accepting_orders boolean not null default false,
  hours jsonb not null default '{}'::jsonb,
  delivery_enabled boolean not null default false,
  pickup_enabled boolean not null default false,
  cod_enabled boolean not null default false,
  online_payment_enabled boolean not null default false,
  assignment_strategy text not null default 'manual'
    check (assignment_strategy in ('manual', 'round_robin', 'quota')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint restaurant_branch_settings_hours_object
    check (jsonb_typeof(hours) = 'object'),
  constraint restaurant_branch_settings_online_payment_deferred
    check (online_payment_enabled = false)
);

comment on table public.restaurant_branch_settings is
  'Per-branch restaurant operating settings. Branch identity stays on public.branches.';
comment on column public.restaurant_branch_settings.online_payment_enabled is
  'Remains false until the initial online payment provider decision is closed.';
comment on column public.restaurant_branch_settings.hours is
  'Branch ordering hours keyed by weekday. Evaluated later with branches.timezone.';

create index if not exists idx_restaurant_branch_settings_company
  on public.restaurant_branch_settings (company_id, branch_id);

drop trigger if exists restaurant_settings_updated_at on public.restaurant_settings;
create trigger restaurant_settings_updated_at
  before update on public.restaurant_settings
  for each row execute function public.set_updated_at();

drop trigger if exists restaurant_branch_settings_updated_at on public.restaurant_branch_settings;
create trigger restaurant_branch_settings_updated_at
  before update on public.restaurant_branch_settings
  for each row execute function public.set_updated_at();

create or replace function internal.restaurant_branch_settings_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company_id uuid;
begin
  select b.company_id into v_company_id
  from public.branches b
  where b.id = new.branch_id
    and b.deleted_at is null;

  if v_company_id is null then
    raise exception 'restaurant branch must belong to an active branch';
  end if;

  if tg_op = 'UPDATE' and new.branch_id is distinct from old.branch_id then
    raise exception 'restaurant_branch_settings.branch_id is immutable';
  end if;

  if tg_op = 'UPDATE' and new.company_id is distinct from old.company_id then
    raise exception 'restaurant_branch_settings.company_id is immutable';
  end if;

  new.company_id := v_company_id;
  new.online_payment_enabled := false;
  return new;
end;
$$;

drop trigger if exists restaurant_branch_settings_guard on public.restaurant_branch_settings;
create trigger restaurant_branch_settings_guard
  before insert or update on public.restaurant_branch_settings
  for each row execute function internal.restaurant_branch_settings_guard();

create or replace function internal.restaurant_settings_guard()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'UPDATE' and new.company_id is distinct from old.company_id then
    raise exception 'restaurant_settings.company_id is immutable';
  end if;
  return new;
end;
$$;

drop trigger if exists restaurant_settings_guard on public.restaurant_settings;
create trigger restaurant_settings_guard
  before update on public.restaurant_settings
  for each row execute function internal.restaurant_settings_guard();

insert into public.feature_definitions (
  code, category, label, description, default_enabled, is_billable, requires_subscription, sort_order, is_active
)
values (
  'restaurants',
  'operations',
  'Restaurants and Cafes',
  'Restaurant settings, branch ordering configuration, and later restaurant operations.',
  false,
  true,
  true,
  78,
  true
)
on conflict (code) do update
set category = excluded.category,
    label = excluded.label,
    description = excluded.description,
    default_enabled = excluded.default_enabled,
    is_billable = excluded.is_billable,
    requires_subscription = excluded.requires_subscription,
    sort_order = excluded.sort_order,
    is_active = excluded.is_active;

insert into public.feature_flags (feature_code, label, is_globally_enabled)
select 'restaurants', 'Restaurants and Cafes', true
where not exists (
  select 1 from public.feature_flags f where f.feature_code = 'restaurants'
);

insert into public.permissions (code, category, module, action, description)
values
  ('restaurant.settings.view', 'Restaurants', 'Restaurants', 'View', 'View restaurant settings and branch ordering configuration'),
  ('restaurant.settings.manage', 'Restaurants', 'Restaurants', 'Manage', 'Manage restaurant settings and branch ordering configuration')
on conflict (code) do update
set category = excluded.category,
    module = excluded.module,
    action = excluded.action,
    description = excluded.description,
    updated_at = now();

insert into public.feature_definition_permissions (feature_code, permission_code)
values
  ('restaurants', 'restaurant.settings.view'),
  ('restaurants', 'restaurant.settings.manage')
on conflict (feature_code, permission_code) do nothing;

insert into public.platform_role_template_permissions (template_key, permission_code)
select v.template_key, v.permission_code
from (
  values
    ('admin', 'restaurant.settings.view'),
    ('admin', 'restaurant.settings.manage'),
    ('manager', 'restaurant.settings.view'),
    ('manager', 'restaurant.settings.manage')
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
  and p.code in ('restaurant.settings.view', 'restaurant.settings.manage')
on conflict do nothing;

create or replace function internal.restaurant_hours_are_valid(p_hours jsonb)
returns boolean
language plpgsql
immutable
as $$
declare
  v_key text;
  v_day jsonb;
  v_closed boolean;
  v_open text;
  v_close text;
begin
  if p_hours is null or jsonb_typeof(p_hours) <> 'object' then
    return false;
  end if;

  for v_key, v_day in
    select key, value from jsonb_each(p_hours)
  loop
    if v_key not in ('sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday') then
      return false;
    end if;
    if jsonb_typeof(v_day) <> 'object' then
      return false;
    end if;
    if v_day ? 'closed' and jsonb_typeof(v_day -> 'closed') <> 'boolean' then
      return false;
    end if;

    v_closed := coalesce((v_day ->> 'closed')::boolean, false);
    v_open := coalesce(v_day ->> 'open', '');
    v_close := coalesce(v_day ->> 'close', '');

    if not v_closed then
      if v_open !~ '^([01]\d|2[0-3]):[0-5]\d$' or v_close !~ '^([01]\d|2[0-3]):[0-5]\d$' then
        return false;
      end if;
    elsif (v_open <> '' and v_open !~ '^([01]\d|2[0-3]):[0-5]\d$')
       or (v_close <> '' and v_close !~ '^([01]\d|2[0-3]):[0-5]\d$') then
      return false;
    end if;
  end loop;

  return true;
end;
$$;

create or replace function internal.restaurant_can_access_branch(p_branch_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, internal
as $$
  select exists (
    select 1
    from public.branches b
    where b.id = p_branch_id
      and b.deleted_at is null
      and (
        internal.super_admin_cross_company()
        or (
          b.company_id = internal.current_company_id()
          and (
            internal.company_has_permission(b.company_id, 'restaurant.settings.manage')
            or (
              internal.company_has_permission(b.company_id, 'restaurant.settings.view')
              and (
                b.manager_user_id = auth.uid()
                or exists (
                  select 1
                  from public.user_branch_assignments a
                  where a.branch_id = b.id
                    and a.user_id = auth.uid()
                    and a.company_id = b.company_id
                )
              )
            )
          )
        )
      )
  );
$$;

comment on function internal.restaurant_can_access_branch(uuid) is
  'Restaurant branch scope. settings.manage sees every company branch. settings.view sees assigned or managed branches only.';

revoke all on function internal.restaurant_branch_settings_guard() from public, anon;
revoke all on function internal.restaurant_settings_guard() from public, anon;
revoke all on function internal.restaurant_hours_are_valid(jsonb) from public, anon;
revoke all on function internal.restaurant_can_access_branch(uuid) from public, anon;
grant execute on function internal.restaurant_can_access_branch(uuid) to authenticated, service_role;

alter table public.restaurant_settings enable row level security;
alter table public.restaurant_branch_settings enable row level security;

drop policy if exists restaurant_settings_select on public.restaurant_settings;
create policy restaurant_settings_select on public.restaurant_settings
  for select to authenticated
  using (
    internal.super_admin_cross_company()
    or (
      company_id = internal.current_company_id()
      and (
        internal.company_has_permission(company_id, 'restaurant.settings.view')
        or internal.company_has_permission(company_id, 'restaurant.settings.manage')
      )
    )
  );

drop policy if exists restaurant_branch_settings_select on public.restaurant_branch_settings;
create policy restaurant_branch_settings_select on public.restaurant_branch_settings
  for select to authenticated
  using (
    internal.restaurant_can_access_branch(branch_id)
  );

revoke all on table public.restaurant_settings from public, anon, authenticated;
revoke all on table public.restaurant_branch_settings from public, anon, authenticated;
grant select on table public.restaurant_settings to authenticated;
grant select on table public.restaurant_branch_settings to authenticated;
grant select, insert, update, delete on table public.restaurant_settings to service_role;
grant select, insert, update, delete on table public.restaurant_branch_settings to service_role;

create or replace function public.restaurant_settings_save(
  p_enabled boolean,
  p_business_type text,
  p_default_currency text,
  p_default_content_language text,
  p_tax_mode text,
  p_tax_percent numeric,
  p_cart_ttl_minutes integer,
  p_description text,
  p_ordering_instructions text
)
returns public.restaurant_settings
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.restaurant_settings;
  v_currency text := nullif(upper(btrim(coalesce(p_default_currency, ''))), '');
  v_language text := nullif(btrim(coalesce(p_default_content_language, '')), '');
  v_tax_mode text := nullif(btrim(coalesce(p_tax_mode, '')), '');
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.settings.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_settings_forbidden';
  end if;
  if internal.super_admin_cross_company() and v_company_id is null then
    raise exception 'company_required';
  end if;
  if coalesce(p_business_type, '') not in ('restaurant', 'cafe') then
    raise exception 'invalid_business_type';
  end if;
  if v_language is not null and v_language not in ('ar', 'en', 'de') then
    raise exception 'unsupported_language';
  end if;
  if v_tax_mode is not null and v_tax_mode not in ('inclusive', 'exclusive') then
    raise exception 'invalid_tax_mode';
  end if;
  if p_tax_percent is null or p_tax_percent < 0 or p_tax_percent > 100 then
    raise exception 'invalid_tax_percent';
  end if;
  if p_cart_ttl_minutes is not null and p_cart_ttl_minutes <= 0 then
    raise exception 'invalid_cart_ttl';
  end if;
  if v_currency is not null and v_currency !~ '^[A-Z]{3}$' then
    raise exception 'invalid_currency';
  end if;

  insert into public.restaurant_settings (
    company_id, enabled, business_type, default_currency, default_content_language,
    tax_mode, tax_percent, cart_ttl_minutes, description, ordering_instructions, status
  ) values (
    v_company_id,
    coalesce(p_enabled, false),
    p_business_type,
    v_currency,
    v_language,
    v_tax_mode,
    p_tax_percent,
    p_cart_ttl_minutes,
    nullif(btrim(coalesce(p_description, '')), ''),
    nullif(btrim(coalesce(p_ordering_instructions, '')), ''),
    case when coalesce(p_enabled, false) then 'active' else 'disabled' end
  )
  on conflict (company_id) do update
  set enabled = excluded.enabled,
      business_type = excluded.business_type,
      default_currency = excluded.default_currency,
      default_content_language = excluded.default_content_language,
      tax_mode = excluded.tax_mode,
      tax_percent = excluded.tax_percent,
      cart_ttl_minutes = excluded.cart_ttl_minutes,
      description = excluded.description,
      ordering_instructions = excluded.ordering_instructions,
      status = excluded.status,
      updated_at = now()
  returning * into v_row;

  return v_row;
end;
$$;

create or replace function public.restaurant_branch_settings_save(
  p_branch_id uuid,
  p_accepting_orders boolean,
  p_hours jsonb,
  p_delivery_enabled boolean,
  p_pickup_enabled boolean,
  p_cod_enabled boolean
)
returns public.restaurant_branch_settings
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_branch_company uuid;
  v_row public.restaurant_branch_settings;
  v_hours jsonb := coalesce(p_hours, '{}'::jsonb);
begin
  if v_company_id is null or p_branch_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.settings.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_settings_forbidden';
  end if;

  select b.company_id into v_branch_company
  from public.branches b
  where b.id = p_branch_id
    and b.deleted_at is null;

  if v_branch_company is null or v_branch_company <> v_company_id then
    raise exception 'branch_forbidden';
  end if;
  if not internal.restaurant_can_access_branch(p_branch_id) then
    raise exception 'branch_forbidden';
  end if;
  if not internal.restaurant_hours_are_valid(v_hours) then
    raise exception 'invalid_hours';
  end if;

  insert into public.restaurant_branch_settings (
    branch_id, company_id, accepting_orders, hours, delivery_enabled, pickup_enabled,
    cod_enabled, online_payment_enabled, assignment_strategy
  ) values (
    p_branch_id,
    v_company_id,
    coalesce(p_accepting_orders, false),
    v_hours,
    coalesce(p_delivery_enabled, false),
    coalesce(p_pickup_enabled, false),
    coalesce(p_cod_enabled, false),
    false,
    'manual'
  )
  on conflict (branch_id) do update
  set accepting_orders = excluded.accepting_orders,
      hours = excluded.hours,
      delivery_enabled = excluded.delivery_enabled,
      pickup_enabled = excluded.pickup_enabled,
      cod_enabled = excluded.cod_enabled,
      online_payment_enabled = false,
      updated_at = now()
  returning * into v_row;

  return v_row;
end;
$$;

create or replace function public.restaurant_branch_coordinates_save(
  p_branch_id uuid,
  p_latitude numeric,
  p_longitude numeric
)
returns public.branches
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.branches;
begin
  if v_company_id is null or p_branch_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.settings.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_settings_forbidden';
  end if;
  if (p_latitude is null) <> (p_longitude is null) then
    raise exception 'invalid_coordinates';
  end if;
  if p_latitude is not null and (p_latitude < -90 or p_latitude > 90) then
    raise exception 'invalid_coordinates';
  end if;
  if p_longitude is not null and (p_longitude < -180 or p_longitude > 180) then
    raise exception 'invalid_coordinates';
  end if;
  if not internal.restaurant_can_access_branch(p_branch_id) then
    raise exception 'branch_forbidden';
  end if;

  update public.branches
  set latitude = p_latitude,
      longitude = p_longitude,
      updated_at = now()
  where id = p_branch_id
    and company_id = v_company_id
    and deleted_at is null
  returning * into v_row;

  if v_row.id is null then
    raise exception 'branch_forbidden';
  end if;
  return v_row;
end;
$$;

create or replace function public.restaurant_accessible_branches()
returns table (
  id uuid,
  name text,
  timezone text,
  latitude numeric,
  longitude numeric
)
language sql
stable
security definer
set search_path = public, internal
as $$
  select b.id, b.name, b.timezone, b.latitude, b.longitude
  from public.branches b
  where b.deleted_at is null
    and b.company_id = internal.current_company_id()
    and internal.restaurant_can_access_branch(b.id)
  order by b.name;
$$;

revoke all on function public.restaurant_accessible_branches() from public, anon;
grant execute on function public.restaurant_accessible_branches() to authenticated, service_role;

revoke all on function public.restaurant_settings_save(boolean, text, text, text, text, numeric, integer, text, text) from public, anon;
revoke all on function public.restaurant_branch_settings_save(uuid, boolean, jsonb, boolean, boolean, boolean) from public, anon;
revoke all on function public.restaurant_branch_coordinates_save(uuid, numeric, numeric) from public, anon;
grant execute on function public.restaurant_settings_save(boolean, text, text, text, text, numeric, integer, text, text) to authenticated, service_role;
grant execute on function public.restaurant_branch_settings_save(uuid, boolean, jsonb, boolean, boolean, boolean) to authenticated, service_role;
grant execute on function public.restaurant_branch_coordinates_save(uuid, numeric, numeric) to authenticated, service_role;

do $$
declare
  v_missing integer;
begin
  if not exists (select 1 from public.feature_definitions f where f.code = 'restaurants') then
    raise exception '533 fail-closed: missing restaurants feature';
  end if;
  select count(*)::int into v_missing
  from (values ('restaurant.settings.view'), ('restaurant.settings.manage')) as required(code)
  where not exists (select 1 from public.permissions p where p.code = required.code);
  if v_missing <> 0 then
    raise exception '533 fail-closed: missing restaurant permissions';
  end if;
end $$;
