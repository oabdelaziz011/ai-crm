-- =============================================================================
-- 540 — Restaurant POS, tables, kitchen and daily numbering (Phase 7)
-- =============================================================================
-- Branch tables, counter and dine-in orders through the existing cart and
-- pricing engine, kitchen tickets, a short per-branch display number, and a
-- receipt payload. order_number stays the immutable reference.
--
-- order_type mirrors fulfillment_method: pickup = takeaway, delivery = delivery,
-- dine_in = dine_in. kitchen_status is independent of order status, payment
-- status and delivery. No sales_orders or billing tables are touched.
-- =============================================================================

alter table public.restaurant_settings
  add column if not exists sequence_reset text not null default 'daily',
  add column if not exists kitchen_target_minutes integer not null default 20;

alter table public.restaurant_settings
  drop constraint if exists restaurant_settings_sequence_reset_check,
  drop constraint if exists restaurant_settings_kitchen_target_check;
alter table public.restaurant_settings
  add constraint restaurant_settings_sequence_reset_check
    check (sequence_reset in ('daily', 'never')),
  add constraint restaurant_settings_kitchen_target_check
    check (kitchen_target_minutes between 1 and 1440);

create table if not exists public.restaurant_tables (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 60),
  capacity integer not null default 2 check (capacity between 1 and 200),
  is_active boolean not null default true,
  occupancy text not null default 'vacant' check (occupancy in ('vacant', 'occupied')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_restaurant_tables_branch_name
  on public.restaurant_tables (branch_id, lower(name));
create index if not exists idx_restaurant_tables_company
  on public.restaurant_tables (company_id, branch_id);

create table if not exists public.restaurant_order_sequences (
  branch_id uuid not null references public.branches(id) on delete cascade,
  business_date date not null,
  company_id uuid not null references public.companies(id) on delete cascade,
  last_number integer not null check (last_number >= 0),
  primary key (branch_id, business_date)
);

comment on table public.restaurant_order_sequences is
  'Display number counters. When sequence_reset is never the row uses business_date 1970-01-01.';

-- -----------------------------------------------------------------------------
-- Cart and order columns
-- -----------------------------------------------------------------------------

alter table public.restaurant_carts
  add column if not exists order_type text,
  add column if not exists table_id uuid references public.restaurant_tables(id) on delete set null;

alter table public.restaurant_orders
  add column if not exists order_type text,
  add column if not exists table_id uuid references public.restaurant_tables(id) on delete set null,
  add column if not exists table_released_at timestamptz,
  add column if not exists display_number integer,
  add column if not exists display_date date,
  add column if not exists kitchen_status text not null default 'new';

alter table public.restaurant_carts
  drop constraint if exists restaurant_carts_fulfillment_method_check,
  drop constraint if exists restaurant_carts_source_channel_check,
  drop constraint if exists restaurant_carts_order_type_check;
alter table public.restaurant_carts
  add constraint restaurant_carts_fulfillment_method_check
    check (fulfillment_method is null or fulfillment_method in ('pickup', 'delivery', 'dine_in')),
  add constraint restaurant_carts_source_channel_check
    check (source_channel in ('internal', 'website', 'whatsapp', 'messenger', 'instagram', 'api', 'pos')),
  add constraint restaurant_carts_order_type_check
    check (order_type is null or order_type in ('dine_in', 'takeaway', 'delivery'));

alter table public.restaurant_orders
  drop constraint if exists restaurant_orders_fulfillment_method_check,
  drop constraint if exists restaurant_orders_source_channel_check,
  drop constraint if exists restaurant_orders_order_type_check,
  drop constraint if exists restaurant_orders_kitchen_status_check;
alter table public.restaurant_orders
  add constraint restaurant_orders_fulfillment_method_check
    check (fulfillment_method in ('pickup', 'delivery', 'dine_in')),
  add constraint restaurant_orders_source_channel_check
    check (source_channel in ('internal', 'website', 'whatsapp', 'messenger', 'instagram', 'api', 'pos')),
  add constraint restaurant_orders_order_type_check
    check (order_type in ('dine_in', 'takeaway', 'delivery')),
  add constraint restaurant_orders_kitchen_status_check
    check (kitchen_status in ('new', 'preparing', 'ready', 'served', 'completed'));

-- Backfill without the order guards: these columns did not exist at confirm.
alter table public.restaurant_orders disable trigger user;
alter table public.restaurant_carts disable trigger user;

update public.restaurant_carts
set order_type = case fulfillment_method when 'pickup' then 'takeaway' else fulfillment_method end
where order_type is null and fulfillment_method is not null;

update public.restaurant_orders
set order_type = case fulfillment_method when 'pickup' then 'takeaway' else fulfillment_method end,
    kitchen_status = case
      when status = 'completed' then 'completed'
      when status in ('ready', 'out_for_delivery') then 'ready'
      when status = 'preparing' then 'preparing'
      else 'new'
    end
where order_type is null;

with numbered as (
  select
    o.id,
    (o.created_at at time zone coalesce(tz.name, 'UTC'))::date as business_date,
    row_number() over (
      partition by o.branch_id, (o.created_at at time zone coalesce(tz.name, 'UTC'))::date
      order by o.created_at, o.id
    ) as n
  from public.restaurant_orders o
  join public.branches b on b.id = o.branch_id
  left join pg_catalog.pg_timezone_names tz on tz.name = b.timezone
  where o.display_number is null
)
update public.restaurant_orders o
set display_number = numbered.n,
    display_date = numbered.business_date
from numbered
where o.id = numbered.id;

alter table public.restaurant_orders enable trigger user;
alter table public.restaurant_carts enable trigger user;

alter table public.restaurant_orders
  alter column order_type set not null,
  alter column display_number set not null,
  alter column display_date set not null;

create unique index if not exists idx_restaurant_orders_branch_display
  on public.restaurant_orders (branch_id, display_date, display_number);
create unique index if not exists idx_restaurant_orders_open_table
  on public.restaurant_orders (table_id)
  where table_id is not null and table_released_at is null and status <> 'cancelled';
create unique index if not exists idx_restaurant_carts_open_table
  on public.restaurant_carts (table_id)
  where table_id is not null and status = 'open';

comment on column public.restaurant_orders.display_number is
  'Short number called at the counter. Unique per branch and business date. order_number remains the reference.';
comment on column public.restaurant_orders.display_date is
  'Business date in the branch timezone.';
comment on column public.restaurant_orders.kitchen_status is
  'Least advanced open kitchen ticket. Independent of order, payment and delivery status.';

-- -----------------------------------------------------------------------------
-- Kitchen tickets
-- -----------------------------------------------------------------------------

create table if not exists public.restaurant_kitchen_tickets (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  order_id uuid not null references public.restaurant_orders(id) on delete cascade,
  sequence integer not null check (sequence > 0),
  status text not null default 'new'
    check (status in ('new', 'preparing', 'ready', 'served', 'completed', 'cancelled')),
  idempotency_key text,
  started_at timestamptz,
  ready_at timestamptz,
  served_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default now(),
  constraint restaurant_kitchen_tickets_order_sequence_key unique (order_id, sequence),
  constraint restaurant_kitchen_tickets_order_idempotency_key unique (order_id, idempotency_key)
);

create index if not exists idx_restaurant_kitchen_tickets_queue
  on public.restaurant_kitchen_tickets (branch_id, status, created_at);

create table if not exists public.restaurant_kitchen_ticket_items (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.restaurant_kitchen_tickets(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  order_item_id uuid not null references public.restaurant_order_items(id) on delete cascade,
  product_name text not null,
  quantity integer not null check (quantity > 0),
  variant_snapshot jsonb,
  modifiers_snapshot jsonb not null default '[]'::jsonb,
  special_instructions text,
  item_notes text,
  sort_order integer not null default 0,
  constraint restaurant_kitchen_ticket_items_order_item_key unique (order_item_id)
);

create index if not exists idx_restaurant_kitchen_ticket_items_ticket
  on public.restaurant_kitchen_ticket_items (ticket_id, sort_order);

comment on table public.restaurant_kitchen_ticket_items is
  'An order line is sent to the kitchen once. Unique order_item_id keeps later tickets to new lines only.';

drop trigger if exists restaurant_tables_updated_at on public.restaurant_tables;
create trigger restaurant_tables_updated_at
  before update on public.restaurant_tables
  for each row execute function public.set_updated_at();

drop trigger if exists restaurant_kitchen_tickets_updated_at on public.restaurant_kitchen_tickets;
create trigger restaurant_kitchen_tickets_updated_at
  before update on public.restaurant_kitchen_tickets
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- Triggers
-- -----------------------------------------------------------------------------

create or replace function internal.restaurant_table_sync_occupancy(p_table_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update public.restaurant_tables t
  set occupancy = case
    when exists (
      select 1 from public.restaurant_carts c
      where c.table_id = t.id and c.status = 'open' and c.expires_at > now()
    ) or exists (
      select 1 from public.restaurant_orders o
      where o.table_id = t.id and o.table_released_at is null and o.status <> 'cancelled'
    ) then 'occupied'
    else 'vacant'
  end
  where t.id = p_table_id;
$$;

create or replace function internal.restaurant_cart_pos_sync()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.fulfillment_method is not null then
    new.order_type := case new.fulfillment_method when 'pickup' then 'takeaway' else new.fulfillment_method end;
  end if;
  if new.table_id is not null
     and (tg_op = 'INSERT' or new.table_id is distinct from old.table_id)
     and not exists (
       select 1 from public.restaurant_tables t
       where t.id = new.table_id
         and t.company_id = new.company_id
         and t.branch_id = new.branch_id
         and t.is_active
     ) then
    raise exception 'table_forbidden';
  end if;
  return new;
end;
$$;

drop trigger if exists restaurant_cart_pos_sync on public.restaurant_carts;
create trigger restaurant_cart_pos_sync
  before insert or update on public.restaurant_carts
  for each row execute function internal.restaurant_cart_pos_sync();

create or replace function internal.restaurant_next_display_number(
  p_company_id uuid,
  p_branch_id uuid,
  out o_display_date date,
  out o_display_number integer
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_timezone text;
  v_mode text;
  v_key date;
  v_floor integer;
begin
  select tz.name into v_timezone
  from public.branches b
  join pg_catalog.pg_timezone_names tz on tz.name = b.timezone
  where b.id = p_branch_id;
  o_display_date := (now() at time zone coalesce(v_timezone, 'UTC'))::date;

  select s.sequence_reset into v_mode
  from public.restaurant_settings s
  where s.company_id = p_company_id;
  v_mode := coalesce(v_mode, 'daily');
  v_key := case when v_mode = 'never' then date '1970-01-01' else o_display_date end;

  perform pg_advisory_xact_lock(
    hashtextextended('restaurant_order_seq:' || p_branch_id::text || ':' || v_key::text, 0)
  );

  -- The floor keeps numbers unique after the reset mode or timezone changes.
  select coalesce(max(o.display_number), 0) into v_floor
  from public.restaurant_orders o
  where o.branch_id = p_branch_id
    and (v_mode = 'never' or o.display_date = o_display_date);

  insert into public.restaurant_order_sequences as s (branch_id, business_date, company_id, last_number)
  values (p_branch_id, v_key, p_company_id, v_floor + 1)
  on conflict (branch_id, business_date) do update
  set last_number = greatest(s.last_number, v_floor) + 1
  returning s.last_number into o_display_number;
end;
$$;

create or replace function internal.restaurant_order_numbering()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  new.table_id := null;
  if new.cart_id is not null then
    select c.table_id into new.table_id
    from public.restaurant_carts c
    where c.id = new.cart_id
      and c.company_id = new.company_id;
  end if;
  new.order_type := case new.fulfillment_method when 'pickup' then 'takeaway' else new.fulfillment_method end;
  if new.order_type = 'dine_in' then
    if new.table_id is null then
      raise exception 'table_required';
    end if;
  else
    new.table_id := null;
  end if;
  new.table_released_at := null;
  new.kitchen_status := 'new';
  select n.o_display_date, n.o_display_number
    into new.display_date, new.display_number
  from internal.restaurant_next_display_number(new.company_id, new.branch_id) n;
  return new;
end;
$$;

create or replace function internal.restaurant_order_pos_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.display_number is distinct from old.display_number
     or new.display_date is distinct from old.display_date
     or new.order_type is distinct from old.order_type
     or (new.table_id is distinct from old.table_id and new.table_id is not null) then
    raise exception 'order_snapshot_immutable';
  end if;
  return new;
end;
$$;

-- Trigger names run after restaurant_order_guard, which sets company_id.
drop trigger if exists restaurant_order_numbering on public.restaurant_orders;
create trigger restaurant_order_numbering
  before insert on public.restaurant_orders
  for each row execute function internal.restaurant_order_numbering();

drop trigger if exists restaurant_order_pos_guard on public.restaurant_orders;
create trigger restaurant_order_pos_guard
  before update on public.restaurant_orders
  for each row execute function internal.restaurant_order_pos_guard();

create or replace function internal.restaurant_table_occupancy_trigger()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  if tg_op <> 'INSERT' and old.table_id is not null then
    perform internal.restaurant_table_sync_occupancy(old.table_id);
  end if;
  if tg_op <> 'DELETE' and new.table_id is not null then
    perform internal.restaurant_table_sync_occupancy(new.table_id);
  end if;
  return null;
end;
$$;

drop trigger if exists restaurant_cart_table_occupancy on public.restaurant_carts;
create trigger restaurant_cart_table_occupancy
  after insert or update or delete on public.restaurant_carts
  for each row execute function internal.restaurant_table_occupancy_trigger();

drop trigger if exists restaurant_order_table_occupancy on public.restaurant_orders;
create trigger restaurant_order_table_occupancy
  after insert or update or delete on public.restaurant_orders
  for each row execute function internal.restaurant_table_occupancy_trigger();

create or replace function internal.restaurant_order_kitchen_on_cancel()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.restaurant_kitchen_tickets
  set status = 'cancelled'
  where order_id = new.id
    and status not in ('completed', 'cancelled');
  return null;
end;
$$;

drop trigger if exists restaurant_order_kitchen_on_cancel on public.restaurant_orders;
create trigger restaurant_order_kitchen_on_cancel
  after update of status on public.restaurant_orders
  for each row
  when (new.status = 'cancelled' and old.status is distinct from 'cancelled')
  execute function internal.restaurant_order_kitchen_on_cancel();

-- -----------------------------------------------------------------------------
-- Kitchen submission
-- -----------------------------------------------------------------------------

create or replace function internal.restaurant_kitchen_refresh_order(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stages constant text[] := array['new', 'preparing', 'ready', 'served', 'completed'];
  v_status text;
begin
  select case
      when bool_or(t.status = 'preparing') then 'preparing'
      else v_stages[min(array_position(v_stages, t.status))]
    end
    into v_status
  from public.restaurant_kitchen_tickets t
  where t.order_id = p_order_id
    and t.status <> 'cancelled';
  if v_status is not null then
    update public.restaurant_orders
    set kitchen_status = v_status
    where id = p_order_id
      and kitchen_status is distinct from v_status;
  end if;
end;
$$;

create or replace function internal.restaurant_kitchen_submit(
  p_order_id uuid,
  p_idempotency_key text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_ticket_id uuid;
  v_sequence integer;
begin
  select * into v_order from public.restaurant_orders where id = p_order_id for update;
  if v_order.id is null or v_order.status = 'cancelled' then
    return null;
  end if;
  if not exists (
    select 1 from public.restaurant_order_items i
    where i.order_id = v_order.id
      and not exists (
        select 1 from public.restaurant_kitchen_ticket_items k where k.order_item_id = i.id
      )
  ) then
    return null;
  end if;

  select coalesce(max(sequence), 0) + 1 into v_sequence
  from public.restaurant_kitchen_tickets
  where order_id = v_order.id;

  insert into public.restaurant_kitchen_tickets (
    company_id, branch_id, order_id, sequence, idempotency_key
  ) values (
    v_order.company_id, v_order.branch_id, v_order.id, v_sequence, p_idempotency_key
  )
  returning id into v_ticket_id;

  insert into public.restaurant_kitchen_ticket_items (
    ticket_id, company_id, order_item_id, product_name, quantity, variant_snapshot,
    modifiers_snapshot, special_instructions, item_notes, sort_order
  )
  select v_ticket_id, i.company_id, i.id, i.product_name, i.quantity, i.variant_snapshot,
         i.modifiers_snapshot, i.special_instructions, i.item_notes, i.sort_order
  from public.restaurant_order_items i
  where i.order_id = v_order.id
    and not exists (
      select 1 from public.restaurant_kitchen_ticket_items k where k.order_item_id = i.id
    );

  perform internal.restaurant_kitchen_refresh_order(v_order.id);
  return v_ticket_id;
end;
$$;

-- Unpaid online orders wait for the provider before the kitchen sees them.
create or replace function internal.restaurant_order_after_confirm(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
begin
  select * into v_order from public.restaurant_orders where id = p_order_id;
  if v_order.payment_method <> 'online'
     or v_order.total <= 0
     or v_order.payment_status = 'paid' then
    perform internal.restaurant_kitchen_submit(p_order_id);
  end if;
end;
$$;

create or replace function internal.restaurant_order_after_paid(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  perform internal.restaurant_kitchen_submit(p_order_id);
end;
$$;

-- -----------------------------------------------------------------------------
-- Permissions
-- -----------------------------------------------------------------------------

insert into public.permissions (code, category, module, action, description)
values
  ('restaurant.pos.manage', 'Restaurants', 'Restaurants', 'Manage', 'Take counter and dine-in orders at the point of sale'),
  ('restaurant.tables.view', 'Restaurants', 'Restaurants', 'View', 'View branch tables and occupancy'),
  ('restaurant.tables.manage', 'Restaurants', 'Restaurants', 'Manage', 'Create and edit branch tables'),
  ('restaurant.kitchen.view', 'Restaurants', 'Restaurants', 'View', 'View the branch kitchen queue'),
  ('restaurant.kitchen.manage', 'Restaurants', 'Restaurants', 'Manage', 'Advance kitchen tickets'),
  ('restaurant.receipts.print', 'Restaurants', 'Restaurants', 'Print', 'Print restaurant order receipts')
on conflict (code) do update
set category = excluded.category,
    module = excluded.module,
    action = excluded.action,
    description = excluded.description,
    updated_at = now();

insert into public.feature_definition_permissions (feature_code, permission_code)
select 'restaurants', code
from public.permissions
where code in (
  'restaurant.pos.manage', 'restaurant.tables.view', 'restaurant.tables.manage',
  'restaurant.kitchen.view', 'restaurant.kitchen.manage', 'restaurant.receipts.print'
)
on conflict (feature_code, permission_code) do nothing;

insert into public.platform_role_template_permissions (template_key, permission_code)
select t.template_key, p.code
from (values ('admin'), ('manager')) as t(template_key)
cross join public.permissions p
where p.code in (
  'restaurant.pos.manage', 'restaurant.tables.view', 'restaurant.tables.manage',
  'restaurant.kitchen.view', 'restaurant.kitchen.manage', 'restaurant.receipts.print'
)
on conflict (template_key, permission_code) do nothing;

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
cross join public.permissions p
where r.company_id is not null
  and r.role_type = 'DEFAULT'
  and r.template_key in ('admin', 'manager')
  and p.code in (
    'restaurant.pos.manage', 'restaurant.tables.view', 'restaurant.tables.manage',
    'restaurant.kitchen.view', 'restaurant.kitchen.manage', 'restaurant.receipts.print'
  )
on conflict do nothing;

-- -----------------------------------------------------------------------------
-- Replaced Phase 4 functions (dine_in)
-- -----------------------------------------------------------------------------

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
  if v_method is null or v_method not in ('pickup', 'delivery', 'dine_in') then
    raise exception 'invalid_fulfillment_method';
  end if;

  select coalesce(bs.pickup_enabled, false), coalesce(bs.delivery_enabled, false)
    into v_pickup, v_delivery
  from public.restaurant_branch_settings bs
  where bs.branch_id = v_cart.branch_id
    and bs.company_id = v_cart.company_id;

  if v_method = 'dine_in' then
    if v_cart.table_id is null then
      raise exception 'table_required';
    end if;
    update public.restaurant_carts
    set fulfillment_method = 'dine_in',
        delivery_zone_id = null,
        delivery_address = null,
        last_priced_at = null,
        last_pricing_breakdown = null
    where id = v_cart.id
    returning * into v_cart;
    return v_cart;
  end if;

  if v_method = 'pickup' then
    if not coalesce(v_pickup, false) then
      raise exception 'pickup_disabled';
    end if;
    update public.restaurant_carts
    set fulfillment_method = 'pickup',
        table_id = null,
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
      table_id = null,
      delivery_zone_id = p_delivery_zone_id,
      delivery_address = p_delivery_address,
      last_priced_at = null,
      last_pricing_breakdown = null
  where id = v_cart.id
  returning * into v_cart;
  return v_cart;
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
  if v_next = 'ready_for_pickup' and v_order.fulfillment_method not in ('pickup', 'dine_in') then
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

-- -----------------------------------------------------------------------------
-- Settings and tables
-- -----------------------------------------------------------------------------

create or replace function public.restaurant_pos_settings_save(
  p_sequence_reset text,
  p_kitchen_target_minutes integer
)
returns public.restaurant_settings
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.restaurant_settings;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.settings.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_settings_forbidden';
  end if;
  if p_sequence_reset is not null and p_sequence_reset not in ('daily', 'never') then
    raise exception 'invalid_sequence_reset';
  end if;
  if p_kitchen_target_minutes is not null
     and p_kitchen_target_minutes not between 1 and 1440 then
    raise exception 'invalid_kitchen_target';
  end if;
  update public.restaurant_settings
  set sequence_reset = coalesce(p_sequence_reset, sequence_reset),
      kitchen_target_minutes = coalesce(p_kitchen_target_minutes, kitchen_target_minutes)
  where company_id = v_company_id
  returning * into v_row;
  if v_row.company_id is null then
    raise exception 'settings_required';
  end if;
  return v_row;
end;
$$;

-- occupancy is computed live so an expired cart does not hold a table.
create or replace function public.restaurant_table_list(p_branch_id uuid)
returns setof public.restaurant_tables
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
begin
  v_company_id := internal.restaurant_assert_branch_permission(
    p_branch_id,
    array['restaurant.tables.view', 'restaurant.tables.manage', 'restaurant.pos.manage'],
    'restaurant_tables_forbidden'
  );
  return query
  select
    t.id, t.company_id, t.branch_id, t.name, t.capacity, t.is_active,
    case
      when exists (
        select 1 from public.restaurant_carts c
        where c.table_id = t.id and c.status = 'open' and c.expires_at > now()
      ) or exists (
        select 1 from public.restaurant_orders o
        where o.table_id = t.id and o.table_released_at is null and o.status <> 'cancelled'
      ) then 'occupied'
      else 'vacant'
    end,
    t.created_at, t.updated_at
  from public.restaurant_tables t
  where t.company_id = v_company_id
    and t.branch_id = p_branch_id
  order by t.name;
end;
$$;

create or replace function public.restaurant_table_save(
  p_id uuid,
  p_branch_id uuid,
  p_name text,
  p_capacity integer,
  p_is_active boolean default true
)
returns public.restaurant_tables
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_row public.restaurant_tables;
begin
  v_company_id := internal.restaurant_assert_branch_permission(
    p_branch_id, array['restaurant.tables.manage'], 'restaurant_tables_forbidden'
  );
  if not internal.restaurant_module_enabled(v_company_id) then
    raise exception 'module_disabled';
  end if;
  if v_name is null or char_length(v_name) > 60 then
    raise exception 'invalid_name';
  end if;
  if p_capacity is null or p_capacity not between 1 and 200 then
    raise exception 'invalid_capacity';
  end if;

  begin
    if p_id is null then
      insert into public.restaurant_tables (company_id, branch_id, name, capacity, is_active)
      values (v_company_id, p_branch_id, v_name, p_capacity, coalesce(p_is_active, true))
      returning * into v_row;
    else
      update public.restaurant_tables
      set name = v_name,
          capacity = p_capacity,
          is_active = coalesce(p_is_active, is_active)
      where id = p_id
        and company_id = v_company_id
        and branch_id = p_branch_id
      returning * into v_row;
      if v_row.id is null then
        raise exception 'table_forbidden';
      end if;
      if not v_row.is_active and v_row.occupancy = 'occupied' then
        raise exception 'table_occupied';
      end if;
    end if;
  exception
    when unique_violation then
      raise exception 'duplicate_table_name';
  end;

  perform internal.restaurant_audit(
    v_company_id, case when p_id is null then 'CREATE' else 'UPDATE' end,
    'restaurant_tables', v_row.id::text,
    jsonb_build_object('branch_id', p_branch_id, 'name', v_name)
  );
  return v_row;
end;
$$;

-- -----------------------------------------------------------------------------
-- Point of sale
-- -----------------------------------------------------------------------------

create or replace function public.restaurant_pos_cart_create(
  p_branch_id uuid,
  p_order_type text,
  p_table_id uuid default null,
  p_content_language text default null,
  p_session_key text default null
)
returns public.restaurant_carts
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_type text := nullif(btrim(coalesce(p_order_type, '')), '');
  v_language text := nullif(btrim(coalesce(p_content_language, '')), '');
  v_session text := coalesce(
    nullif(btrim(coalesce(p_session_key, '')), ''),
    'pos-' || replace(gen_random_uuid()::text, '-', '')
  );
  v_settings public.restaurant_branch_settings;
  v_ttl integer;
  v_currency text;
  v_cart public.restaurant_carts;
begin
  v_company_id := internal.restaurant_assert_branch_permission(
    p_branch_id, array['restaurant.pos.manage'], 'restaurant_pos_forbidden'
  );
  if not internal.restaurant_module_enabled(v_company_id) then
    raise exception 'module_disabled';
  end if;
  if v_type is null or v_type not in ('dine_in', 'takeaway', 'delivery') then
    raise exception 'invalid_order_type';
  end if;
  if v_language is not null and v_language not in ('ar', 'en', 'de') then
    raise exception 'invalid_language';
  end if;

  select * into v_settings
  from public.restaurant_branch_settings
  where branch_id = p_branch_id
    and company_id = v_company_id;
  if not coalesce(v_settings.accepting_orders, false) then
    raise exception 'branch_not_accepting';
  end if;
  if v_type = 'takeaway' and not coalesce(v_settings.pickup_enabled, false) then
    raise exception 'pickup_disabled';
  end if;
  if v_type = 'delivery' and not coalesce(v_settings.delivery_enabled, false) then
    raise exception 'delivery_disabled';
  end if;

  if v_type = 'dine_in' then
    if p_table_id is null then
      raise exception 'table_required';
    end if;
    perform 1
    from public.restaurant_tables t
    where t.id = p_table_id
      and t.company_id = v_company_id
      and t.branch_id = p_branch_id
      and t.is_active
    for update;
    if not found then
      raise exception 'table_forbidden';
    end if;
    update public.restaurant_carts
    set status = 'expired'
    where table_id = p_table_id
      and status = 'open'
      and expires_at <= now();
    if exists (
      select 1 from public.restaurant_carts c
      where c.table_id = p_table_id and c.status = 'open'
    ) or exists (
      select 1 from public.restaurant_orders o
      where o.table_id = p_table_id and o.table_released_at is null and o.status <> 'cancelled'
    ) then
      raise exception 'table_occupied';
    end if;
  elsif p_table_id is not null then
    raise exception 'table_not_allowed';
  end if;

  select s.cart_ttl_minutes,
         nullif(upper(btrim(coalesce(s.default_currency, ''))), '')
    into v_ttl, v_currency
  from public.restaurant_settings s
  where s.company_id = v_company_id;
  v_ttl := coalesce(v_ttl, internal.restaurant_cart_default_ttl_minutes());
  v_currency := coalesce(v_currency, 'USD');

  insert into public.restaurant_carts (
    company_id, branch_id, session_key, source_channel, currency, content_language,
    status, expires_at, created_by, order_type, table_id, fulfillment_method
  ) values (
    v_company_id, p_branch_id, v_session, 'pos', v_currency, v_language,
    'open', now() + make_interval(mins => v_ttl), auth.uid(), v_type, p_table_id,
    case v_type when 'takeaway' then 'pickup' when 'dine_in' then 'dine_in' end
  )
  returning * into v_cart;

  perform internal.restaurant_audit(
    v_company_id, 'CREATE', 'restaurant_carts', v_cart.id::text,
    jsonb_build_object('branch_id', p_branch_id, 'source_channel', 'pos', 'order_type', v_type)
  );
  return v_cart;
end;
$$;

create or replace function internal.restaurant_pos_cart_assert(p_cart_id uuid)
returns public.restaurant_carts
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
begin
  select * into v_cart from public.restaurant_carts where id = p_cart_id;
  if v_cart.id is null
     or (auth.role() <> 'service_role'
         and not internal.super_admin_cross_company()
         and v_cart.company_id is distinct from internal.current_company_id()) then
    raise exception 'cart_not_found';
  end if;
  perform internal.restaurant_assert_branch_permission(
    v_cart.branch_id, array['restaurant.pos.manage'], 'restaurant_pos_forbidden'
  );
  if v_cart.source_channel <> 'pos' then
    raise exception 'not_pos_cart';
  end if;
  return v_cart;
end;
$$;

create or replace function public.restaurant_pos_confirm(
  p_cart_id uuid,
  p_idempotency_key text,
  p_payment_method text default 'cash'
)
returns public.restaurant_orders
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_order public.restaurant_orders;
begin
  v_cart := internal.restaurant_pos_cart_assert(p_cart_id);
  select * into v_order
  from internal.restaurant_order_confirm_core(
    v_cart.id, p_idempotency_key, v_cart.session_key, coalesce(p_payment_method, 'cash')
  );
  return v_order;
end;
$$;

create or replace function public.restaurant_pos_cart_discard(p_cart_id uuid)
returns public.restaurant_carts
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
begin
  v_cart := internal.restaurant_pos_cart_assert(p_cart_id);
  update public.restaurant_carts
  set status = 'abandoned'
  where id = v_cart.id
    and status = 'open'
  returning * into v_cart;
  if v_cart.id is null then
    raise exception 'cart_not_open';
  end if;
  return v_cart;
end;
$$;

-- p_items: [{product_id, quantity, variant_id?, modifier_ids?,
-- special_instructions?, item_notes?}]. Prices come from the published menu.
create or replace function public.restaurant_pos_add_items_to_open_order(
  p_order_id uuid,
  p_items jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_ticket_id uuid;
  v_input jsonb;
  v_line jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_modifier_ids uuid[];
  v_sort integer;
  v_added numeric(14,2) := 0;
  v_subtotal numeric(12,2);
  v_tax numeric(12,2) := 0;
  v_total numeric(12,2);
begin
  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and company_id = internal.current_company_id()
  for update;
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;
  perform internal.restaurant_assert_branch_permission(
    v_order.branch_id, array['restaurant.pos.manage'], 'restaurant_pos_forbidden'
  );
  if not internal.restaurant_module_enabled(v_order.company_id) then
    raise exception 'module_disabled';
  end if;
  if v_key is null or char_length(v_key) > 200 then
    raise exception 'invalid_idempotency_key';
  end if;

  select t.id into v_ticket_id
  from public.restaurant_kitchen_tickets t
  where t.order_id = v_order.id and t.idempotency_key = v_key;
  if v_ticket_id is not null then
    return jsonb_build_object('order', to_jsonb(v_order), 'ticket_id', v_ticket_id, 'replayed', true);
  end if;

  if v_order.status in ('completed', 'cancelled') or v_order.table_released_at is not null then
    raise exception 'order_closed';
  end if;
  if v_order.order_type = 'delivery' then
    raise exception 'order_type_not_appendable';
  end if;
  if v_order.payment_method = 'online' or v_order.payment_status not in ('unpaid', 'cod_pending') then
    raise exception 'order_payment_locked';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) not between 1 and 50 then
    raise exception 'invalid_items';
  end if;

  select coalesce(max(sort_order), 0) into v_sort
  from public.restaurant_order_items
  where order_id = v_order.id;

  for v_input in select value from jsonb_array_elements(p_items)
  loop
    select coalesce(array_agg(value::uuid), '{}'::uuid[]) into v_modifier_ids
    from jsonb_array_elements_text(
      case when jsonb_typeof(v_input->'modifier_ids') = 'array'
           then v_input->'modifier_ids' else '[]'::jsonb end
    );
    v_sort := v_sort + 1;
    v_line := internal.restaurant_price_line(
      v_order.company_id,
      v_order.branch_id,
      (v_input->>'product_id')::uuid,
      nullif(v_input->>'variant_id', '')::uuid,
      v_modifier_ids,
      (v_input->>'quantity')::integer,
      btrim(v_order.currency),
      null,
      v_input->>'special_instructions',
      v_input->>'item_notes',
      v_sort
    );
    insert into public.restaurant_order_items (
      order_id, company_id, product_id, product_name, product_description,
      quantity, unit_price, line_subtotal, currency, variant_snapshot,
      modifiers_snapshot, special_instructions, item_notes, sort_order
    ) values (
      v_order.id,
      v_order.company_id,
      (v_line->>'product_id')::uuid,
      v_line->>'product_name',
      nullif(v_line->>'product_description', ''),
      (v_line->>'quantity')::integer,
      round((v_line->>'unit_price')::numeric, 2),
      round((v_line->>'line_subtotal')::numeric, 2),
      btrim(v_order.currency),
      nullif(v_line->'variant_snapshot', 'null'::jsonb),
      coalesce(v_line->'modifiers_snapshot', '[]'::jsonb),
      nullif(v_line->>'special_instructions', ''),
      nullif(v_line->>'item_notes', ''),
      v_sort
    );
    v_lines := v_lines || jsonb_build_array(v_line);
    v_added := v_added + (v_line->>'line_subtotal')::numeric;
  end loop;

  -- Tax mode and percent stay as frozen on the order at confirm.
  v_subtotal := round(v_order.subtotal + v_added, 2);
  if v_order.tax_mode = 'inclusive' and v_order.tax_percent > 0 then
    v_tax := round(v_subtotal - (v_subtotal / (1 + (v_order.tax_percent / 100))), 2);
    v_total := round(v_subtotal + v_order.delivery_fee, 2);
  elsif v_order.tax_mode = 'exclusive' and v_order.tax_percent > 0 then
    v_tax := round(v_subtotal * v_order.tax_percent / 100, 2);
    v_total := round(v_subtotal + v_order.delivery_fee + v_tax, 2);
  else
    v_total := round(v_subtotal + v_order.delivery_fee, 2);
  end if;

  perform set_config('valueor.restaurant_order_append', '1', true);
  update public.restaurant_orders
  set subtotal = v_subtotal,
      tax_amount = v_tax,
      total = v_total,
      pricing_breakdown = pricing_breakdown || jsonb_build_object(
        'items', coalesce(pricing_breakdown->'items', '[]'::jsonb) || v_lines,
        'subtotal', v_subtotal,
        'tax_amount', v_tax,
        'total', v_total
      ),
      payment_status = case
        when payment_status = 'unpaid' and payment_method = 'cash' and v_total > 0 then 'cod_pending'
        else payment_status
      end
  where id = v_order.id;
  perform set_config('valueor.restaurant_order_append', '', true);

  v_ticket_id := internal.restaurant_kitchen_submit(v_order.id, v_key);
  select * into v_order from public.restaurant_orders where id = v_order.id;

  perform internal.restaurant_audit(
    v_order.company_id, 'UPDATE', 'restaurant_orders', v_order.id::text,
    jsonb_build_object('added_lines', jsonb_array_length(v_lines), 'total', v_total)
  );
  return jsonb_build_object('order', to_jsonb(v_order), 'ticket_id', v_ticket_id, 'replayed', false);
end;
$$;

create or replace function public.restaurant_table_close(p_table_id uuid)
returns public.restaurant_tables
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_table public.restaurant_tables;
  v_order public.restaurant_orders;
begin
  select * into v_table
  from public.restaurant_tables
  where id = p_table_id
    and company_id = internal.current_company_id()
  for update;
  if v_table.id is null then
    raise exception 'table_forbidden';
  end if;
  perform internal.restaurant_assert_branch_permission(
    v_table.branch_id,
    array['restaurant.pos.manage', 'restaurant.tables.manage'],
    'restaurant_tables_forbidden'
  );

  select * into v_order
  from public.restaurant_orders
  where table_id = v_table.id
    and table_released_at is null
    and status <> 'cancelled'
  for update;
  if v_order.id is not null then
    if v_order.total > 0
       and v_order.payment_status not in ('paid', 'partially_refunded', 'refunded') then
      raise exception 'table_has_unpaid_order';
    end if;
    update public.restaurant_orders
    set table_released_at = now()
    where id = v_order.id;
  end if;

  update public.restaurant_carts
  set status = 'abandoned'
  where table_id = v_table.id
    and status = 'open';

  perform internal.restaurant_table_sync_occupancy(v_table.id);
  select * into v_table from public.restaurant_tables where id = v_table.id;
  perform internal.restaurant_audit(
    v_table.company_id, 'UPDATE', 'restaurant_tables', v_table.id::text,
    jsonb_build_object('closed_order_id', v_order.id)
  );
  return v_table;
end;
$$;

-- -----------------------------------------------------------------------------
-- Kitchen
-- -----------------------------------------------------------------------------

-- Oldest first. Ready tickets stay listed until served or completed.
create or replace function public.restaurant_kitchen_queue(p_branch_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_target integer;
begin
  v_company_id := internal.restaurant_assert_branch_permission(
    p_branch_id,
    array['restaurant.kitchen.view', 'restaurant.kitchen.manage'],
    'restaurant_kitchen_forbidden'
  );
  select s.kitchen_target_minutes into v_target
  from public.restaurant_settings s
  where s.company_id = v_company_id;
  v_target := coalesce(v_target, 20);

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'ticket_id', t.id,
      'sequence', t.sequence,
      'status', t.status,
      'order_id', o.id,
      'order_number', o.order_number,
      'display_number', o.display_number,
      'display_date', o.display_date,
      'order_type', o.order_type,
      'source_channel', o.source_channel,
      'table_name', tb.name,
      'created_at', t.created_at,
      'age_minutes', floor(extract(epoch from (now() - t.created_at)) / 60)::integer,
      'target_minutes', v_target,
      'overdue', t.status in ('new', 'preparing')
        and now() - t.created_at > make_interval(mins => v_target),
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'order_item_id', i.order_item_id,
          'product_name', i.product_name,
          'quantity', i.quantity,
          'variant', i.variant_snapshot,
          'modifiers', i.modifiers_snapshot,
          'special_instructions', i.special_instructions,
          'item_notes', i.item_notes
        ) order by i.sort_order, i.id)
        from public.restaurant_kitchen_ticket_items i
        where i.ticket_id = t.id
      ), '[]'::jsonb)
    ) order by t.created_at, t.sequence)
    from public.restaurant_kitchen_tickets t
    join public.restaurant_orders o on o.id = t.order_id
    left join public.restaurant_tables tb on tb.id = o.table_id
    where t.company_id = v_company_id
      and t.branch_id = p_branch_id
      and t.status in ('new', 'preparing', 'ready')
  ), '[]'::jsonb);
end;
$$;

create or replace function public.restaurant_kitchen_transition(
  p_ticket_id uuid,
  p_status text
)
returns public.restaurant_kitchen_tickets
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_ticket public.restaurant_kitchen_tickets;
  v_next text := nullif(btrim(coalesce(p_status, '')), '');
begin
  select * into v_ticket
  from public.restaurant_kitchen_tickets
  where id = p_ticket_id
    and company_id = internal.current_company_id();
  if v_ticket.id is null then
    raise exception 'ticket_not_found';
  end if;
  perform internal.restaurant_assert_branch_permission(
    v_ticket.branch_id, array['restaurant.kitchen.manage'], 'restaurant_kitchen_forbidden'
  );
  perform 1 from public.restaurant_orders where id = v_ticket.order_id for update;
  select * into v_ticket from public.restaurant_kitchen_tickets where id = p_ticket_id for update;

  if v_next is null or not (
    (v_ticket.status = 'new' and v_next = 'preparing')
    or (v_ticket.status = 'preparing' and v_next = 'ready')
    or (v_ticket.status = 'ready' and v_next in ('served', 'completed'))
    or (v_ticket.status = 'served' and v_next = 'completed')
  ) then
    raise exception 'invalid_kitchen_transition';
  end if;

  update public.restaurant_kitchen_tickets
  set status = v_next,
      started_at = case when v_next = 'preparing' then now() else started_at end,
      ready_at = case when v_next = 'ready' then now() else ready_at end,
      served_at = case when v_next = 'served' then now() else served_at end,
      completed_at = case when v_next = 'completed' then now() else completed_at end
  where id = v_ticket.id
  returning * into v_ticket;

  perform internal.restaurant_kitchen_refresh_order(v_ticket.order_id);
  perform internal.restaurant_audit(
    v_ticket.company_id, 'UPDATE', 'restaurant_kitchen_tickets', v_ticket.id::text,
    jsonb_build_object('status', v_next)
  );
  return v_ticket;
end;
$$;

-- -----------------------------------------------------------------------------
-- Receipt
-- -----------------------------------------------------------------------------

create or replace function public.restaurant_order_receipt_payload(p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
begin
  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and company_id = internal.current_company_id();
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;
  perform internal.restaurant_assert_branch_permission(
    v_order.branch_id, array['restaurant.receipts.print'], 'restaurant_receipts_forbidden'
  );

  return jsonb_build_object(
    'restaurant', (
      select jsonb_build_object('name', c.name, 'logo_path', s.logo_path)
      from public.companies c
      left join public.restaurant_settings s on s.company_id = c.id
      where c.id = v_order.company_id
    ),
    'branch', (
      select jsonb_build_object(
        'name', b.name,
        'address', nullif(concat_ws(', ',
          nullif(btrim(coalesce(b.address_line1, '')), ''),
          nullif(btrim(coalesce(b.address_line2, '')), ''),
          nullif(btrim(coalesce(b.city, '')), ''),
          nullif(btrim(coalesce(b.country, '')), '')
        ), ''),
        'phone', b.phone,
        'timezone', b.timezone
      )
      from public.branches b
      where b.id = v_order.branch_id
    ),
    'order', jsonb_build_object(
      'id', v_order.id,
      'order_number', v_order.order_number,
      'display_number', v_order.display_number,
      'display_date', v_order.display_date,
      'order_type', v_order.order_type,
      'source_channel', v_order.source_channel,
      'table_name', (select t.name from public.restaurant_tables t where t.id = v_order.table_id),
      'created_at', v_order.created_at,
      'status', v_order.status
    ),
    'customer', v_order.guest_contact,
    'delivery_address', v_order.delivery_address_snapshot,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', i.product_name,
        'quantity', i.quantity,
        'unit_price', i.unit_price,
        'line_subtotal', i.line_subtotal,
        'variant', i.variant_snapshot,
        'modifiers', i.modifiers_snapshot,
        'special_instructions', i.special_instructions,
        'item_notes', i.item_notes
      ) order by i.sort_order, i.created_at, i.id)
      from public.restaurant_order_items i
      where i.order_id = v_order.id
        and i.company_id = v_order.company_id
    ), '[]'::jsonb),
    'totals', jsonb_build_object(
      'currency', btrim(v_order.currency),
      'subtotal', v_order.subtotal,
      'delivery_fee', v_order.delivery_fee,
      'tax_mode', v_order.tax_mode,
      'tax_percent', v_order.tax_percent,
      'tax_amount', v_order.tax_amount,
      'total', v_order.total
    ),
    'payment', jsonb_build_object(
      'method', v_order.payment_method,
      'status', v_order.payment_status,
      'transaction_ref', coalesce(
        (select a.provider_txn_ref
         from public.restaurant_payment_attempts a
         where a.order_id = v_order.id
           and a.status in ('paid', 'partially_refunded', 'refunded')
         order by a.paid_at
         limit 1),
        (select e.payload->>'reference'
         from public.restaurant_payment_events e
         where e.order_id = v_order.id and e.event_type = 'terminal_recorded'
         order by e.created_at desc
         limit 1)
      )
    )
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- RLS and grants
-- -----------------------------------------------------------------------------

