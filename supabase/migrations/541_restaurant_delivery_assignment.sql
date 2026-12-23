-- =============================================================================
-- 541 — Restaurant drivers and delivery assignment (Phase 7)
-- =============================================================================
-- Restaurant-owned drivers, their branches and zones, and audited assignment of
-- delivery orders: manual, round robin, or quota rotation as configured on the
-- branch.
--
-- restaurant_orders.delivery_status is separate from status, fulfillment_status,
-- kitchen_status and payment_status. Delivery actions do not change those.
-- =============================================================================

create table if not exists public.restaurant_drivers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 120),
  phone text not null check (char_length(trim(phone)) between 3 and 40),
  is_active boolean not null default true,
  is_available boolean not null default false,
  working_hours jsonb not null default '{}'::jsonb check (jsonb_typeof(working_hours) = 'object'),
  max_active_orders integer not null default 3 check (max_active_orders between 1 and 100),
  quota integer check (quota is null or quota between 1 and 1000),
  quota_used integer not null default 0 check (quota_used >= 0),
  last_assigned_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on column public.restaurant_drivers.working_hours is
  'Weekday hours in the branch timezone, same shape as branch hours. Empty means no restriction.';
comment on column public.restaurant_drivers.quota is
  'Consecutive assignments this driver takes in a quota rotation turn. Null counts as 1. Independent of max_active_orders.';

create index if not exists idx_restaurant_drivers_company
  on public.restaurant_drivers (company_id, is_active, is_available);

