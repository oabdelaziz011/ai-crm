-- =============================================================================
-- 536 — Restaurant ordering engine (Phase 4)
-- =============================================================================
-- Carts, delivery zones, and orders for an existing company branch.
-- Does not reuse or alter sales order tables or company delivery zones.
-- Does not enable online payment, channel integrations, or promotions.
-- source_channel is a stored label only. No WhatsApp, Messenger, Instagram,
-- or public API adapter is created here.
-- Guest contact is a snapshot and never a verified customer link.
-- Changing content_language must not clear cart items.
-- Prices are computed in the database. Client prices are ignored.
-- payment_status paid is only reached from cod_pending after cash collection.
-- A provider-confirmed paid state is out of scope. Online payment stays off.
-- =============================================================================

create table if not exists public.restaurant_delivery_zones (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  name text not null check (char_length(trim(name)) > 0),
  delivery_fee numeric(12,2) not null check (delivery_fee >= 0),
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_restaurant_delivery_zones_branch_name
  on public.restaurant_delivery_zones (company_id, branch_id, lower(name));

create index if not exists idx_restaurant_delivery_zones_branch
  on public.restaurant_delivery_zones (company_id, branch_id, sort_order);

comment on table public.restaurant_delivery_zones is
  'Branch delivery zones and fees. Not company_delivery_zones.';

create table if not exists public.restaurant_carts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  customer_id uuid,
  guest_contact jsonb,
  session_key text,
  source_channel text not null default 'internal'
    check (source_channel in ('internal', 'website', 'whatsapp', 'messenger', 'instagram', 'api')),
  fulfillment_method text
    check (fulfillment_method is null or fulfillment_method in ('pickup', 'delivery')),
  delivery_zone_id uuid references public.restaurant_delivery_zones(id) on delete set null,
  delivery_address jsonb,
  currency char(3) not null default 'USD',
  content_language text
    check (content_language is null or content_language in ('ar', 'en', 'de')),
  status text not null default 'open'
    check (status in ('open', 'confirmed', 'expired', 'abandoned')),
  expires_at timestamptz not null,
  last_priced_at timestamptz,
  last_pricing_breakdown jsonb,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint restaurant_carts_currency_format
    check (currency ~ '^[A-Z]{3}$'),
  constraint restaurant_carts_session_key_present
    check (session_key is null or char_length(session_key) > 0),
  constraint restaurant_carts_guest_contact_shape
    check (
      guest_contact is null
      or (
        jsonb_typeof(guest_contact) = 'object'
        and (guest_contact - 'name' - 'phone' - 'email') = '{}'::jsonb
      )
    ),
  constraint restaurant_carts_delivery_address_object
    check (delivery_address is null or jsonb_typeof(delivery_address) = 'object'),
  constraint restaurant_carts_pricing_object
    check (last_pricing_breakdown is null or jsonb_typeof(last_pricing_breakdown) = 'object')
);

comment on column public.restaurant_carts.customer_id is
  'Set only for a verified customer link. Guest checkout leaves this null. Phone numbers in guest_contact are not looked up.';

comment on column public.restaurant_carts.guest_contact is
  'Contact snapshot {name, phone, email}. Never implies a verified customer identity and never sets customer_id.';

comment on column public.restaurant_carts.session_key is
  'Opaque ownership token for a guest or internal session. Possession matches the cart. It is not a customer id.';

comment on column public.restaurant_carts.content_language is
  'Stored content language preference. Changing content_language must not clear cart items.';

comment on column public.restaurant_carts.source_channel is
  'Origin label only. This phase does not integrate website, WhatsApp, Messenger, Instagram, or an external API.';

create index if not exists idx_restaurant_carts_company_status
  on public.restaurant_carts (company_id, status);

create index if not exists idx_restaurant_carts_session_key
  on public.restaurant_carts (session_key)
  where session_key is not null;

create index if not exists idx_restaurant_carts_expires_at
  on public.restaurant_carts (expires_at);