alter table public.restaurant_tables enable row level security;
alter table public.restaurant_order_sequences enable row level security;
alter table public.restaurant_kitchen_tickets enable row level security;
alter table public.restaurant_kitchen_ticket_items enable row level security;

drop policy if exists restaurant_tables_select on public.restaurant_tables;
create policy restaurant_tables_select on public.restaurant_tables
  for select to authenticated
  using (
    internal.super_admin_cross_company()
    or (
      company_id = internal.current_company_id()
      and (
        internal.company_has_permission(company_id, 'restaurant.tables.view')
        or internal.company_has_permission(company_id, 'restaurant.tables.manage')
        or internal.company_has_permission(company_id, 'restaurant.pos.manage')
      )
      and internal.restaurant_branch_in_scope(branch_id)
    )
  );

drop policy if exists restaurant_kitchen_tickets_select on public.restaurant_kitchen_tickets;
create policy restaurant_kitchen_tickets_select on public.restaurant_kitchen_tickets
  for select to authenticated
  using (
    internal.super_admin_cross_company()
    or (
      company_id = internal.current_company_id()
      and (
        internal.company_has_permission(company_id, 'restaurant.kitchen.view')
        or internal.company_has_permission(company_id, 'restaurant.kitchen.manage')
      )
      and internal.restaurant_branch_in_scope(branch_id)
    )
  );