create table if not exists public.restaurant_driver_branches (
  driver_id uuid not null references public.restaurant_drivers(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  primary key (driver_id, branch_id)
);

create index if not exists idx_restaurant_driver_branches_branch
  on public.restaurant_driver_branches (branch_id);

create table if not exists public.restaurant_driver_zones (
  driver_id uuid not null references public.restaurant_drivers(id) on delete cascade,
  zone_id uuid not null references public.restaurant_delivery_zones(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  primary key (driver_id, zone_id)
);

create table if not exists public.restaurant_delivery_assignments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  order_id uuid not null references public.restaurant_orders(id) on delete cascade,
  driver_id uuid not null references public.restaurant_drivers(id),
  status text not null default 'assigned'
    check (status in (
      'assigned', 'picked_up', 'out_for_delivery', 'delivered', 'failed', 'returned', 'cancelled'
    )),
  strategy text not null check (strategy in ('manual', 'round_robin', 'quota')),
  previous_assignment_id uuid references public.restaurant_delivery_assignments(id) on delete set null,
  note text,
  assigned_by uuid,
  assigned_at timestamptz not null default clock_timestamp(),
  picked_up_at timestamptz,
  out_for_delivery_at timestamptz,
  delivered_at timestamptz,
  ended_at timestamptz,
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_restaurant_delivery_assignments_active_order
  on public.restaurant_delivery_assignments (order_id)
  where status in ('assigned', 'picked_up', 'out_for_delivery');
create index if not exists idx_restaurant_delivery_assignments_order
  on public.restaurant_delivery_assignments (order_id, assigned_at desc);
create index if not exists idx_restaurant_delivery_assignments_driver
  on public.restaurant_delivery_assignments (driver_id, status, assigned_at desc);

create table if not exists public.restaurant_delivery_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  order_id uuid not null references public.restaurant_orders(id) on delete cascade,
  assignment_id uuid references public.restaurant_delivery_assignments(id) on delete cascade,
  driver_id uuid references public.restaurant_drivers(id) on delete set null,
  event_type text not null,
  from_status text,
  to_status text,
  note text,
  actor_id uuid,
  created_at timestamptz not null default clock_timestamp()
);

create index if not exists idx_restaurant_delivery_events_order
  on public.restaurant_delivery_events (order_id, created_at);

drop trigger if exists restaurant_drivers_updated_at on public.restaurant_drivers;
create trigger restaurant_drivers_updated_at
  before update on public.restaurant_drivers
  for each row execute function public.set_updated_at();

drop trigger if exists restaurant_delivery_assignments_updated_at on public.restaurant_delivery_assignments;
create trigger restaurant_delivery_assignments_updated_at
  before update on public.restaurant_delivery_assignments
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- Order delivery status
-- -----------------------------------------------------------------------------

alter table public.restaurant_orders
  add column if not exists delivery_status text;

alter table public.restaurant_orders
  drop constraint if exists restaurant_orders_delivery_status_check;
alter table public.restaurant_orders
  add constraint restaurant_orders_delivery_status_check
  check (delivery_status is null or delivery_status in (
    'unassigned', 'assigned', 'picked_up', 'out_for_delivery',
    'delivered', 'failed', 'returned', 'cancelled'
  ));

alter table public.restaurant_orders disable trigger user;
update public.restaurant_orders
set delivery_status = case
  when status = 'cancelled' then 'cancelled'
  when fulfillment_status = 'delivered' or status = 'completed' then 'delivered'
  when fulfillment_status = 'out_for_delivery' then 'out_for_delivery'
  else 'unassigned'
end
where fulfillment_method = 'delivery'
  and delivery_status is null;
alter table public.restaurant_orders enable trigger user;

comment on column public.restaurant_orders.delivery_status is
  'Driver delivery progress for delivery orders. Null for takeaway and dine-in.';

create or replace function internal.restaurant_order_delivery_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    new.delivery_status := case when new.fulfillment_method = 'delivery' then 'unassigned' end;
    return new;
  end if;

  if new.status = 'cancelled' and old.status is distinct from 'cancelled' then
    insert into public.restaurant_delivery_events (
      company_id, order_id, assignment_id, driver_id, event_type, from_status, to_status, actor_id
    )
    select a.company_id, a.order_id, a.id, a.driver_id, 'order_cancelled', a.status, 'cancelled', auth.uid()
    from public.restaurant_delivery_assignments a
    where a.order_id = new.id
      and a.status in ('assigned', 'picked_up', 'out_for_delivery');
    update public.restaurant_delivery_assignments
    set status = 'cancelled', ended_at = now()
    where order_id = new.id
      and status in ('assigned', 'picked_up', 'out_for_delivery');
    if new.fulfillment_method = 'delivery' and new.delivery_status is distinct from 'delivered' then
      new.delivery_status := 'cancelled';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists restaurant_order_delivery_status on public.restaurant_orders;
create trigger restaurant_order_delivery_status
  before insert or update on public.restaurant_orders
  for each row execute function internal.restaurant_order_delivery_status();

-- -----------------------------------------------------------------------------
-- Permissions
-- -----------------------------------------------------------------------------

insert into public.permissions (code, category, module, action, description)
values
  ('restaurant.drivers.view', 'Restaurants', 'Restaurants', 'View', 'View restaurant drivers and delivery assignments'),
  ('restaurant.drivers.manage', 'Restaurants', 'Restaurants', 'Manage', 'Create and edit restaurant drivers'),
  ('restaurant.delivery.assign', 'Restaurants', 'Restaurants', 'Assign', 'Assign, reassign and advance restaurant deliveries')
on conflict (code) do update
set category = excluded.category,
    module = excluded.module,
    action = excluded.action,
    description = excluded.description,
    updated_at = now();

insert into public.feature_definition_permissions (feature_code, permission_code)
values
  ('restaurants', 'restaurant.drivers.view'),
  ('restaurants', 'restaurant.drivers.manage'),
  ('restaurants', 'restaurant.delivery.assign')
on conflict (feature_code, permission_code) do nothing;

insert into public.platform_role_template_permissions (template_key, permission_code)
select t.template_key, p.code
from (values ('admin'), ('manager')) as t(template_key)
cross join public.permissions p
where p.code in ('restaurant.drivers.view', 'restaurant.drivers.manage', 'restaurant.delivery.assign')
on conflict (template_key, permission_code) do nothing;

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
cross join public.permissions p
where r.company_id is not null
  and r.role_type = 'DEFAULT'
  and r.template_key in ('admin', 'manager')
  and p.code in ('restaurant.drivers.view', 'restaurant.drivers.manage', 'restaurant.delivery.assign')
on conflict do nothing;

-- -----------------------------------------------------------------------------
-- Eligibility
-- -----------------------------------------------------------------------------

create or replace function internal.restaurant_driver_on_shift(
  p_hours jsonb,
  p_timezone text
)
returns boolean
language plpgsql
stable
set search_path = public
as $$
declare
  v_timezone text;
  v_local timestamp;
  v_time text;
  v_today jsonb;
  v_previous jsonb;
begin
  if p_hours is null or p_hours = '{}'::jsonb then
    return true;
  end if;
  select tz.name into v_timezone from pg_catalog.pg_timezone_names tz where tz.name = p_timezone;
  v_local := now() at time zone coalesce(v_timezone, 'UTC');
  v_time := to_char(v_local, 'HH24:MI');
  v_today := p_hours -> lower(to_char(v_local, 'FMDay'));
  v_previous := p_hours -> lower(to_char(v_local - interval '1 day', 'FMDay'));

  if v_today is not null and not coalesce((v_today->>'closed')::boolean, false) then
    if v_today->>'open' = v_today->>'close' then
      return true;
    elsif v_today->>'open' < v_today->>'close' then
      if v_time >= v_today->>'open' and v_time < v_today->>'close' then
        return true;
      end if;
    elsif v_time >= v_today->>'open' then
      return true;
    end if;
  end if;

  -- Overnight shift that started yesterday.
  return v_previous is not null
    and not coalesce((v_previous->>'closed')::boolean, false)
    and v_previous->>'open' > v_previous->>'close'
    and v_time < v_previous->>'close';
end;
$$;

-- Null means eligible. Working hours apply to automatic strategies only, so a
-- dispatcher can still pick an available driver by hand.
create or replace function internal.restaurant_driver_ineligibility(
  p_driver public.restaurant_drivers,
  p_order public.restaurant_orders,
  p_check_hours boolean
)
returns text
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_timezone text;
begin
  if p_driver.id is null or p_driver.company_id <> p_order.company_id then
    return 'driver_forbidden';
  end if;
  if not p_driver.is_active then
    return 'driver_inactive';
  end if;
  if not p_driver.is_available then
    return 'driver_unavailable';
  end if;
  if not exists (
    select 1 from public.restaurant_driver_branches b
    where b.driver_id = p_driver.id and b.branch_id = p_order.branch_id
  ) then
    return 'driver_branch_mismatch';
  end if;
  -- A driver with no zones for this branch serves every zone of the branch.
  if p_order.delivery_zone_id is not null
     and exists (
       select 1
       from public.restaurant_driver_zones z
       join public.restaurant_delivery_zones dz on dz.id = z.zone_id
       where z.driver_id = p_driver.id and dz.branch_id = p_order.branch_id
     )
     and not exists (
       select 1 from public.restaurant_driver_zones z
       where z.driver_id = p_driver.id and z.zone_id = p_order.delivery_zone_id
     ) then
    return 'driver_zone_mismatch';
  end if;
  if (
    select count(*) from public.restaurant_delivery_assignments a
    where a.driver_id = p_driver.id
      and a.status in ('assigned', 'picked_up', 'out_for_delivery')
  ) >= p_driver.max_active_orders then
    return 'driver_at_capacity';
  end if;
  if p_check_hours then
    select b.timezone into v_timezone from public.branches b where b.id = p_order.branch_id;
    if not internal.restaurant_driver_on_shift(p_driver.working_hours, v_timezone) then
      return 'driver_off_shift';
    end if;
  end if;
  return null;
end;
$$;

-- Caller holds the company assignment lock. Returns null when no driver fits.
create or replace function internal.restaurant_delivery_pick_driver(
  p_order public.restaurant_orders,
  p_strategy text,
  p_exclude_driver_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_eligible uuid[];
  v_driver_id uuid;
begin
  select coalesce(array_agg(d.id), '{}'::uuid[]) into v_eligible
  from public.restaurant_drivers d
  where d.company_id = p_order.company_id
    and d.id is distinct from p_exclude_driver_id
    and internal.restaurant_driver_ineligibility(d, p_order, true) is null;
  if cardinality(v_eligible) = 0 then
    return null;
  end if;

  if p_strategy = 'quota' then
    select d.id into v_driver_id
    from public.restaurant_drivers d
    where d.id = any (v_eligible)
      and d.quota_used < coalesce(d.quota, 1)
    order by (d.quota_used > 0) desc, d.created_at, d.id
    limit 1;
    if v_driver_id is null then
      update public.restaurant_drivers set quota_used = 0 where id = any (v_eligible);
      select d.id into v_driver_id
      from public.restaurant_drivers d
      where d.id = any (v_eligible)
      order by d.created_at, d.id
      limit 1;
    end if;
    update public.restaurant_drivers set quota_used = quota_used + 1 where id = v_driver_id;
  else
    select d.id into v_driver_id
    from public.restaurant_drivers d
    where d.id = any (v_eligible)
    order by d.last_assigned_at nulls first, d.created_at, d.id
    limit 1;
  end if;
  return v_driver_id;
end;
$$;

create or replace function internal.restaurant_delivery_create_assignment(
  p_order public.restaurant_orders,
  p_driver_id uuid,
  p_strategy text,
  p_previous_id uuid,
  p_note text
)
returns public.restaurant_delivery_assignments
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_row public.restaurant_delivery_assignments;
begin
  insert into public.restaurant_delivery_assignments (
    company_id, branch_id, order_id, driver_id, strategy, previous_assignment_id, note, assigned_by
  ) values (
    p_order.company_id, p_order.branch_id, p_order.id, p_driver_id, p_strategy,
    p_previous_id, p_note, auth.uid()
  )
  returning * into v_row;

  update public.restaurant_drivers
  set last_assigned_at = clock_timestamp()
  where id = p_driver_id;

  update public.restaurant_orders
  set delivery_status = 'assigned'
  where id = p_order.id;

  insert into public.restaurant_delivery_events (
    company_id, order_id, assignment_id, driver_id, event_type, from_status, to_status, note, actor_id
  ) values (
    p_order.company_id, p_order.id, v_row.id, p_driver_id,
    case when p_previous_id is null then 'assigned' else 'reassigned' end,
    p_order.delivery_status, 'assigned', p_note, auth.uid()
  );
  perform internal.restaurant_audit(
    p_order.company_id, 'CREATE', 'restaurant_delivery_assignments', v_row.id::text,
    jsonb_build_object('order_id', p_order.id, 'driver_id', p_driver_id, 'strategy', p_strategy)
  );
  return v_row;
end;
$$;

create or replace function internal.restaurant_delivery_order_for_update(p_order_id uuid)
returns public.restaurant_orders
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_company_id uuid;
begin
  select o.company_id into v_company_id
  from public.restaurant_orders o
  where o.id = p_order_id
    and (auth.role() = 'service_role'
         or internal.super_admin_cross_company()
         or o.company_id = internal.current_company_id());
  if v_company_id is null then
    raise exception 'order_not_found';
  end if;
  -- One assignment decision per company at a time: drivers span branches.
  perform pg_advisory_xact_lock(hashtextextended('restaurant_delivery_assign:' || v_company_id::text, 0));
  select * into v_order from public.restaurant_orders where id = p_order_id for update;
  perform internal.restaurant_assert_branch_permission(
    v_order.branch_id, array['restaurant.delivery.assign'], 'restaurant_delivery_forbidden'
  );
  if v_order.order_type <> 'delivery' then
    raise exception 'not_delivery_order';
  end if;
  return v_order;
end;
$$;

-- -----------------------------------------------------------------------------
-- Driver RPCs
-- -----------------------------------------------------------------------------

create or replace function public.restaurant_delivery_strategy_save(
  p_branch_id uuid,
  p_strategy text
)
returns public.restaurant_branch_settings
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_row public.restaurant_branch_settings;
begin
  v_company_id := internal.restaurant_assert_branch_permission(
    p_branch_id, array['restaurant.settings.manage'], 'restaurant_settings_forbidden'
  );
  if p_strategy is null or p_strategy not in ('manual', 'round_robin', 'quota') then
    raise exception 'invalid_assignment_strategy';
  end if;
  update public.restaurant_branch_settings
  set assignment_strategy = p_strategy
  where branch_id = p_branch_id
    and company_id = v_company_id
  returning * into v_row;
  if v_row.branch_id is null then
    raise exception 'branch_settings_required';
  end if;
  return v_row;
end;
$$;

create or replace function public.restaurant_driver_list(p_branch_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_manage boolean;
begin
  if p_branch_id is not null then
    v_company_id := internal.restaurant_assert_branch_permission(
      p_branch_id,
      array['restaurant.drivers.view', 'restaurant.drivers.manage', 'restaurant.delivery.assign'],
      'restaurant_drivers_forbidden'
    );
  elsif v_company_id is null then
    raise exception 'company_required';
  elsif not internal.company_has_permission(v_company_id, 'restaurant.drivers.view')
        and not internal.company_has_permission(v_company_id, 'restaurant.drivers.manage')
        and not internal.super_admin_cross_company() then
    raise exception 'restaurant_drivers_forbidden';
  end if;
  v_manage := internal.company_has_permission(v_company_id, 'restaurant.drivers.manage')
    or internal.super_admin_cross_company();

  return coalesce((
    select jsonb_agg(
      to_jsonb(d) || jsonb_build_object(
        'branch_ids', coalesce((
          select jsonb_agg(b.branch_id) from public.restaurant_driver_branches b where b.driver_id = d.id
        ), '[]'::jsonb),
        'zone_ids', coalesce((
          select jsonb_agg(z.zone_id) from public.restaurant_driver_zones z where z.driver_id = d.id
        ), '[]'::jsonb),
        'active_orders', (
          select count(*) from public.restaurant_delivery_assignments a
          where a.driver_id = d.id and a.status in ('assigned', 'picked_up', 'out_for_delivery')
        )
      )
      order by d.name, d.id
    )
    from public.restaurant_drivers d
    where d.company_id = v_company_id
      and (
        (p_branch_id is null and v_manage)
        or exists (
          select 1 from public.restaurant_driver_branches b
          where b.driver_id = d.id
            and (
              (p_branch_id is not null and b.branch_id = p_branch_id)
              or (p_branch_id is null and internal.restaurant_branch_in_scope(b.branch_id))
            )
        )
      )
  ), '[]'::jsonb);
end;
$$;

-- On update, null arrays and null fields keep the stored values.
create or replace function public.restaurant_driver_save(
  p_id uuid,
  p_name text,
  p_phone text,
  p_branch_ids uuid[] default null,
  p_zone_ids uuid[] default null,
  p_is_active boolean default null,
  p_is_available boolean default null,
  p_working_hours jsonb default null,
  p_max_active_orders integer default null,
  p_quota integer default null
)
returns public.restaurant_drivers
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_phone text := nullif(btrim(coalesce(p_phone, '')), '');
  v_row public.restaurant_drivers;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.drivers.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_drivers_forbidden';
  end if;
  if not internal.restaurant_module_enabled(v_company_id) then
    raise exception 'module_disabled';
  end if;
  if v_name is null or char_length(v_name) > 120 then
    raise exception 'invalid_name';
  end if;
  if v_phone is null or char_length(v_phone) not between 3 and 40 then
    raise exception 'invalid_phone';
  end if;
  if p_working_hours is not null and not internal.restaurant_hours_are_valid(p_working_hours) then
    raise exception 'invalid_hours';
  end if;
  if p_max_active_orders is not null and p_max_active_orders not between 1 and 100 then
    raise exception 'invalid_max_active_orders';
  end if;
  if p_quota is not null and p_quota not between 1 and 1000 then
    raise exception 'invalid_quota';
  end if;
  if p_branch_ids is not null and exists (
    select 1 from unnest(p_branch_ids) as input(branch_id)
    where not exists (
      select 1 from public.branches b
      where b.id = input.branch_id and b.company_id = v_company_id and b.deleted_at is null
    )
  ) then
    raise exception 'branch_forbidden';
  end if;

  if p_id is null then
    insert into public.restaurant_drivers (
      company_id, name, phone, is_active, is_available, working_hours, max_active_orders, quota
    ) values (
      v_company_id, v_name, v_phone, coalesce(p_is_active, true), coalesce(p_is_available, false),
      coalesce(p_working_hours, '{}'::jsonb), coalesce(p_max_active_orders, 3), p_quota
    )
    returning * into v_row;
  else
    update public.restaurant_drivers
    set name = v_name,
        phone = v_phone,
        is_active = coalesce(p_is_active, is_active),
        is_available = coalesce(p_is_available, is_available),
        working_hours = coalesce(p_working_hours, working_hours),
        max_active_orders = coalesce(p_max_active_orders, max_active_orders),
        quota = coalesce(p_quota, quota)
    where id = p_id
      and company_id = v_company_id
    returning * into v_row;
    if v_row.id is null then
      raise exception 'driver_forbidden';
    end if;
  end if;

  if p_branch_ids is not null then
    delete from public.restaurant_driver_branches where driver_id = v_row.id;
    insert into public.restaurant_driver_branches (driver_id, branch_id, company_id)
    select distinct v_row.id, input.branch_id, v_company_id
    from unnest(p_branch_ids) as input(branch_id);
    delete from public.restaurant_driver_zones z
    using public.restaurant_delivery_zones dz
    where z.driver_id = v_row.id
      and dz.id = z.zone_id
      and not (dz.branch_id = any (p_branch_ids));
  end if;

  if p_zone_ids is not null then
    if exists (
      select 1 from unnest(p_zone_ids) as input(zone_id)
      where not exists (
        select 1
        from public.restaurant_delivery_zones dz
        join public.restaurant_driver_branches b
          on b.branch_id = dz.branch_id and b.driver_id = v_row.id
        where dz.id = input.zone_id and dz.company_id = v_company_id
      )
    ) then
      raise exception 'zone_forbidden';
    end if;
    delete from public.restaurant_driver_zones where driver_id = v_row.id;
    insert into public.restaurant_driver_zones (driver_id, zone_id, company_id)
    select distinct v_row.id, input.zone_id, v_company_id
    from unnest(p_zone_ids) as input(zone_id);
  end if;

  perform internal.restaurant_audit(
    v_company_id, case when p_id is null then 'CREATE' else 'UPDATE' end,
    'restaurant_drivers', v_row.id::text,
    jsonb_build_object('is_active', v_row.is_active, 'is_available', v_row.is_available)
  );
  return v_row;
end;
$$;

-- -----------------------------------------------------------------------------
-- Assignment RPCs
-- -----------------------------------------------------------------------------

-- Returns {assigned, reason, assignment}. With no driver given, a branch on an
-- automatic strategy with no eligible driver returns assigned = false and leaves
-- the order unassigned so the caller can alert staff.
create or replace function public.restaurant_delivery_assign(
  p_order_id uuid,
  p_driver_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_driver public.restaurant_drivers;
  v_driver_id uuid := p_driver_id;
  v_strategy text := 'manual';
  v_reason text;
  v_row public.restaurant_delivery_assignments;
begin
  v_order := internal.restaurant_delivery_order_for_update(p_order_id);
  if not internal.restaurant_module_enabled(v_order.company_id) then
    raise exception 'module_disabled';
  end if;
  if v_order.status in ('completed', 'cancelled') then
    raise exception 'order_closed';
  end if;
  if not (v_order.status = 'ready' or v_order.fulfillment_status = 'ready_for_pickup') then
    raise exception 'order_not_ready';
  end if;
  if v_order.payment_method = 'online' and v_order.total > 0
     and v_order.payment_status not in ('paid', 'partially_refunded') then
    raise exception 'payment_required';
  end if;

  select * into v_row
  from public.restaurant_delivery_assignments
  where order_id = v_order.id
    and status in ('assigned', 'picked_up', 'out_for_delivery');
  if v_row.id is not null then
    if p_driver_id is null or p_driver_id = v_row.driver_id then
      return jsonb_build_object('assigned', true, 'reason', 'already_assigned', 'assignment', to_jsonb(v_row));
    end if;
    raise exception 'delivery_already_assigned';
  end if;
  if v_order.delivery_status = 'delivered' then
    raise exception 'order_already_delivered';
  end if;

  if v_driver_id is null then
    select bs.assignment_strategy into v_strategy
    from public.restaurant_branch_settings bs
    where bs.branch_id = v_order.branch_id;
    if coalesce(v_strategy, 'manual') = 'manual' then
      raise exception 'driver_required';
    end if;
    v_driver_id := internal.restaurant_delivery_pick_driver(v_order, v_strategy);
    if v_driver_id is null then
      insert into public.restaurant_delivery_events (
        company_id, order_id, event_type, from_status, to_status, actor_id
      ) values (
        v_order.company_id, v_order.id, 'assignment_failed',
        v_order.delivery_status, v_order.delivery_status, auth.uid()
      );
      return jsonb_build_object('assigned', false, 'reason', 'no_eligible_driver', 'assignment', null);
    end if;
  else
    select * into v_driver from public.restaurant_drivers where id = v_driver_id for update;
    v_reason := internal.restaurant_driver_ineligibility(v_driver, v_order, false);
    if v_reason is not null then
      raise exception '%', v_reason;
    end if;
  end if;

  v_row := internal.restaurant_delivery_create_assignment(v_order, v_driver_id, v_strategy, null, null);
  return jsonb_build_object('assigned', true, 'reason', null, 'assignment', to_jsonb(v_row));
end;
$$;

create or replace function public.restaurant_delivery_reassign(
  p_order_id uuid,
  p_driver_id uuid default null,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_current public.restaurant_delivery_assignments;
  v_driver public.restaurant_drivers;
  v_driver_id uuid := p_driver_id;
  v_strategy text := 'manual';
  v_ineligible text;
  v_note text := nullif(btrim(coalesce(p_reason, '')), '');
  v_row public.restaurant_delivery_assignments;
begin
  v_order := internal.restaurant_delivery_order_for_update(p_order_id);
  if v_note is null or char_length(v_note) > 500 then
    raise exception 'reassign_reason_required';
  end if;
  select * into v_current
  from public.restaurant_delivery_assignments
  where order_id = v_order.id
    and status in ('assigned', 'picked_up', 'out_for_delivery')
  for update;
  if v_current.id is null then
    raise exception 'no_active_assignment';
  end if;

  if v_driver_id is null then
    select bs.assignment_strategy into v_strategy
    from public.restaurant_branch_settings bs
    where bs.branch_id = v_order.branch_id;
    if coalesce(v_strategy, 'manual') = 'manual' then
      raise exception 'driver_required';
    end if;
    v_driver_id := internal.restaurant_delivery_pick_driver(v_order, v_strategy, v_current.driver_id);
    if v_driver_id is null then
      return jsonb_build_object('assigned', false, 'reason', 'no_eligible_driver', 'assignment', to_jsonb(v_current));
    end if;
  else
    if v_driver_id = v_current.driver_id then
      raise exception 'driver_unchanged';
    end if;
    select * into v_driver from public.restaurant_drivers where id = v_driver_id for update;
    v_ineligible := internal.restaurant_driver_ineligibility(v_driver, v_order, false);
    if v_ineligible is not null then
      raise exception '%', v_ineligible;
    end if;
  end if;

  update public.restaurant_delivery_assignments
  set status = 'cancelled', ended_at = now(), note = v_note
  where id = v_current.id;
  insert into public.restaurant_delivery_events (
    company_id, order_id, assignment_id, driver_id, event_type, from_status, to_status, note, actor_id
  ) values (
    v_order.company_id, v_order.id, v_current.id, v_current.driver_id, 'unassigned',
    v_current.status, 'cancelled', v_note, auth.uid()
  );

  v_row := internal.restaurant_delivery_create_assignment(v_order, v_driver_id, v_strategy, v_current.id, v_note);
  return jsonb_build_object('assigned', true, 'reason', null, 'assignment', to_jsonb(v_row));
end;
$$;

-- assigned -> picked_up | failed | cancelled
-- picked_up -> out_for_delivery | failed | returned
-- out_for_delivery -> delivered | failed | returned
-- failed -> returned
create or replace function public.restaurant_delivery_transition(
  p_order_id uuid,
  p_status text,
  p_note text default null
)
returns public.restaurant_delivery_assignments
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_row public.restaurant_delivery_assignments;
  v_next text := nullif(btrim(coalesce(p_status, '')), '');
  v_from text;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  v_order := internal.restaurant_delivery_order_for_update(p_order_id);
  select * into v_row
  from public.restaurant_delivery_assignments
  where order_id = v_order.id
  order by assigned_at desc, id
  limit 1
  for update;
  if v_row.id is null then
    raise exception 'no_active_assignment';
  end if;
  v_from := v_row.status;
  if v_next is null or not (
    (v_from = 'assigned' and v_next in ('picked_up', 'failed', 'cancelled'))
    or (v_from = 'picked_up' and v_next in ('out_for_delivery', 'failed', 'returned'))
    or (v_from = 'out_for_delivery' and v_next in ('delivered', 'failed', 'returned'))
    or (v_from = 'failed' and v_next = 'returned')
  ) then
    raise exception 'invalid_delivery_transition';
  end if;

  update public.restaurant_delivery_assignments
  set status = v_next,
      note = coalesce(v_note, note),
      picked_up_at = case when v_next = 'picked_up' then now() else picked_up_at end,
      out_for_delivery_at = case when v_next = 'out_for_delivery' then now() else out_for_delivery_at end,
      delivered_at = case when v_next = 'delivered' then now() else delivered_at end,
      ended_at = case when v_next in ('delivered', 'failed', 'returned', 'cancelled') then now() else ended_at end
  where id = v_row.id
  returning * into v_row;

  update public.restaurant_orders
  set delivery_status = case when v_next = 'cancelled' then 'unassigned' else v_next end
  where id = v_order.id;

  insert into public.restaurant_delivery_events (
    company_id, order_id, assignment_id, driver_id, event_type, from_status, to_status, note, actor_id
  ) values (
    v_order.company_id, v_order.id, v_row.id, v_row.driver_id, 'status_changed', v_from, v_next, v_note, auth.uid()
  );
  perform internal.restaurant_audit(
    v_order.company_id, 'UPDATE', 'restaurant_delivery_assignments', v_row.id::text,
    jsonb_build_object('status', v_next)
  );
  return v_row;
end;
$$;

-- -----------------------------------------------------------------------------
-- RLS and grants
-- -----------------------------------------------------------------------------

alter table public.restaurant_drivers enable row level security;
alter table public.restaurant_driver_branches enable row level security;
alter table public.restaurant_driver_zones enable row level security;
alter table public.restaurant_delivery_assignments enable row level security;
alter table public.restaurant_delivery_events enable row level security;

do $$
declare
  t text;
begin
  foreach t in array array[
    'restaurant_drivers',
    'restaurant_driver_branches',
    'restaurant_driver_zones',
    'restaurant_delivery_assignments',
    'restaurant_delivery_events'
  ]
  loop
    execute format('drop policy if exists %I_select on public.%I', t, t);
    execute format(
      'create policy %I_select on public.%I for select to authenticated using (
         internal.super_admin_cross_company()
         or (
           company_id = internal.current_company_id()
           and (
             internal.company_has_permission(company_id, ''restaurant.drivers.view'')
             or internal.company_has_permission(company_id, ''restaurant.drivers.manage'')
             or internal.company_has_permission(company_id, ''restaurant.delivery.assign'')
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

revoke all on function internal.restaurant_order_delivery_status() from public, anon, authenticated;
revoke all on function internal.restaurant_driver_on_shift(jsonb, text) from public, anon, authenticated;
revoke all on function internal.restaurant_driver_ineligibility(public.restaurant_drivers, public.restaurant_orders, boolean) from public, anon, authenticated;
revoke all on function internal.restaurant_delivery_pick_driver(public.restaurant_orders, text, uuid) from public, anon, authenticated;
revoke all on function internal.restaurant_delivery_create_assignment(public.restaurant_orders, uuid, text, uuid, text) from public, anon, authenticated;
revoke all on function internal.restaurant_delivery_order_for_update(uuid) from public, anon, authenticated;

revoke all on function public.restaurant_delivery_strategy_save(uuid, text) from public, anon;
revoke all on function public.restaurant_driver_list(uuid) from public, anon;
revoke all on function public.restaurant_driver_save(uuid, text, text, uuid[], uuid[], boolean, boolean, jsonb, integer, integer) from public, anon;
revoke all on function public.restaurant_delivery_assign(uuid, uuid) from public, anon;
revoke all on function public.restaurant_delivery_reassign(uuid, uuid, text) from public, anon;
revoke all on function public.restaurant_delivery_transition(uuid, text, text) from public, anon;

grant execute on function public.restaurant_delivery_strategy_save(uuid, text) to authenticated, service_role;
grant execute on function public.restaurant_driver_list(uuid) to authenticated, service_role;
grant execute on function public.restaurant_driver_save(uuid, text, text, uuid[], uuid[], boolean, boolean, jsonb, integer, integer) to authenticated, service_role;
grant execute on function public.restaurant_delivery_assign(uuid, uuid) to authenticated, service_role;
grant execute on function public.restaurant_delivery_reassign(uuid, uuid, text) to authenticated, service_role;
grant execute on function public.restaurant_delivery_transition(uuid, text, text) to authenticated, service_role;

do $$
begin
  if to_regclass('public.restaurant_drivers') is null
     or to_regclass('public.restaurant_driver_branches') is null
     or to_regclass('public.restaurant_driver_zones') is null
     or to_regclass('public.restaurant_delivery_assignments') is null
     or to_regclass('public.restaurant_delivery_events') is null then
    raise exception '541 fail-closed: delivery tables missing';
  end if;

  if has_table_privilege('anon', 'public.restaurant_drivers', 'select')
     or has_table_privilege('authenticated', 'public.restaurant_drivers', 'update')
     or has_table_privilege('authenticated', 'public.restaurant_delivery_assignments', 'insert')
     or has_table_privilege('authenticated', 'public.restaurant_delivery_assignments', 'update')
     or has_function_privilege('anon', 'public.restaurant_delivery_assign(uuid, uuid)', 'execute')
     or has_function_privilege('anon', 'public.restaurant_driver_list(uuid)', 'execute')
     or has_function_privilege('authenticated', 'internal.restaurant_delivery_create_assignment(public.restaurant_orders, uuid, text, uuid, text)', 'execute') then
    raise exception '541 fail-closed: delivery grants are too wide';
  end if;

  if not exists (
    select 1 from pg_indexes
    where schemaname = 'public' and indexname = 'idx_restaurant_delivery_assignments_active_order'
  ) then
    raise exception '541 fail-closed: active assignment uniqueness missing';
  end if;

  if (
    select count(*)
    from public.feature_definition_permissions
    where feature_code = 'restaurants'
      and permission_code in ('restaurant.drivers.view', 'restaurant.drivers.manage', 'restaurant.delivery.assign')
  ) <> 3 then
    raise exception '541 fail-closed: restaurant delivery permissions not mapped to restaurants';
  end if;

  if (
    select count(*)
    from public.platform_role_template_permissions
    where template_key in ('admin', 'manager')
      and permission_code in ('restaurant.drivers.view', 'restaurant.drivers.manage', 'restaurant.delivery.assign')
  ) <> 6 then
    raise exception '541 fail-closed: admin or manager template missing restaurant delivery permissions';
  end if;
end $$;