create table if not exists public.restaurant_cart_items (
  id uuid primary key default gen_random_uuid(),
  cart_id uuid not null references public.restaurant_carts(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  product_id uuid not null references public.catalog_products(id),
  quantity integer not null check (quantity > 0 and quantity <= 99),
  variant_id uuid references public.restaurant_variants(id),
  special_instructions text,
  item_notes text,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_restaurant_cart_items_cart
  on public.restaurant_cart_items (cart_id, sort_order);

create index if not exists idx_restaurant_cart_items_company
  on public.restaurant_cart_items (company_id, product_id);

create table if not exists public.restaurant_cart_item_modifiers (
  cart_item_id uuid not null references public.restaurant_cart_items(id) on delete cascade,
  modifier_id uuid not null references public.restaurant_modifiers(id),
  company_id uuid not null references public.companies(id) on delete cascade,
  primary key (cart_item_id, modifier_id)
);

create index if not exists idx_restaurant_cart_item_modifiers_company
  on public.restaurant_cart_item_modifiers (company_id, modifier_id);

create table if not exists public.restaurant_orders (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  order_number text not null check (char_length(trim(order_number)) > 0),
  cart_id uuid,
  customer_id uuid,
  guest_contact jsonb,
  source_channel text not null
    check (source_channel in ('internal', 'website', 'whatsapp', 'messenger', 'instagram', 'api')),
  fulfillment_method text not null
    check (fulfillment_method in ('pickup', 'delivery')),
  delivery_zone_id uuid,
  delivery_address_snapshot jsonb,
  currency char(3) not null,
  subtotal numeric(12,2) not null check (subtotal >= 0),
  delivery_fee numeric(12,2) not null check (delivery_fee >= 0),
  tax_amount numeric(12,2) not null check (tax_amount >= 0),
  total numeric(12,2) not null check (total >= 0),
  tax_mode text
    check (tax_mode is null or tax_mode in ('inclusive', 'exclusive')),
  tax_percent numeric(6,3) not null default 0 check (tax_percent >= 0),
  pricing_breakdown jsonb not null default '{}'::jsonb,
  status text not null default 'pending'
    check (status in (
      'pending', 'confirmed', 'preparing', 'ready',
      'out_for_delivery', 'completed', 'cancelled'
    )),
  payment_status text not null default 'unpaid'
    check (payment_status in ('unpaid', 'cod_pending', 'paid', 'failed', 'refunded')),
  fulfillment_status text not null default 'pending'
    check (fulfillment_status in (
      'pending', 'preparing', 'ready_for_pickup',
      'out_for_delivery', 'delivered', 'cancelled'
    )),
  idempotency_key text not null check (char_length(trim(idempotency_key)) > 0),
  confirmed_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint restaurant_orders_company_idempotency_key unique (company_id, idempotency_key),
  constraint restaurant_orders_company_order_number_key unique (company_id, order_number),
  constraint restaurant_orders_currency_format check (currency ~ '^[A-Z]{3}$'),
  constraint restaurant_orders_guest_contact_shape
    check (
      guest_contact is null
      or (
        jsonb_typeof(guest_contact) = 'object'
        and (guest_contact - 'name' - 'phone' - 'email') = '{}'::jsonb
      )
    ),
  constraint restaurant_orders_address_object
    check (delivery_address_snapshot is null or jsonb_typeof(delivery_address_snapshot) = 'object'),
  constraint restaurant_orders_pricing_object
    check (jsonb_typeof(pricing_breakdown) = 'object')
);

comment on column public.restaurant_orders.payment_status is
  'payment_status paid is only via trusted payment confirmation (out of scope). COD uses cod_pending until collected. Phase 4 records paid only from cod_pending through restaurant_order_mark_cod_collected. Online payment is not enabled.';

comment on column public.restaurant_orders.customer_id is
  'Copied only when the cart already holds a verified customer link. Guest contact does not resolve a customer.';

comment on column public.restaurant_orders.order_number is
  'Human reference, unique per company.';

comment on column public.restaurant_orders.idempotency_key is
  'Company-scoped confirm key. A repeated key returns the original order and does not insert another.';

create index if not exists idx_restaurant_orders_company_created
  on public.restaurant_orders (company_id, created_at desc);

create index if not exists idx_restaurant_orders_cart
  on public.restaurant_orders (cart_id);

create table if not exists public.restaurant_order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.restaurant_orders(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  product_id uuid,
  product_name text not null check (char_length(trim(product_name)) > 0),
  product_description text,
  quantity integer not null check (quantity > 0),
  unit_price numeric(12,2) not null check (unit_price >= 0),
  line_subtotal numeric(12,2) not null check (line_subtotal >= 0),
  currency char(3) not null,
  variant_snapshot jsonb,
  modifiers_snapshot jsonb not null default '[]'::jsonb,
  special_instructions text,
  item_notes text,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  constraint restaurant_order_items_currency_format check (currency ~ '^[A-Z]{3}$'),
  constraint restaurant_order_items_variant_object
    check (variant_snapshot is null or jsonb_typeof(variant_snapshot) = 'object'),
  constraint restaurant_order_items_modifiers_array
    check (jsonb_typeof(modifiers_snapshot) = 'array')
);

comment on column public.restaurant_order_items.product_id is
  'Menu product at confirm time. Null when the historical product row is gone. The name and price snapshot remain.';

comment on column public.restaurant_order_items.unit_price is
  'Unit price including the selected variant and modifier unit adds, before quantity. Computed on the server.';

comment on column public.restaurant_order_items.variant_snapshot is
  'Snapshot {id, name, price_delta} captured at confirm.';

comment on column public.restaurant_order_items.modifiers_snapshot is
  'Snapshot [{id, name, price}] captured at confirm.';

create index if not exists idx_restaurant_order_items_order
  on public.restaurant_order_items (order_id, sort_order);

do $$
begin
  if to_regclass('public.customers') is not null then
    if not exists (
      select 1 from pg_constraint where conname = 'restaurant_carts_customer_id_fkey'
    ) then
      alter table public.restaurant_carts
        add constraint restaurant_carts_customer_id_fkey
        foreign key (customer_id) references public.customers(id) on delete set null;
    end if;
    if not exists (
      select 1 from pg_constraint where conname = 'restaurant_orders_customer_id_fkey'
    ) then
      alter table public.restaurant_orders
        add constraint restaurant_orders_customer_id_fkey
        foreign key (customer_id) references public.customers(id) on delete set null;
    end if;
  end if;

  if to_regclass('public.catalog_products') is not null
     and not exists (
       select 1 from pg_constraint where conname = 'restaurant_order_items_product_id_fkey'
     ) then
    alter table public.restaurant_order_items
      add constraint restaurant_order_items_product_id_fkey
      foreign key (product_id) references public.catalog_products(id) on delete set null;
  end if;
end $$;

drop trigger if exists restaurant_delivery_zones_updated_at on public.restaurant_delivery_zones;
create trigger restaurant_delivery_zones_updated_at
  before update on public.restaurant_delivery_zones
  for each row execute function public.set_updated_at();

drop trigger if exists restaurant_carts_updated_at on public.restaurant_carts;
create trigger restaurant_carts_updated_at
  before update on public.restaurant_carts
  for each row execute function public.set_updated_at();

drop trigger if exists restaurant_cart_items_updated_at on public.restaurant_cart_items;
create trigger restaurant_cart_items_updated_at
  before update on public.restaurant_cart_items
  for each row execute function public.set_updated_at();

drop trigger if exists restaurant_orders_updated_at on public.restaurant_orders;
create trigger restaurant_orders_updated_at
  before update on public.restaurant_orders
  for each row execute function public.set_updated_at();

insert into public.permissions (code, category, module, action, description)
values
  ('restaurant.orders.view', 'Restaurants', 'Restaurants', 'View', 'View restaurant carts and orders in the dashboard'),
  ('restaurant.orders.manage', 'Restaurants', 'Restaurants', 'Manage', 'Manage delivery zones, reprice carts, and operate restaurant orders')
on conflict (code) do update
set category = excluded.category,
    module = excluded.module,
    action = excluded.action,
    description = excluded.description,
    updated_at = now();

insert into public.feature_definition_permissions (feature_code, permission_code)
values
  ('restaurants', 'restaurant.orders.view'),
  ('restaurants', 'restaurant.orders.manage')
on conflict (feature_code, permission_code) do nothing;

insert into public.platform_role_template_permissions (template_key, permission_code)
select v.template_key, v.permission_code
from (
  values
    ('admin', 'restaurant.orders.view'),
    ('admin', 'restaurant.orders.manage'),
    ('manager', 'restaurant.orders.view'),
    ('manager', 'restaurant.orders.manage')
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
  and p.code in ('restaurant.orders.view', 'restaurant.orders.manage')
on conflict do nothing;

-- Documented default when restaurant_settings.cart_ttl_minutes is null.
-- Returns 60. Does not update restaurant_settings.
create or replace function internal.restaurant_cart_default_ttl_minutes()
returns integer
language sql
immutable
as $$
  select 60;
$$;

comment on function internal.restaurant_cart_default_ttl_minutes() is
  'Documented default when restaurant_settings.cart_ttl_minutes is null. Returns 60. Does not update restaurant_settings.';

create or replace function internal.restaurant_assert_orders_access(p_level text)
returns uuid
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_setting text;
begin
  if p_level not in ('view', 'manage') then
    raise exception 'invalid_access_level';
  end if;

  if v_company_id is null and auth.role() = 'service_role' then
    v_setting := nullif(current_setting('valueor.company_id', true), '');
    if v_setting ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      return v_setting::uuid;
    end if;
  end if;

  if v_company_id is null then
    raise exception 'company_required';
  end if;

  if internal.super_admin_cross_company() or auth.role() = 'service_role' then
    return v_company_id;
  end if;

  if p_level = 'manage' then
    if not internal.company_has_permission(v_company_id, 'restaurant.orders.manage') then
      raise exception 'restaurant_orders_forbidden';
    end if;
  elsif not internal.company_has_permission(v_company_id, 'restaurant.orders.view')
        and not internal.company_has_permission(v_company_id, 'restaurant.orders.manage') then
    raise exception 'restaurant_orders_forbidden';
  end if;

  return v_company_id;
end;
$$;

create or replace function internal.restaurant_ordering_assert_branch(
  p_branch_id uuid,
  p_level text
)
returns uuid
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_actor uuid;
begin
  if p_level not in ('view', 'manage') then
    raise exception 'invalid_access_level';
  end if;

  select b.company_id into v_company_id
  from public.branches b
  where b.id = p_branch_id
    and b.deleted_at is null;

  if v_company_id is null then
    raise exception 'branch_not_found';
  end if;

  if auth.role() = 'service_role' or internal.super_admin_cross_company() then
    return v_company_id;
  end if;

  v_actor := internal.current_company_id();
  if v_actor is null or v_actor <> v_company_id then
    raise exception 'branch_forbidden';
  end if;

  if p_level = 'manage' then
    if not internal.company_has_permission(v_company_id, 'restaurant.orders.manage') then
      raise exception 'restaurant_orders_forbidden';
    end if;
  elsif not internal.company_has_permission(v_company_id, 'restaurant.orders.view')
        and not internal.company_has_permission(v_company_id, 'restaurant.orders.manage') then
    raise exception 'restaurant_orders_forbidden';
  end if;

  -- settings.manage (and assigned settings.view) pass restaurant_can_access_branch.
  -- orders.manage covers every branch of the company. orders.view stays on
  -- branches the user manages or is assigned to.
  if internal.restaurant_can_access_branch(p_branch_id) then
    return v_company_id;
  end if;

  if internal.company_has_permission(v_company_id, 'restaurant.orders.manage') then
    return v_company_id;
  end if;

  if p_level = 'view'
     and internal.company_has_permission(v_company_id, 'restaurant.orders.view')
     and (
       exists (
         select 1
         from public.branches b
         where b.id = p_branch_id
           and b.manager_user_id = auth.uid()
       )
       or exists (
         select 1
         from public.user_branch_assignments a
         where a.branch_id = p_branch_id
           and a.user_id = auth.uid()
           and a.company_id = v_company_id
       )
     ) then
    return v_company_id;
  end if;

  raise exception 'branch_forbidden';
end;
$$;

create or replace function internal.restaurant_cart_assert_open(p_cart public.restaurant_carts)
returns public.restaurant_carts
language plpgsql
stable
security definer
set search_path = public, internal
as $$
begin
  if p_cart.id is null then
    raise exception 'cart_not_found';
  end if;
  if p_cart.status is distinct from 'open' then
    raise exception 'cart_not_open';
  end if;
  if p_cart.expires_at <= now() then
    raise exception 'cart_expired';
  end if;
  if not internal.restaurant_module_enabled(p_cart.company_id) then
    raise exception 'module_disabled';
  end if;
  return p_cart;
end;
$$;

create or replace function internal.restaurant_cart_load(
  p_cart_id uuid,
  p_session_key text,
  p_lock boolean,
  p_level text
)
returns public.restaurant_carts
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_company_id uuid;
  v_setting text;
  v_session_ok boolean;
  v_staff_ok boolean;
begin
  if p_level not in ('view', 'mutate') then
    raise exception 'invalid_access_level';
  end if;

  if coalesce(p_lock, false) then
    select * into v_cart
    from public.restaurant_carts
    where id = p_cart_id
    for update;
  else
    select * into v_cart
    from public.restaurant_carts
    where id = p_cart_id;
  end if;

  if v_cart.id is null then
    raise exception 'cart_not_found';
  end if;

  if auth.role() = 'service_role' then
    if p_session_key is not null
       and v_cart.session_key is not null
       and p_session_key = v_cart.session_key then
      return v_cart;
    end if;
    v_setting := nullif(current_setting('valueor.company_id', true), '');
    if v_setting ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       and v_setting::uuid = v_cart.company_id then
      return v_cart;
    end if;
    raise exception 'cart_forbidden';
  end if;

  v_company_id := internal.current_company_id();
  if not internal.super_admin_cross_company()
     and (v_company_id is null or v_cart.company_id <> v_company_id) then
    raise exception 'cart_forbidden';
  end if;

  v_session_ok := p_session_key is not null
    and v_cart.session_key is not null
    and p_session_key = v_cart.session_key;

  v_staff_ok := internal.super_admin_cross_company()
    or (
      p_level = 'view'
      and (
        internal.company_has_permission(v_cart.company_id, 'restaurant.orders.view')
        or internal.company_has_permission(v_cart.company_id, 'restaurant.orders.manage')
      )
    )
    or (
      p_level = 'mutate'
      and internal.company_has_permission(v_cart.company_id, 'restaurant.orders.manage')
    );

  if not v_session_ok and not v_staff_ok then
    raise exception 'cart_forbidden';
  end if;

  return v_cart;
end;
$$;

-- Allowed order.status transitions:
--   pending -> confirmed | cancelled
--   confirmed -> preparing | cancelled
--   preparing -> ready | cancelled
--   ready -> out_for_delivery | completed | cancelled
--   out_for_delivery -> completed | cancelled
--   completed and cancelled are terminal
create or replace function internal.restaurant_order_assert_status_transition(
  p_from text,
  p_to text
)
returns void
language plpgsql
stable
as $$
begin
  if p_from = 'pending' and p_to in ('confirmed', 'cancelled') then
    return;
  end if;
  if p_from = 'confirmed' and p_to in ('preparing', 'cancelled') then
    return;
  end if;
  if p_from = 'preparing' and p_to in ('ready', 'cancelled') then
    return;
  end if;
  if p_from = 'ready' and p_to in ('out_for_delivery', 'completed', 'cancelled') then
    return;
  end if;
  if p_from = 'out_for_delivery' and p_to in ('completed', 'cancelled') then
    return;
  end if;
  raise exception 'invalid_status_transition';
end;
$$;

-- Allowed fulfillment_status transitions:
--   pending -> preparing | cancelled
--   preparing -> ready_for_pickup | out_for_delivery | cancelled
--   ready_for_pickup -> delivered | cancelled
--   out_for_delivery -> delivered | cancelled
--   delivered and cancelled are terminal
-- Pickup orders cannot move to out_for_delivery.
-- Delivery orders cannot move to ready_for_pickup. The public RPC enforces that.
create or replace function internal.restaurant_order_assert_fulfillment_transition(
  p_from text,
  p_to text
)
returns void
language plpgsql
stable
as $$
begin
  if p_from = 'pending' and p_to in ('preparing', 'cancelled') then
    return;
  end if;
  if p_from = 'preparing' and p_to in ('ready_for_pickup', 'out_for_delivery', 'cancelled') then
    return;
  end if;
  if p_from = 'ready_for_pickup' and p_to in ('delivered', 'cancelled') then
    return;
  end if;
  if p_from = 'out_for_delivery' and p_to in ('delivered', 'cancelled') then
    return;
  end if;
  raise exception 'invalid_fulfillment_transition';
end;
$$;

create or replace function internal.restaurant_price_line(
  p_company_id uuid,
  p_branch_id uuid,
  p_product_id uuid,
  p_variant_id uuid,
  p_modifier_ids uuid[],
  p_quantity integer,
  p_currency text,
  p_cart_item_id uuid default null,
  p_special_instructions text default null,
  p_item_notes text default null,
  p_sort_order integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_product public.catalog_products;
  v_profile public.restaurant_item_profiles;
  v_version public.restaurant_menu_versions;
  v_override public.restaurant_branch_item_overrides;
  v_variant public.restaurant_variants;
  v_base numeric(12,2);
  v_delta numeric(12,2) := 0;
  v_mods numeric(12,2) := 0;
  v_unit numeric(12,2);
  v_line numeric(12,2);
  v_snapshot jsonb := '[]'::jsonb;
  v_variant_snapshot jsonb;
  v_ids uuid[] := coalesce(p_modifier_ids, '{}'::uuid[]);
  v_currency text := upper(btrim(coalesce(p_currency, '')));
begin
  if p_quantity is null or p_quantity <= 0 or p_quantity > 99 then
    raise exception 'invalid_quantity';
  end if;
  if v_currency !~ '^[A-Z]{3}$' then
    raise exception 'invalid_currency';
  end if;

  select * into v_product
  from public.catalog_products p
  where p.id = p_product_id
    and p.company_id = p_company_id;

  if v_product.id is null or v_product.product_type is distinct from 'restaurant_menu' then
    raise exception 'not_restaurant_menu';
  end if;
  if v_product.deleted_at is not null or v_product.is_active is not true then
    raise exception 'item_unavailable';
  end if;
  if upper(btrim(v_product.currency)) <> v_currency then
    raise exception 'currency_mismatch';
  end if;

  select * into v_profile
  from public.restaurant_item_profiles
  where product_id = p_product_id
    and company_id = p_company_id;
  if v_profile.product_id is null or v_profile.is_published is not true then
    raise exception 'item_not_published';
  end if;

  select * into v_version
  from public.restaurant_menu_versions
  where id = v_profile.menu_version_id
    and company_id = p_company_id;
  if v_version.id is null or v_version.status is distinct from 'published' then
    raise exception 'menu_not_published';
  end if;

  select * into v_override
  from public.restaurant_branch_item_overrides
  where branch_id = p_branch_id
    and product_id = p_product_id
    and company_id = p_company_id;
  if v_override.product_id is not null
     and (v_override.is_available is not true or v_override.is_listed is not true) then
    raise exception 'item_unavailable_at_branch';
  end if;

  v_base := round(coalesce(v_override.price_override, v_product.base_price), 2);
  if v_base < 0 then
    raise exception 'invalid_price';
  end if;

  if p_variant_id is not null then
    select v.* into v_variant
    from public.restaurant_variants v
    join public.restaurant_variant_groups g
      on g.id = v.group_id
     and g.company_id = p_company_id
     and g.product_id = p_product_id
    where v.id = p_variant_id
      and v.company_id = p_company_id;
    if v_variant.id is null then
      raise exception 'variant_forbidden';
    end if;
    if v_variant.is_available is not true then
      raise exception 'variant_unavailable';
    end if;
    if exists (
      select 1
      from public.restaurant_branch_variant_overrides o
      where o.branch_id = p_branch_id
        and o.variant_id = v_variant.id
        and o.company_id = p_company_id
        and o.is_available is not true
    ) then
      raise exception 'variant_unavailable';
    end if;
    v_delta := round(v_variant.price_delta, 2);
    v_variant_snapshot := jsonb_build_object(
      'id', v_variant.id,
      'name', v_variant.name,
      'price_delta', v_delta
    );
  end if;

  if exists (
    select 1
    from public.restaurant_variant_groups g
    where g.company_id = p_company_id
      and g.product_id = p_product_id
      and (g.required or g.min_select > 0)
      and not exists (
        select 1
        from public.restaurant_variants v
        where v.id = p_variant_id
          and v.group_id = g.id
          and v.company_id = p_company_id
      )
  ) then
    if p_variant_id is null then
      raise exception 'variant_required';
    end if;
    raise exception 'variant_selection_invalid';
  end if;

  if p_variant_id is not null and exists (
    select 1
    from public.restaurant_variants v
    join public.restaurant_variant_groups g on g.id = v.group_id
    where v.id = p_variant_id
      and v.company_id = p_company_id
      and g.company_id = p_company_id
      and g.product_id = p_product_id
      and (1 > g.max_select or 1 < g.min_select)
  ) then
    raise exception 'variant_selection_invalid';
  end if;

  if exists (
    select 1 from unnest(v_ids) as modifier_id where modifier_id is null
  ) then
    raise exception 'modifier_forbidden';
  end if;

  if coalesce(array_length(v_ids, 1), 0) <> (
    select count(distinct modifier_id) from unnest(v_ids) as modifier_id
  ) then
    raise exception 'duplicate_modifier';
  end if;

  if coalesce(array_length(v_ids, 1), 0) > 0 then
    if (
      select count(*)
      from public.restaurant_modifiers m
      join public.restaurant_modifier_groups g on g.id = m.group_id
      where m.id = any (v_ids)
        and m.company_id = p_company_id
        and g.company_id = p_company_id
        and g.product_id = p_product_id
    ) <> array_length(v_ids, 1) then
      raise exception 'modifier_forbidden';
    end if;

    if exists (
      select 1
      from public.restaurant_modifiers m
      where m.id = any (v_ids)
        and m.company_id = p_company_id
        and (
          m.is_available is not true
          or exists (
            select 1
            from public.restaurant_branch_modifier_overrides o
            where o.branch_id = p_branch_id
              and o.modifier_id = m.id
              and o.company_id = p_company_id
              and o.is_available is not true
          )
        )
    ) then
      raise exception 'modifier_unavailable';
    end if;
  end if;

  if exists (
    select 1
    from public.restaurant_modifier_groups g
    left join (
      select m.group_id, count(*)::integer as selected_count
      from public.restaurant_modifiers m
      where m.id = any (v_ids)
        and m.company_id = p_company_id
      group by m.group_id
    ) selected on selected.group_id = g.id
    where g.company_id = p_company_id
      and g.product_id = p_product_id
      and (
        coalesce(selected.selected_count, 0) < g.min_select
        or coalesce(selected.selected_count, 0) > g.max_select
      )
  ) then
    raise exception 'modifier_selection_invalid';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', m.id,
           'name', m.name,
           'price', round(m.price, 2)
         ) order by g.sort_order, m.sort_order, m.name), '[]'::jsonb),
         coalesce(round(sum(m.price), 2), 0)
    into v_snapshot, v_mods
  from public.restaurant_modifiers m
  join public.restaurant_modifier_groups g on g.id = m.group_id
  where m.id = any (v_ids)
    and m.company_id = p_company_id
    and g.company_id = p_company_id
    and g.product_id = p_product_id;

  v_unit := round(v_base + v_delta + coalesce(v_mods, 0), 2);
  if v_unit < 0 then
    raise exception 'invalid_price';
  end if;
  v_line := round(v_unit * p_quantity, 2);

  return jsonb_build_object(
    'cart_item_id', p_cart_item_id,
    'product_id', p_product_id,
    'product_name', v_product.name,
    'product_description', nullif(btrim(v_product.description), ''),
    'quantity', p_quantity,
    'base_price', v_base,
    'variant_delta', v_delta,
    'modifiers_total', coalesce(v_mods, 0),
    'unit_price', v_unit,
    'line_subtotal', v_line,
    'currency', v_currency,
    'variant_snapshot', coalesce(v_variant_snapshot, 'null'::jsonb),
    'modifiers_snapshot', coalesce(v_snapshot, '[]'::jsonb),
    'special_instructions', nullif(btrim(coalesce(p_special_instructions, '')), ''),
    'item_notes', nullif(btrim(coalesce(p_item_notes, '')), ''),
    'sort_order', coalesce(p_sort_order, 0)
  );
end;
$$;

create or replace function internal.restaurant_cart_price_breakdown(p_cart public.restaurant_carts)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_item public.restaurant_cart_items;
  v_modifier_ids uuid[];
  v_line jsonb;
  v_items jsonb := '[]'::jsonb;
  v_subtotal numeric(14,2) := 0;
  v_delivery numeric(12,2) := 0;
  v_tax numeric(12,2) := 0;
  v_total numeric(14,2) := 0;
  v_tax_mode text;
  v_tax_percent numeric(6,3) := 0;
begin
  if p_cart.fulfillment_method = 'delivery' then
    if not exists (
      select 1
      from public.restaurant_branch_settings bs
      where bs.branch_id = p_cart.branch_id
        and bs.company_id = p_cart.company_id
        and bs.delivery_enabled = true
    ) then
      raise exception 'delivery_disabled';
    end if;
    if p_cart.delivery_zone_id is null then
      raise exception 'delivery_zone_required';
    end if;
    select z.delivery_fee into v_delivery
    from public.restaurant_delivery_zones z
    where z.id = p_cart.delivery_zone_id
      and z.company_id = p_cart.company_id
      and z.branch_id = p_cart.branch_id
      and z.is_active = true;
    if not found then
      raise exception 'delivery_zone_inactive';
    end if;
  elsif p_cart.fulfillment_method = 'pickup' then
    if not exists (
      select 1
      from public.restaurant_branch_settings bs
      where bs.branch_id = p_cart.branch_id
        and bs.company_id = p_cart.company_id
        and bs.pickup_enabled = true
    ) then
      raise exception 'pickup_disabled';
    end if;
    v_delivery := 0;
  else
    v_delivery := 0;
  end if;

  select s.tax_mode, coalesce(s.tax_percent, 0)
    into v_tax_mode, v_tax_percent
  from public.restaurant_settings s
  where s.company_id = p_cart.company_id;
  v_tax_percent := coalesce(v_tax_percent, 0);

  for v_item in
    select i.*
    from public.restaurant_cart_items i
    where i.cart_id = p_cart.id
      and i.company_id = p_cart.company_id
    order by i.sort_order, i.created_at, i.id
  loop
    select coalesce(array_agg(cm.modifier_id order by cm.modifier_id), '{}'::uuid[])
      into v_modifier_ids
    from public.restaurant_cart_item_modifiers cm
    where cm.cart_item_id = v_item.id
      and cm.company_id = p_cart.company_id;

    v_line := internal.restaurant_price_line(
      p_cart.company_id,
      p_cart.branch_id,
      v_item.product_id,
      v_item.variant_id,
      v_modifier_ids,
      v_item.quantity,
      btrim(p_cart.currency),
      v_item.id,
      v_item.special_instructions,
      v_item.item_notes,
      v_item.sort_order
    );
    v_items := v_items || jsonb_build_array(v_line);
    v_subtotal := v_subtotal + (v_line->>'line_subtotal')::numeric;
  end loop;

  v_subtotal := round(v_subtotal, 2);

  -- tax_mode null and tax_percent 0 add no extra tax. A null mode never invents one.
  if v_tax_mode is null or v_tax_percent = 0 then
    v_tax := 0;
    v_total := round(v_subtotal + v_delivery, 2);
  elsif v_tax_mode = 'inclusive' then
    v_tax := round(v_subtotal - (v_subtotal / (1 + (v_tax_percent / 100))), 2);
    v_total := round(v_subtotal + v_delivery, 2);
  elsif v_tax_mode = 'exclusive' then
    v_tax := round(v_subtotal * v_tax_percent / 100, 2);
    v_total := round(v_subtotal + v_delivery + v_tax, 2);
  else
    v_tax := 0;
    v_total := round(v_subtotal + v_delivery, 2);
  end if;

  return jsonb_build_object(
    'currency', btrim(p_cart.currency),
    'items', v_items,
    'subtotal', v_subtotal,
    'delivery_fee', v_delivery,
    'tax_mode', v_tax_mode,
    'tax_percent', v_tax_percent,
    'tax_amount', v_tax,
    'total', v_total
  );
end;
$$;

create or replace function internal.restaurant_delivery_zone_guard()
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
    raise exception 'branch_not_found';
  end if;
  if tg_op = 'UPDATE' and (
    new.branch_id is distinct from old.branch_id
    or new.company_id is distinct from old.company_id
  ) then
    raise exception 'zone_identity_immutable';
  end if;
  new.company_id := v_company_id;
  return new;
end;
$$;

create or replace function internal.restaurant_cart_guard()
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
    raise exception 'branch_not_found';
  end if;
  if tg_op = 'UPDATE' and (
    new.company_id is distinct from old.company_id
    or new.branch_id is distinct from old.branch_id
  ) then
    raise exception 'cart_identity_immutable';
  end if;
  new.company_id := v_company_id;

  if new.customer_id is not null then
    if not exists (
      select 1
      from public.customers c
      where c.id = new.customer_id
        and c.company_id = new.company_id
    ) then
      raise exception 'customer_forbidden';
    end if;
  end if;

  -- content_language is a preference column. Updating it does not delete cart items.
  return new;
end;
$$;

create or replace function internal.restaurant_cart_item_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company_id uuid;
begin
  select c.company_id into v_company_id
  from public.restaurant_carts c
  where c.id = new.cart_id;
  if v_company_id is null then
    raise exception 'cart_not_found';
  end if;
  if tg_op = 'UPDATE' and (
    new.cart_id is distinct from old.cart_id
    or new.company_id is distinct from old.company_id
    or new.product_id is distinct from old.product_id
  ) then
    raise exception 'cart_item_identity_immutable';
  end if;
  new.company_id := v_company_id;
  return new;
end;
$$;

create or replace function internal.restaurant_cart_item_modifier_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company_id uuid;
begin
  select i.company_id into v_company_id
  from public.restaurant_cart_items i
  where i.id = new.cart_item_id;
  if v_company_id is null then
    raise exception 'item_not_found';
  end if;
  new.company_id := v_company_id;
  return new;
end;
$$;

create or replace function internal.restaurant_order_guard()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
begin
  select b.company_id into v_company_id
  from public.branches b
  where b.id = new.branch_id
    and b.deleted_at is null;
  if v_company_id is null then
    raise exception 'branch_not_found';
  end if;

  if tg_op = 'INSERT' then
    new.company_id := v_company_id;
    if new.status is distinct from 'pending' then
      raise exception 'invalid_status_transition';
    end if;
    if new.fulfillment_status is distinct from 'pending' then
      raise exception 'invalid_fulfillment_transition';
    end if;
    if new.payment_status not in ('unpaid', 'cod_pending') then
      raise exception 'invalid_payment_transition';
    end if;
  else
    if new.company_id is distinct from old.company_id
       or new.branch_id is distinct from old.branch_id
       or new.order_number is distinct from old.order_number
       or new.idempotency_key is distinct from old.idempotency_key
       or new.cart_id is distinct from old.cart_id
       or new.subtotal is distinct from old.subtotal
       or new.delivery_fee is distinct from old.delivery_fee
       or new.tax_amount is distinct from old.tax_amount
       or new.total is distinct from old.total
       or new.pricing_breakdown is distinct from old.pricing_breakdown
       or new.currency is distinct from old.currency then
      raise exception 'order_snapshot_immutable';
    end if;
    if new.status is distinct from old.status then
      perform internal.restaurant_order_assert_status_transition(old.status, new.status);
    end if;
    if new.fulfillment_status is distinct from old.fulfillment_status then
      perform internal.restaurant_order_assert_fulfillment_transition(old.fulfillment_status, new.fulfillment_status);
    end if;
    if new.payment_status is distinct from old.payment_status then
      -- unpaid <-> cod_pending is internal bookkeeping.
      -- cod_pending -> paid is cash collection only.
      -- unpaid -> paid is not allowed in this phase (no online mark-paid path).
      if not (
        (old.payment_status = 'unpaid' and new.payment_status = 'cod_pending')
        or (old.payment_status = 'cod_pending' and new.payment_status = 'unpaid')
        or (old.payment_status = 'cod_pending' and new.payment_status = 'paid')
      ) then
        raise exception 'invalid_payment_transition';
      end if;
    end if;
  end if;

  if new.customer_id is not null then
    if not exists (
      select 1
      from public.customers c
      where c.id = new.customer_id
        and c.company_id = new.company_id
    ) then
      raise exception 'customer_forbidden';
    end if;
  end if;

  return new;
end;
$$;

create or replace function internal.restaurant_order_item_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company_id uuid;
begin
  if tg_op = 'UPDATE' then
    raise exception 'order_snapshot_immutable';
  end if;

  select o.company_id into v_company_id
  from public.restaurant_orders o
  where o.id = new.order_id;
  if v_company_id is null then
    raise exception 'order_not_found';
  end if;
  new.company_id := v_company_id;
  return new;
end;
$$;

drop trigger if exists restaurant_delivery_zone_guard on public.restaurant_delivery_zones;
create trigger restaurant_delivery_zone_guard
  before insert or update on public.restaurant_delivery_zones
  for each row execute function internal.restaurant_delivery_zone_guard();

drop trigger if exists restaurant_cart_guard on public.restaurant_carts;
create trigger restaurant_cart_guard
  before insert or update on public.restaurant_carts
  for each row execute function internal.restaurant_cart_guard();

drop trigger if exists restaurant_cart_item_guard on public.restaurant_cart_items;
create trigger restaurant_cart_item_guard
  before insert or update on public.restaurant_cart_items
  for each row execute function internal.restaurant_cart_item_guard();

drop trigger if exists restaurant_cart_item_modifier_guard on public.restaurant_cart_item_modifiers;
create trigger restaurant_cart_item_modifier_guard
  before insert or update on public.restaurant_cart_item_modifiers
  for each row execute function internal.restaurant_cart_item_modifier_guard();

drop trigger if exists restaurant_order_guard on public.restaurant_orders;
create trigger restaurant_order_guard
  before insert or update on public.restaurant_orders
  for each row execute function internal.restaurant_order_guard();

drop trigger if exists restaurant_order_item_guard on public.restaurant_order_items;
create trigger restaurant_order_item_guard
  before insert or update on public.restaurant_order_items
  for each row execute function internal.restaurant_order_item_guard();

revoke all on function internal.restaurant_cart_default_ttl_minutes() from public, anon;
revoke all on function internal.restaurant_assert_orders_access(text) from public, anon;
revoke all on function internal.restaurant_ordering_assert_branch(uuid, text) from public, anon;
revoke all on function internal.restaurant_cart_assert_open(public.restaurant_carts) from public, anon;
revoke all on function internal.restaurant_cart_load(uuid, text, boolean, text) from public, anon;
revoke all on function internal.restaurant_order_assert_status_transition(text, text) from public, anon;
revoke all on function internal.restaurant_order_assert_fulfillment_transition(text, text) from public, anon;
revoke all on function internal.restaurant_price_line(uuid, uuid, uuid, uuid, uuid[], integer, text, uuid, text, text, integer) from public, anon;
revoke all on function internal.restaurant_cart_price_breakdown(public.restaurant_carts) from public, anon;
revoke all on function internal.restaurant_delivery_zone_guard() from public, anon;
revoke all on function internal.restaurant_cart_guard() from public, anon;
revoke all on function internal.restaurant_cart_item_guard() from public, anon;
revoke all on function internal.restaurant_cart_item_modifier_guard() from public, anon;
revoke all on function internal.restaurant_order_guard() from public, anon;
revoke all on function internal.restaurant_order_item_guard() from public, anon;

alter table public.restaurant_delivery_zones enable row level security;
alter table public.restaurant_carts enable row level security;
alter table public.restaurant_cart_items enable row level security;
alter table public.restaurant_cart_item_modifiers enable row level security;
alter table public.restaurant_orders enable row level security;
alter table public.restaurant_order_items enable row level security;

do $$
declare
  t text;
begin
  foreach t in array array[
    'restaurant_delivery_zones',
    'restaurant_carts',
    'restaurant_cart_items',
    'restaurant_cart_item_modifiers',
    'restaurant_orders',
    'restaurant_order_items'
  ]
  loop
    execute format('drop policy if exists %I_select on public.%I', t, t);
    execute format(
      'create policy %I_select on public.%I for select to authenticated using (
         internal.super_admin_cross_company()
         or (
           company_id = internal.current_company_id()
           and (
             internal.company_has_permission(company_id, ''restaurant.orders.view'')
             or internal.company_has_permission(company_id, ''restaurant.orders.manage'')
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

create or replace function public.restaurant_delivery_zone_save(
  p_id uuid,
  p_branch_id uuid,
  p_name text,
  p_delivery_fee numeric,
  p_is_active boolean,
  p_sort_order integer
)
returns public.restaurant_delivery_zones
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_row public.restaurant_delivery_zones;
begin
  v_company_id := internal.restaurant_ordering_assert_branch(p_branch_id, 'manage');
  if not internal.restaurant_module_enabled(v_company_id)
     and not internal.super_admin_cross_company() then
    raise exception 'module_disabled';
  end if;
  if v_name is null then
    raise exception 'invalid_name';
  end if;
  if p_delivery_fee is null or p_delivery_fee < 0 then
    raise exception 'invalid_fee';
  end if;

  begin
    if p_id is null then
      insert into public.restaurant_delivery_zones (
        company_id, branch_id, name, delivery_fee, is_active, sort_order
      ) values (
        v_company_id,
        p_branch_id,
        v_name,
        round(p_delivery_fee, 2),
        coalesce(p_is_active, true),
        coalesce(p_sort_order, 0)
      )
      returning * into v_row;
      perform internal.restaurant_audit(
        v_company_id, 'CREATE', 'restaurant_delivery_zones', v_row.id::text,
        jsonb_build_object('branch_id', p_branch_id, 'name', v_name)
      );
    else
      update public.restaurant_delivery_zones
      set name = v_name,
          delivery_fee = round(p_delivery_fee, 2),
          is_active = coalesce(p_is_active, is_active),
          sort_order = coalesce(p_sort_order, sort_order)
      where id = p_id
        and company_id = v_company_id
        and branch_id = p_branch_id
      returning * into v_row;
      if v_row.id is null then
        raise exception 'zone_forbidden';
      end if;
      perform internal.restaurant_audit(
        v_company_id, 'UPDATE', 'restaurant_delivery_zones', v_row.id::text,
        jsonb_build_object('branch_id', p_branch_id, 'name', v_name)
      );
    end if;
  exception
    when unique_violation then
      raise exception 'duplicate_zone_name';
  end;

  return v_row;
end;
$$;

create or replace function public.restaurant_delivery_zone_list(p_branch_id uuid)
returns setof public.restaurant_delivery_zones
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
begin
  v_company_id := internal.restaurant_ordering_assert_branch(p_branch_id, 'view');
  return query
  select z.*
  from public.restaurant_delivery_zones z
  where z.company_id = v_company_id
    and z.branch_id = p_branch_id
  order by z.sort_order, z.name;
end;
$$;

create or replace function public.restaurant_cart_create(
  p_branch_id uuid,
  p_source_channel text,
  p_session_key text,
  p_content_language text
)
returns public.restaurant_carts
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_channel text := coalesce(nullif(btrim(coalesce(p_source_channel, '')), ''), 'internal');
  v_session text := nullif(btrim(coalesce(p_session_key, '')), '');
  v_language text := nullif(btrim(coalesce(p_content_language, '')), '');
  v_ttl integer;
  v_currency text;
  v_cart public.restaurant_carts;
begin
  v_company_id := internal.restaurant_ordering_assert_branch(p_branch_id, 'manage');
  if not internal.restaurant_module_enabled(v_company_id) then
    raise exception 'module_disabled';
  end if;
  if v_channel not in ('internal', 'website', 'whatsapp', 'messenger', 'instagram', 'api') then
    raise exception 'invalid_source_channel';
  end if;
  if v_language is not null and v_language not in ('ar', 'en', 'de') then
    raise exception 'invalid_language';
  end if;
  if not exists (
    select 1
    from public.restaurant_branch_settings bs
    where bs.branch_id = p_branch_id
      and bs.company_id = v_company_id
      and bs.accepting_orders = true
  ) then
    raise exception 'branch_not_accepting';
  end if;

  select s.cart_ttl_minutes,
         nullif(upper(btrim(coalesce(s.default_currency, ''))), '')
    into v_ttl, v_currency
  from public.restaurant_settings s
  where s.company_id = v_company_id;

  v_ttl := coalesce(v_ttl, internal.restaurant_cart_default_ttl_minutes());
  v_currency := coalesce(v_currency, 'USD');
  if v_currency !~ '^[A-Z]{3}$' then
    raise exception 'invalid_currency';
  end if;

  insert into public.restaurant_carts (
    company_id, branch_id, session_key, source_channel, currency,
    content_language, status, expires_at, created_by
  ) values (
    v_company_id,
    p_branch_id,
    v_session,
    v_channel,
    v_currency,
    v_language,
    'open',
    now() + make_interval(mins => v_ttl),
    auth.uid()
  )
  returning * into v_cart;

  perform internal.restaurant_audit(
    v_company_id, 'CREATE', 'restaurant_carts', v_cart.id::text,
    jsonb_build_object('branch_id', p_branch_id, 'source_channel', v_channel)
  );
  return v_cart;
end;
$$;

create or replace function public.restaurant_cart_get(
  p_cart_id uuid,
  p_session_key text
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
begin
  v_cart := internal.restaurant_cart_load(p_cart_id, p_session_key, false, 'view');
  return jsonb_build_object(
    'cart', to_jsonb(v_cart),
    'items', coalesce((
      select jsonb_agg(
        to_jsonb(i) || jsonb_build_object(
          'modifier_ids', coalesce((
            select jsonb_agg(cm.modifier_id order by cm.modifier_id)
            from public.restaurant_cart_item_modifiers cm
            where cm.cart_item_id = i.id
              and cm.company_id = i.company_id
          ), '[]'::jsonb)
        )
        order by i.sort_order, i.created_at, i.id
      )
      from public.restaurant_cart_items i
      where i.cart_id = v_cart.id
        and i.company_id = v_cart.company_id
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.restaurant_cart_set_fulfillment(
  p_cart_id uuid,
  p_method text,
  p_delivery_zone_id uuid,
  p_delivery_address jsonb,
  p_session_key text
)
returns public.restaurant_carts
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_method text := nullif(btrim(coalesce(p_method, '')), '');
  v_pickup boolean := false;
  v_delivery boolean := false;
begin
  v_cart := internal.restaurant_cart_assert_open(
    internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate')
  );
  if v_method not in ('pickup', 'delivery') then
    raise exception 'invalid_fulfillment_method';
  end if;

  select coalesce(bs.pickup_enabled, false), coalesce(bs.delivery_enabled, false)
    into v_pickup, v_delivery
  from public.restaurant_branch_settings bs
  where bs.branch_id = v_cart.branch_id
    and bs.company_id = v_cart.company_id;

  if v_method = 'pickup' then
    if not coalesce(v_pickup, false) then
      raise exception 'pickup_disabled';
    end if;
    update public.restaurant_carts
    set fulfillment_method = 'pickup',
        delivery_zone_id = null,
        delivery_address = null,
        last_priced_at = null,
        last_pricing_breakdown = null
    where id = v_cart.id
    returning * into v_cart;
    return v_cart;
  end if;

  if not coalesce(v_delivery, false) then
    raise exception 'delivery_disabled';
  end if;
  if p_delivery_zone_id is null then
    raise exception 'delivery_zone_required';
  end if;
  if p_delivery_address is not null and jsonb_typeof(p_delivery_address) <> 'object' then
    raise exception 'invalid_delivery_address';
  end if;
  if not exists (
    select 1
    from public.restaurant_delivery_zones z
    where z.id = p_delivery_zone_id
      and z.company_id = v_cart.company_id
      and z.branch_id = v_cart.branch_id
      and z.is_active = true
  ) then
    raise exception 'delivery_zone_inactive';
  end if;

  update public.restaurant_carts
  set fulfillment_method = 'delivery',
      delivery_zone_id = p_delivery_zone_id,
      delivery_address = p_delivery_address,
      last_priced_at = null,
      last_pricing_breakdown = null
  where id = v_cart.id
  returning * into v_cart;
  return v_cart;
end;
$$;

create or replace function public.restaurant_cart_set_guest_contact(
  p_cart_id uuid,
  p_guest_contact jsonb,
  p_session_key text
)
returns public.restaurant_carts
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_contact jsonb;
begin
  v_cart := internal.restaurant_cart_assert_open(
    internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate')
  );

  if p_guest_contact is not null and jsonb_typeof(p_guest_contact) <> 'object' then
    raise exception 'invalid_guest_contact';
  end if;

  -- Snapshot only. Does not set customer_id from phone.
  v_contact := jsonb_strip_nulls(jsonb_build_object(
    'name', nullif(btrim(coalesce(p_guest_contact->>'name', '')), ''),
    'phone', nullif(btrim(coalesce(p_guest_contact->>'phone', '')), ''),
    'email', nullif(btrim(coalesce(p_guest_contact->>'email', '')), '')
  ));
  if v_contact = '{}'::jsonb then
    v_contact := null;
  end if;

  update public.restaurant_carts
  set guest_contact = v_contact
  where id = v_cart.id
  returning * into v_cart;
  return v_cart;
end;
$$;

create or replace function public.restaurant_cart_add_item(
  p_cart_id uuid,
  p_product_id uuid,
  p_quantity integer,
  p_variant_id uuid,
  p_modifier_ids uuid[],
  p_special_instructions text,
  p_item_notes text,
  p_session_key text
)
returns public.restaurant_cart_items
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_item public.restaurant_cart_items;
  v_sort integer;
  v_modifier_id uuid;
begin
  v_cart := internal.restaurant_cart_assert_open(
    internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate')
  );

  perform internal.restaurant_price_line(
    v_cart.company_id,
    v_cart.branch_id,
    p_product_id,
    p_variant_id,
    coalesce(p_modifier_ids, '{}'::uuid[]),
    p_quantity,
    btrim(v_cart.currency)
  );

  select coalesce(max(sort_order), 0) + 1 into v_sort
  from public.restaurant_cart_items
  where cart_id = v_cart.id;

  insert into public.restaurant_cart_items (
    cart_id, company_id, product_id, quantity, variant_id,
    special_instructions, item_notes, sort_order
  ) values (
    v_cart.id,
    v_cart.company_id,
    p_product_id,
    p_quantity,
    p_variant_id,
    nullif(btrim(coalesce(p_special_instructions, '')), ''),
    nullif(btrim(coalesce(p_item_notes, '')), ''),
    v_sort
  )
  returning * into v_item;

  if p_modifier_ids is not null then
    foreach v_modifier_id in array p_modifier_ids loop
      insert into public.restaurant_cart_item_modifiers (cart_item_id, modifier_id, company_id)
      values (v_item.id, v_modifier_id, v_cart.company_id);
    end loop;
  end if;

  update public.restaurant_carts
  set last_priced_at = null,
      last_pricing_breakdown = null
  where id = v_cart.id;

  return v_item;
end;
$$;

create or replace function public.restaurant_cart_update_item(
  p_cart_id uuid,
  p_item_id uuid,
  p_quantity integer,
  p_variant_id uuid,
  p_modifier_ids uuid[],
  p_special_instructions text,
  p_item_notes text,
  p_session_key text
)
returns public.restaurant_cart_items
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_item public.restaurant_cart_items;
  v_modifier_id uuid;
begin
  v_cart := internal.restaurant_cart_assert_open(
    internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate')
  );

  select * into v_item
  from public.restaurant_cart_items
  where id = p_item_id
    and cart_id = v_cart.id
    and company_id = v_cart.company_id
  for update;
  if v_item.id is null then
    raise exception 'item_not_found';
  end if;

  perform internal.restaurant_price_line(
    v_cart.company_id,
    v_cart.branch_id,
    v_item.product_id,
    p_variant_id,
    coalesce(p_modifier_ids, '{}'::uuid[]),
    p_quantity,
    btrim(v_cart.currency),
    v_item.id,
    p_special_instructions,
    p_item_notes,
    v_item.sort_order
  );

  update public.restaurant_cart_items
  set quantity = p_quantity,
      variant_id = p_variant_id,
      special_instructions = nullif(btrim(coalesce(p_special_instructions, '')), ''),
      item_notes = nullif(btrim(coalesce(p_item_notes, '')), '')
  where id = v_item.id
  returning * into v_item;

  delete from public.restaurant_cart_item_modifiers
  where cart_item_id = v_item.id;

  if p_modifier_ids is not null then
    foreach v_modifier_id in array p_modifier_ids loop
      insert into public.restaurant_cart_item_modifiers (cart_item_id, modifier_id, company_id)
      values (v_item.id, v_modifier_id, v_cart.company_id);
    end loop;
  end if;

  update public.restaurant_carts
  set last_priced_at = null,
      last_pricing_breakdown = null
  where id = v_cart.id;

  return v_item;
end;
$$;

create or replace function public.restaurant_cart_remove_item(
  p_cart_id uuid,
  p_item_id uuid,
  p_session_key text
)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_item_id uuid;
begin
  v_cart := internal.restaurant_cart_assert_open(
    internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate')
  );

  delete from public.restaurant_cart_items
  where id = p_item_id
    and cart_id = v_cart.id
    and company_id = v_cart.company_id
  returning id into v_item_id;

  if v_item_id is null then
    raise exception 'item_not_found';
  end if;

  update public.restaurant_carts
  set last_priced_at = null,
      last_pricing_breakdown = null
  where id = v_cart.id;
end;
$$;

create or replace function public.restaurant_cart_price(
  p_cart_id uuid,
  p_session_key text
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_breakdown jsonb;
begin
  v_cart := internal.restaurant_cart_assert_open(
    internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate')
  );
  -- Never trusts client prices. Recomputes from the published menu.
  v_breakdown := internal.restaurant_cart_price_breakdown(v_cart);
  update public.restaurant_carts
  set last_priced_at = now(),
      last_pricing_breakdown = v_breakdown
  where id = v_cart.id;
  return v_breakdown;
end;
$$;

create or replace function public.restaurant_order_confirm(
  p_cart_id uuid,
  p_idempotency_key text,
  p_session_key text
)
returns public.restaurant_orders
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_existing public.restaurant_orders;
  v_order public.restaurant_orders;
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_breakdown jsonb;
  v_item jsonb;
  v_subtotal numeric(12,2);
  v_delivery_fee numeric(12,2);
  v_tax numeric(12,2);
  v_total numeric(12,2);
  v_tax_mode text;
  v_tax_percent numeric(6,3);
  v_payment_status text;
  v_cod boolean := false;
  v_accepting boolean := false;
  v_order_number text;
begin
  if v_key is null or char_length(v_key) > 200 then
    raise exception 'invalid_idempotency_key';
  end if;

  v_cart := internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate');
  perform pg_advisory_xact_lock(hashtextextended(v_cart.company_id::text || ':' || v_key, 0));

  select * into v_existing
  from public.restaurant_orders
  where company_id = v_cart.company_id
    and idempotency_key = v_key
  for update;

  if v_existing.id is not null then
    if v_existing.cart_id = v_cart.id
       or auth.role() = 'service_role'
       or internal.super_admin_cross_company()
       or internal.company_has_permission(v_cart.company_id, 'restaurant.orders.view')
       or internal.company_has_permission(v_cart.company_id, 'restaurant.orders.manage') then
      return v_existing;
    end if;
    raise exception 'idempotency_key_reused';
  end if;

  v_cart := internal.restaurant_cart_assert_open(v_cart);

  select coalesce(bs.accepting_orders, false), coalesce(bs.cod_enabled, false)
    into v_accepting, v_cod
  from public.restaurant_branch_settings bs
  where bs.branch_id = v_cart.branch_id
    and bs.company_id = v_cart.company_id;

  if not coalesce(v_accepting, false) then
    raise exception 'branch_not_accepting';
  end if;
  if v_cart.fulfillment_method not in ('pickup', 'delivery') then
    raise exception 'fulfillment_required';
  end if;
  if not exists (
    select 1 from public.restaurant_cart_items i where i.cart_id = v_cart.id
  ) then
    raise exception 'cart_empty';
  end if;

  -- Fresh server price. Does not read last_pricing_breakdown or any client total.
  v_breakdown := internal.restaurant_cart_price_breakdown(v_cart);
  if jsonb_array_length(coalesce(v_breakdown->'items', '[]'::jsonb)) = 0 then
    raise exception 'cart_empty';
  end if;

  v_subtotal := round((v_breakdown->>'subtotal')::numeric, 2);
  v_delivery_fee := round((v_breakdown->>'delivery_fee')::numeric, 2);
  v_tax := round((v_breakdown->>'tax_amount')::numeric, 2);
  v_total := round((v_breakdown->>'total')::numeric, 2);
  v_tax_mode := nullif(v_breakdown->>'tax_mode', '');
  v_tax_percent := coalesce((v_breakdown->>'tax_percent')::numeric, 0);

  if v_tax_mode = 'exclusive' then
    if v_total <> round(v_subtotal + v_delivery_fee + v_tax, 2) then
      raise exception 'invalid_price';
    end if;
  elsif v_total <> round(v_subtotal + v_delivery_fee, 2) then
    raise exception 'invalid_price';
  end if;

  -- Online payment is not enabled. A positive total is cash on delivery or refused.
  if v_total > 0 then
    if coalesce(v_cod, false) then
      v_payment_status := 'cod_pending';
    else
      raise exception 'payment_unavailable';
    end if;
  else
    v_payment_status := 'unpaid';
  end if;

  v_order_number := 'R-' || to_char(now() at time zone 'utc', 'YYYYMMDD') || '-'
    || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));

  insert into public.restaurant_orders (
    company_id, branch_id, order_number, cart_id, customer_id, guest_contact,
    source_channel, fulfillment_method, delivery_zone_id, delivery_address_snapshot,
    currency, subtotal, delivery_fee, tax_amount, total, tax_mode, tax_percent,
    pricing_breakdown, status, payment_status, fulfillment_status,
    idempotency_key, confirmed_at, created_by
  ) values (
    v_cart.company_id,
    v_cart.branch_id,
    v_order_number,
    v_cart.id,
    v_cart.customer_id,
    v_cart.guest_contact,
    v_cart.source_channel,
    v_cart.fulfillment_method,
    case when v_cart.fulfillment_method = 'delivery' then v_cart.delivery_zone_id else null end,
    case when v_cart.fulfillment_method = 'delivery' then v_cart.delivery_address else null end,
    btrim(v_cart.currency),
    v_subtotal,
    v_delivery_fee,
    v_tax,
    v_total,
    v_tax_mode,
    v_tax_percent,
    v_breakdown,
    'pending',
    v_payment_status,
    'pending',
    v_key,
    now(),
    auth.uid()
  )
  returning * into v_order;

  for v_item in
    select value from jsonb_array_elements(v_breakdown->'items')
  loop
    insert into public.restaurant_order_items (
      order_id, company_id, product_id, product_name, product_description,
      quantity, unit_price, line_subtotal, currency, variant_snapshot,
      modifiers_snapshot, special_instructions, item_notes, sort_order
    ) values (
      v_order.id,
      v_cart.company_id,
      (v_item->>'product_id')::uuid,
      v_item->>'product_name',
      nullif(v_item->>'product_description', ''),
      (v_item->>'quantity')::integer,
      round((v_item->>'unit_price')::numeric, 2),
      round((v_item->>'line_subtotal')::numeric, 2),
      btrim(v_cart.currency),
      nullif(v_item->'variant_snapshot', 'null'::jsonb),
      coalesce(v_item->'modifiers_snapshot', '[]'::jsonb),
      nullif(v_item->>'special_instructions', ''),
      nullif(v_item->>'item_notes', ''),
      coalesce((v_item->>'sort_order')::integer, 0)
    );
  end loop;

  -- Cart is confirmed. Items stay in place so the snapshot source remains visible.
  -- content_language is left unchanged and items are not cleared.
  update public.restaurant_carts
  set status = 'confirmed',
      last_priced_at = now(),
      last_pricing_breakdown = v_breakdown
  where id = v_cart.id;

  perform internal.restaurant_audit(
    v_cart.company_id, 'CREATE', 'restaurant_orders', v_order.id::text,
    jsonb_build_object(
      'order_number', v_order.order_number,
      'cart_id', v_cart.id,
      'total', v_total,
      'payment_status', v_payment_status
    )
  );

  return v_order;
exception
  when unique_violation then
    select * into v_existing
    from public.restaurant_orders
    where company_id = v_cart.company_id
      and idempotency_key = v_key;
    if v_existing.id is not null then
      return v_existing;
    end if;
    raise;
end;
$$;

create or replace function public.restaurant_order_get(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_order public.restaurant_orders;
begin
  v_company_id := internal.restaurant_assert_orders_access('view');
  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and company_id = v_company_id;
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;
  return jsonb_build_object(
    'order', to_jsonb(v_order),
    'items', coalesce((
      select jsonb_agg(to_jsonb(i) order by i.sort_order, i.created_at, i.id)
      from public.restaurant_order_items i
      where i.order_id = v_order.id
        and i.company_id = v_company_id
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.restaurant_order_list(p_limit integer default 50)
returns setof public.restaurant_orders
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
begin
  v_company_id := internal.restaurant_assert_orders_access('view');
  return query
  select o.*
  from public.restaurant_orders o
  where o.company_id = v_company_id
  order by o.created_at desc
  limit v_limit;
end;
$$;

create or replace function public.restaurant_order_transition_status(
  p_order_id uuid,
  p_status text
)
returns public.restaurant_orders
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_order public.restaurant_orders;
  v_next text := nullif(btrim(coalesce(p_status, '')), '');
  v_fulfillment text;
begin
  v_company_id := internal.restaurant_assert_orders_access('manage');
  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and company_id = v_company_id
  for update;
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;

  perform internal.restaurant_order_assert_status_transition(v_order.status, v_next);

  v_fulfillment := v_order.fulfillment_status;
  if v_next = 'cancelled'
     and v_order.fulfillment_status not in ('delivered', 'cancelled') then
    v_fulfillment := 'cancelled';
  end if;

  update public.restaurant_orders
  set status = v_next,
      fulfillment_status = v_fulfillment
  where id = v_order.id
  returning * into v_order;

  perform internal.restaurant_audit(
    v_company_id, 'UPDATE', 'restaurant_orders', v_order.id::text,
    jsonb_build_object('status', v_next, 'fulfillment_status', v_fulfillment)
  );
  return v_order;
end;
$$;

create or replace function public.restaurant_order_transition_fulfillment(
  p_order_id uuid,
  p_status text
)
returns public.restaurant_orders
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_order public.restaurant_orders;
  v_next text := nullif(btrim(coalesce(p_status, '')), '');
begin
  v_company_id := internal.restaurant_assert_orders_access('manage');
  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and company_id = v_company_id
  for update;
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;

  if v_next = 'out_for_delivery' and v_order.fulfillment_method is distinct from 'delivery' then
    raise exception 'fulfillment_method_mismatch';
  end if;
  if v_next = 'ready_for_pickup' and v_order.fulfillment_method is distinct from 'pickup' then
    raise exception 'fulfillment_method_mismatch';
  end if;

  perform internal.restaurant_order_assert_fulfillment_transition(v_order.fulfillment_status, v_next);

  update public.restaurant_orders
  set fulfillment_status = v_next
  where id = v_order.id
  returning * into v_order;

  perform internal.restaurant_audit(
    v_company_id, 'UPDATE', 'restaurant_orders', v_order.id::text,
    jsonb_build_object('fulfillment_status', v_next)
  );
  return v_order;
end;
$$;

-- Cash collection only. There is no restaurant_order_mark_paid RPC.
-- paid is reachable solely from cod_pending. Online payment confirmation is out of scope.
create or replace function public.restaurant_order_mark_cod_collected(p_order_id uuid)
returns public.restaurant_orders
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_order public.restaurant_orders;
begin
  v_company_id := internal.restaurant_assert_orders_access('manage');
  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and company_id = v_company_id
  for update;
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;
  if v_order.payment_status is distinct from 'cod_pending' then
    raise exception 'payment_not_cod_pending';
  end if;

  update public.restaurant_orders
  set payment_status = 'paid'
  where id = v_order.id
    and payment_status = 'cod_pending'
  returning * into v_order;

  perform internal.restaurant_audit(
    v_company_id, 'UPDATE', 'restaurant_orders', v_order.id::text,
    jsonb_build_object('payment_status', 'paid', 'cod_collected', true)
  );
  return v_order;
end;
$$;

revoke all on function public.restaurant_delivery_zone_save(uuid, uuid, text, numeric, boolean, integer) from public, anon;
revoke all on function public.restaurant_delivery_zone_list(uuid) from public, anon;
revoke all on function public.restaurant_cart_create(uuid, text, text, text) from public, anon;
revoke all on function public.restaurant_cart_get(uuid, text) from public, anon;
revoke all on function public.restaurant_cart_set_fulfillment(uuid, text, uuid, jsonb, text) from public, anon;
revoke all on function public.restaurant_cart_set_guest_contact(uuid, jsonb, text) from public, anon;
revoke all on function public.restaurant_cart_add_item(uuid, uuid, integer, uuid, uuid[], text, text, text) from public, anon;
revoke all on function public.restaurant_cart_update_item(uuid, uuid, integer, uuid, uuid[], text, text, text) from public, anon;
revoke all on function public.restaurant_cart_remove_item(uuid, uuid, text) from public, anon;
revoke all on function public.restaurant_cart_price(uuid, text) from public, anon;
revoke all on function public.restaurant_order_confirm(uuid, text, text) from public, anon;
revoke all on function public.restaurant_order_get(uuid) from public, anon;
revoke all on function public.restaurant_order_list(integer) from public, anon;
revoke all on function public.restaurant_order_transition_status(uuid, text) from public, anon;
revoke all on function public.restaurant_order_transition_fulfillment(uuid, text) from public, anon;
revoke all on function public.restaurant_order_mark_cod_collected(uuid) from public, anon;

grant execute on function public.restaurant_delivery_zone_save(uuid, uuid, text, numeric, boolean, integer) to authenticated, service_role;
grant execute on function public.restaurant_delivery_zone_list(uuid) to authenticated, service_role;
grant execute on function public.restaurant_cart_create(uuid, text, text, text) to authenticated, service_role;
grant execute on function public.restaurant_cart_get(uuid, text) to authenticated, service_role;
grant execute on function public.restaurant_cart_set_fulfillment(uuid, text, uuid, jsonb, text) to authenticated, service_role;
grant execute on function public.restaurant_cart_set_guest_contact(uuid, jsonb, text) to authenticated, service_role;
grant execute on function public.restaurant_cart_add_item(uuid, uuid, integer, uuid, uuid[], text, text, text) to authenticated, service_role;
grant execute on function public.restaurant_cart_update_item(uuid, uuid, integer, uuid, uuid[], text, text, text) to authenticated, service_role;
grant execute on function public.restaurant_cart_remove_item(uuid, uuid, text) to authenticated, service_role;
grant execute on function public.restaurant_cart_price(uuid, text) to authenticated, service_role;
grant execute on function public.restaurant_order_confirm(uuid, text, text) to authenticated, service_role;
grant execute on function public.restaurant_order_get(uuid) to authenticated, service_role;
grant execute on function public.restaurant_order_list(integer) to authenticated, service_role;
grant execute on function public.restaurant_order_transition_status(uuid, text) to authenticated, service_role;
grant execute on function public.restaurant_order_transition_fulfillment(uuid, text) to authenticated, service_role;
grant execute on function public.restaurant_order_mark_cod_collected(uuid) to authenticated, service_role;

do $$
declare
  v_missing integer;
begin
  if to_regclass('public.restaurant_delivery_zones') is null
     or to_regclass('public.restaurant_carts') is null
     or to_regclass('public.restaurant_cart_items') is null
     or to_regclass('public.restaurant_cart_item_modifiers') is null
     or to_regclass('public.restaurant_orders') is null
     or to_regclass('public.restaurant_order_items') is null then
    raise exception '536 fail-closed: ordering tables missing';
  end if;

  if to_regprocedure('public.restaurant_order_confirm(uuid, text, text)') is null
     or to_regprocedure('public.restaurant_cart_price(uuid, text)') is null
     or to_regprocedure('public.restaurant_order_mark_cod_collected(uuid)') is null then
    raise exception '536 fail-closed: ordering RPCs missing';
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conname = 'restaurant_orders_company_idempotency_key'
      and conrelid = 'public.restaurant_orders'::regclass
  ) then
    raise exception '536 fail-closed: idempotency unique missing';
  end if;

  select count(*)::int into v_missing
  from (values ('restaurant.orders.view'), ('restaurant.orders.manage')) as required(code)
  where not exists (select 1 from public.permissions p where p.code = required.code);
  if v_missing <> 0 then
    raise exception '536 fail-closed: missing restaurant order permissions';
  end if;

  if (
    select count(*)
    from public.feature_definition_permissions
    where feature_code = 'restaurants'
      and permission_code in ('restaurant.orders.view', 'restaurant.orders.manage')
  ) <> 2 then
    raise exception '536 fail-closed: restaurant order permissions not mapped to restaurants';
  end if;

  if (
    select count(*)
    from public.platform_role_template_permissions
    where permission_code in ('restaurant.orders.view', 'restaurant.orders.manage')
      and template_key in ('admin', 'manager')
  ) <> 4 then
    raise exception '536 fail-closed: admin or manager template missing restaurant order permissions';
  end if;
end $$;