drop policy if exists restaurant_kitchen_ticket_items_select on public.restaurant_kitchen_ticket_items;
create policy restaurant_kitchen_ticket_items_select on public.restaurant_kitchen_ticket_items
  for select to authenticated
  using (
    exists (
      select 1 from public.restaurant_kitchen_tickets t
      where t.id = ticket_id
    )
  );

revoke all on table public.restaurant_tables from public, anon, authenticated;
revoke all on table public.restaurant_order_sequences from public, anon, authenticated;
revoke all on table public.restaurant_kitchen_tickets from public, anon, authenticated;
revoke all on table public.restaurant_kitchen_ticket_items from public, anon, authenticated;
grant select on table public.restaurant_tables to authenticated;
grant select on table public.restaurant_kitchen_tickets to authenticated;
grant select on table public.restaurant_kitchen_ticket_items to authenticated;
grant select, insert, update, delete on table public.restaurant_tables to service_role;
grant select, insert, update, delete on table public.restaurant_order_sequences to service_role;
grant select, insert, update, delete on table public.restaurant_kitchen_tickets to service_role;
grant select, insert, update, delete on table public.restaurant_kitchen_ticket_items to service_role;

revoke all on function internal.restaurant_table_sync_occupancy(uuid) from public, anon, authenticated;
revoke all on function internal.restaurant_cart_pos_sync() from public, anon, authenticated;
revoke all on function internal.restaurant_next_display_number(uuid, uuid) from public, anon, authenticated;
revoke all on function internal.restaurant_order_numbering() from public, anon, authenticated;
revoke all on function internal.restaurant_order_pos_guard() from public, anon, authenticated;
revoke all on function internal.restaurant_table_occupancy_trigger() from public, anon, authenticated;
revoke all on function internal.restaurant_order_kitchen_on_cancel() from public, anon, authenticated;
revoke all on function internal.restaurant_kitchen_refresh_order(uuid) from public, anon, authenticated;
revoke all on function internal.restaurant_kitchen_submit(uuid, text) from public, anon, authenticated;
revoke all on function internal.restaurant_order_after_confirm(uuid) from public, anon, authenticated;
revoke all on function internal.restaurant_order_after_paid(uuid) from public, anon, authenticated;
revoke all on function internal.restaurant_pos_cart_assert(uuid) from public, anon, authenticated;

revoke all on function public.restaurant_cart_set_fulfillment(uuid, text, uuid, jsonb, text) from public, anon;
revoke all on function public.restaurant_order_transition_fulfillment(uuid, text) from public, anon;
revoke all on function public.restaurant_pos_settings_save(text, integer) from public, anon;
revoke all on function public.restaurant_table_list(uuid) from public, anon;
revoke all on function public.restaurant_table_save(uuid, uuid, text, integer, boolean) from public, anon;
revoke all on function public.restaurant_pos_cart_create(uuid, text, uuid, text, text) from public, anon;
revoke all on function public.restaurant_pos_confirm(uuid, text, text) from public, anon;
revoke all on function public.restaurant_pos_cart_discard(uuid) from public, anon;
revoke all on function public.restaurant_pos_add_items_to_open_order(uuid, jsonb, text) from public, anon;
revoke all on function public.restaurant_table_close(uuid) from public, anon;
revoke all on function public.restaurant_kitchen_queue(uuid) from public, anon;
revoke all on function public.restaurant_kitchen_transition(uuid, text) from public, anon;
revoke all on function public.restaurant_order_receipt_payload(uuid) from public, anon;

grant execute on function public.restaurant_cart_set_fulfillment(uuid, text, uuid, jsonb, text) to authenticated, service_role;
grant execute on function public.restaurant_order_transition_fulfillment(uuid, text) to authenticated, service_role;
grant execute on function public.restaurant_pos_settings_save(text, integer) to authenticated, service_role;
grant execute on function public.restaurant_table_list(uuid) to authenticated, service_role;
grant execute on function public.restaurant_table_save(uuid, uuid, text, integer, boolean) to authenticated, service_role;
grant execute on function public.restaurant_pos_cart_create(uuid, text, uuid, text, text) to authenticated, service_role;
grant execute on function public.restaurant_pos_confirm(uuid, text, text) to authenticated, service_role;
grant execute on function public.restaurant_pos_cart_discard(uuid) to authenticated, service_role;
grant execute on function public.restaurant_pos_add_items_to_open_order(uuid, jsonb, text) to authenticated, service_role;
grant execute on function public.restaurant_table_close(uuid) to authenticated, service_role;
grant execute on function public.restaurant_kitchen_queue(uuid) to authenticated, service_role;
grant execute on function public.restaurant_kitchen_transition(uuid, text) to authenticated, service_role;
grant execute on function public.restaurant_order_receipt_payload(uuid) to authenticated, service_role;

do $$
begin
  if to_regclass('public.restaurant_tables') is null
     or to_regclass('public.restaurant_order_sequences') is null
     or to_regclass('public.restaurant_kitchen_tickets') is null
     or to_regclass('public.restaurant_kitchen_ticket_items') is null then
    raise exception '540 fail-closed: POS tables missing';
  end if;

  if has_table_privilege('anon', 'public.restaurant_tables', 'select')
     or has_table_privilege('anon', 'public.restaurant_kitchen_tickets', 'select')
     or has_table_privilege('authenticated', 'public.restaurant_tables', 'insert')
     or has_table_privilege('authenticated', 'public.restaurant_kitchen_tickets', 'update')
     or has_table_privilege('authenticated', 'public.restaurant_order_sequences', 'select')
     or has_function_privilege('anon', 'public.restaurant_pos_cart_create(uuid, text, uuid, text, text)', 'execute')
     or has_function_privilege('anon', 'public.restaurant_order_receipt_payload(uuid)', 'execute')
     or has_function_privilege('anon', 'public.restaurant_kitchen_queue(uuid)', 'execute')
     or has_function_privilege('authenticated', 'internal.restaurant_kitchen_submit(uuid, text)', 'execute') then
    raise exception '540 fail-closed: POS grants are too wide';
  end if;

  if not exists (
    select 1 from pg_indexes
    where schemaname = 'public' and indexname = 'idx_restaurant_orders_branch_display'
  ) then
    raise exception '540 fail-closed: display number uniqueness missing';
  end if;

  if (
    select count(*)
    from public.feature_definition_permissions
    where feature_code = 'restaurants'
      and permission_code in (
        'restaurant.pos.manage', 'restaurant.tables.view', 'restaurant.tables.manage',
        'restaurant.kitchen.view', 'restaurant.kitchen.manage', 'restaurant.receipts.print'
      )
  ) <> 6 then
    raise exception '540 fail-closed: restaurant POS permissions not mapped to restaurants';
  end if;

  if (
    select count(*)
    from public.platform_role_template_permissions
    where template_key in ('admin', 'manager')
      and permission_code in (
        'restaurant.pos.manage', 'restaurant.tables.view', 'restaurant.tables.manage',
        'restaurant.kitchen.view', 'restaurant.kitchen.manage', 'restaurant.receipts.print'
      )
  ) <> 12 then
    raise exception '540 fail-closed: admin or manager template missing restaurant POS permissions';
  end if;
end $$;
