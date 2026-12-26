-- =============================================================================
-- 560 — Restaurant delivery trip batching
-- =============================================================================
-- Inspection found driver assignment, max active orders, zones, and the branch
-- assignment strategy. It found no trip, target count, waiting time, or automatic
-- dispatch setting. Those cannot be stored on the existing columns without
-- overloading max_active_orders or assignment_strategy, so this migration adds
-- branch dispatch settings and trip rows. Order status, payment, and permissions
-- stay on the existing assignment rules. A delivery order joins a trip only when
-- restaurant_delivery_assign would accept it: status ready.
-- =============================================================================

alter table public.restaurant_branch_settings
  add column if not exists automatic_dispatch boolean not null default false,
  add column if not exists target_orders_per_trip integer not null default 3,
  add column if not exists max_orders_per_trip integer not null default 5,
  add column if not exists max_waiting_minutes integer not null default 15,
  add column if not exists zone_matching boolean not null default true;

alter table public.restaurant_branch_settings
  drop constraint if exists restaurant_branch_settings_trip_counts_check;
alter table public.restaurant_branch_settings
  add constraint restaurant_branch_settings_trip_counts_check
  check (
    target_orders_per_trip between 1 and 100
    and max_orders_per_trip between 1 and 100
    and target_orders_per_trip <= max_orders_per_trip
    and max_waiting_minutes between 1 and 240
  );

comment on column public.restaurant_branch_settings.automatic_dispatch is
  'When true, ready delivery orders are collected into trips and assigned together.';
comment on column public.restaurant_branch_settings.target_orders_per_trip is
  'Trip size that releases a collecting trip immediately.';
comment on column public.restaurant_branch_settings.max_orders_per_trip is
  'Hard cap on orders added to one trip.';
comment on column public.restaurant_branch_settings.max_waiting_minutes is
  'Minutes a collecting trip may wait before it is released with the orders already collected.';
comment on column public.restaurant_branch_settings.zone_matching is
  'When true, a trip collects only orders from the same delivery zone.';

create table if not exists public.restaurant_delivery_trips (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  zone_id uuid references public.restaurant_delivery_zones(id) on delete set null,
  driver_id uuid references public.restaurant_drivers(id) on delete set null,
  status text not null default 'collecting'
    check (status in ('collecting', 'blocked', 'dispatched', 'cancelled')),
  opened_at timestamptz not null default clock_timestamp(),
  dispatched_at timestamptz,
  blocked_since timestamptz,
  alerted_at timestamptz,
  last_attempt_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_restaurant_delivery_trips_open_group
  on public.restaurant_delivery_trips (
    branch_id,
    coalesce(zone_id, '00000000-0000-0000-0000-000000000000'::uuid)
  )
  where status in ('collecting', 'blocked');

create index if not exists idx_restaurant_delivery_trips_branch
  on public.restaurant_delivery_trips (branch_id, status, opened_at desc);

create table if not exists public.restaurant_delivery_trip_orders (
  trip_id uuid not null references public.restaurant_delivery_trips(id) on delete cascade,
  order_id uuid not null references public.restaurant_orders(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  added_at timestamptz not null default clock_timestamp(),
  primary key (trip_id, order_id),
  unique (order_id)
);

create index if not exists idx_restaurant_delivery_trip_orders_trip
  on public.restaurant_delivery_trip_orders (trip_id, added_at);

drop trigger if exists restaurant_delivery_trips_updated_at on public.restaurant_delivery_trips;
create trigger restaurant_delivery_trips_updated_at
  before update on public.restaurant_delivery_trips
  for each row execute function public.set_updated_at();

create or replace function internal.restaurant_delivery_order_batch_ready(p_order public.restaurant_orders)
returns boolean
language sql
stable
as $$
  select
    p_order.order_type = 'delivery'
    and p_order.status = 'ready'
    and p_order.status not in ('completed', 'cancelled')
    and coalesce(p_order.delivery_status, 'unassigned') = 'unassigned'
    and not (
      p_order.payment_method = 'online'
      and p_order.total > 0
      and p_order.payment_status not in ('paid', 'partially_refunded')
    )
    and not exists (
      select 1
      from public.restaurant_delivery_assignments a
      where a.order_id = p_order.id
        and a.status in ('assigned', 'picked_up', 'out_for_delivery')
    );
$$;

create or replace function internal.restaurant_delivery_trip_detach_order(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_trip_id uuid;
begin
  select t.id into v_trip_id
  from public.restaurant_delivery_trip_orders o
  join public.restaurant_delivery_trips t on t.id = o.trip_id
  where o.order_id = p_order_id
    and t.status in ('collecting', 'blocked');

  if v_trip_id is null then
    return;
  end if;

  delete from public.restaurant_delivery_trip_orders
  where trip_id = v_trip_id
    and order_id = p_order_id;

  if not exists (
    select 1 from public.restaurant_delivery_trip_orders where trip_id = v_trip_id
  ) then
    update public.restaurant_delivery_trips
    set status = 'cancelled'
    where id = v_trip_id
      and status in ('collecting', 'blocked');
  end if;
end;
$$;

create or replace function internal.restaurant_delivery_pick_trip_driver(
  p_orders public.restaurant_orders[],
  p_strategy text
)
returns uuid
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_driver public.restaurant_drivers;
  v_driver_id uuid;
  v_needed integer := coalesce(cardinality(p_orders), 0);
  v_strategy text := case when p_strategy in ('round_robin', 'quota') then p_strategy else 'round_robin' end;
begin
  if v_needed = 0 then
    return null;
  end if;

  for v_driver in
    select d.*
    from public.restaurant_drivers d
    where d.company_id = p_orders[1].company_id
      and d.max_active_orders >= (
        select count(*)
        from public.restaurant_delivery_assignments a
        where a.driver_id = d.id
          and a.status in ('assigned', 'picked_up', 'out_for_delivery')
      ) + v_needed
    order by
      case when v_strategy = 'quota' and d.quota_used < coalesce(d.quota, 1) then 0 else 1 end,
      d.last_assigned_at nulls first,
      d.created_at,
      d.id
  loop
    v_driver_id := v_driver.id;
    foreach v_order in array p_orders loop
      if internal.restaurant_driver_ineligibility(v_driver, v_order, true) is not null then
        v_driver_id := null;
        exit;
      end if;
    end loop;
    if v_driver_id is not null then
      if v_strategy = 'quota' then
        update public.restaurant_drivers
        set quota_used = quota_used + 1
        where id = v_driver_id;
      end if;
      return v_driver_id;
    end if;
  end loop;

  return null;
end;
$$;

create or replace function internal.restaurant_delivery_dispatch_alert(
  p_trip public.restaurant_delivery_trips,
  p_wait_minutes integer
)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_branch text;
  v_count integer;
begin
  if p_trip.alerted_at is not null or p_trip.blocked_since is null then
    return;
  end if;
  if p_trip.blocked_since > clock_timestamp() - make_interval(mins => greatest(p_wait_minutes, 1)) then
    return;
  end if;

  select b.name into v_branch from public.branches b where b.id = p_trip.branch_id;
  select count(*) into v_count
  from public.restaurant_delivery_trip_orders
  where trip_id = p_trip.id;

  insert into public.notifications (company_id, user_id, title, message, type, category)
  values (
    p_trip.company_id,
    null,
    'Delivery dispatch is waiting for a driver',
    format(
      'Branch %s has %s ready delivery orders and no eligible driver. The orders stay unassigned and dispatch will retry.',
      coalesce(v_branch, ''),
      v_count
    ),
    'warning',
    'system'
  );

  update public.restaurant_delivery_trips
  set alerted_at = clock_timestamp()
  where id = p_trip.id;
end;
$$;

create or replace function internal.restaurant_delivery_dispatch_run(p_branch_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_settings public.restaurant_branch_settings;
  v_company_id uuid;
  v_order public.restaurant_orders;
  v_trip public.restaurant_delivery_trips;
  v_group uuid;
  v_count integer;
  v_orders public.restaurant_orders[];
  v_driver_id uuid;
  v_strategy text;
  v_dispatched integer := 0;
  v_blocked integer := 0;
  v_collecting integer := 0;
begin
  select * into v_settings
  from public.restaurant_branch_settings
  where branch_id = p_branch_id;

  if v_settings.branch_id is null or not v_settings.automatic_dispatch then
    return jsonb_build_object('enabled', false, 'dispatched', 0, 'blocked', 0, 'collecting', 0);
  end if;

  v_company_id := v_settings.company_id;
  perform pg_advisory_xact_lock(hashtextextended('restaurant_delivery_assign:' || v_company_id::text, 0));

  -- Drop orders that left the ready-and-unassigned state while the trip was open.
  for v_order in
    select o.*
    from public.restaurant_delivery_trip_orders link
    join public.restaurant_delivery_trips t on t.id = link.trip_id
    join public.restaurant_orders o on o.id = link.order_id
    where t.branch_id = p_branch_id
      and t.status in ('collecting', 'blocked')
      and not internal.restaurant_delivery_order_batch_ready(o)
  loop
    perform internal.restaurant_delivery_trip_detach_order(v_order.id);
  end loop;

  for v_order in
    select o.*
    from public.restaurant_orders o
    where o.branch_id = p_branch_id
      and o.company_id = v_company_id
      and internal.restaurant_delivery_order_batch_ready(o)
      and not exists (
        select 1 from public.restaurant_delivery_trip_orders link where link.order_id = o.id
      )
    order by o.updated_at, o.created_at, o.id
    for update of o
  loop
    v_group := case when v_settings.zone_matching then v_order.delivery_zone_id else null end;

    select * into v_trip
    from public.restaurant_delivery_trips
    where branch_id = p_branch_id
      and status in ('collecting', 'blocked')
      and zone_id is not distinct from v_group
    for update;

    if v_trip.id is null then
      insert into public.restaurant_delivery_trips (company_id, branch_id, zone_id, status)
      values (v_company_id, p_branch_id, v_group, 'collecting')
      returning * into v_trip;
    end if;

    select count(*) into v_count
    from public.restaurant_delivery_trip_orders
    where trip_id = v_trip.id;

    if v_count < v_settings.max_orders_per_trip then
      insert into public.restaurant_delivery_trip_orders (trip_id, order_id, company_id)
      values (v_trip.id, v_order.id, v_company_id)
      on conflict (order_id) do nothing;
    end if;
  end loop;

  v_strategy := coalesce(v_settings.assignment_strategy, 'manual');

  for v_trip in
    select *
    from public.restaurant_delivery_trips
    where branch_id = p_branch_id
      and status in ('collecting', 'blocked')
    order by opened_at, id
    for update
  loop
    select count(*) into v_count
    from public.restaurant_delivery_trip_orders
    where trip_id = v_trip.id;

    if v_count = 0 then
      update public.restaurant_delivery_trips set status = 'cancelled' where id = v_trip.id;
      continue;
    end if;

    if v_count < v_settings.target_orders_per_trip
       and v_trip.opened_at > clock_timestamp() - make_interval(mins => v_settings.max_waiting_minutes) then
      v_collecting := v_collecting + 1;
      continue;
    end if;

    select coalesce(array_agg(o order by link.added_at, o.id), '{}'::public.restaurant_orders[])
      into v_orders
    from public.restaurant_delivery_trip_orders link
    join public.restaurant_orders o on o.id = link.order_id
    where link.trip_id = v_trip.id;

    v_driver_id := internal.restaurant_delivery_pick_trip_driver(v_orders, v_strategy);
    update public.restaurant_delivery_trips
    set last_attempt_at = clock_timestamp()
    where id = v_trip.id;

    if v_driver_id is null then
      update public.restaurant_delivery_trips
      set status = 'blocked',
          blocked_since = coalesce(blocked_since, clock_timestamp())
      where id = v_trip.id
      returning * into v_trip;
      perform internal.restaurant_delivery_dispatch_alert(v_trip, v_settings.max_waiting_minutes);
      v_blocked := v_blocked + 1;
      continue;
    end if;

    foreach v_order in array v_orders loop
      if not internal.restaurant_delivery_order_batch_ready(v_order) then
        raise exception 'trip_order_changed';
      end if;
      perform internal.restaurant_delivery_create_assignment(
        v_order,
        v_driver_id,
        case when v_strategy in ('round_robin', 'quota') then v_strategy else 'round_robin' end,
        null,
        'trip'
      );
    end loop;

    update public.restaurant_delivery_trips
    set status = 'dispatched',
        driver_id = v_driver_id,
        dispatched_at = clock_timestamp(),
        blocked_since = null
    where id = v_trip.id
      and status in ('collecting', 'blocked');

    if not found then
      raise exception 'trip_already_dispatched';
    end if;
    v_dispatched := v_dispatched + 1;
  end loop;

  return jsonb_build_object(
    'enabled', true,
    'dispatched', v_dispatched,
    'blocked', v_blocked,
    'collecting', v_collecting
  );
end;
$$;

create or replace function internal.restaurant_delivery_dispatch_on_ready()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  if new.order_type = 'delivery' and new.status = 'ready' and old.status is distinct from 'ready' then
    begin
      perform internal.restaurant_delivery_dispatch_run(new.branch_id);
    exception when others then
      null;
    end;
  end if;
  return new;
end;
$$;

drop trigger if exists restaurant_delivery_dispatch_on_ready on public.restaurant_orders;
create trigger restaurant_delivery_dispatch_on_ready
  after update of status on public.restaurant_orders
  for each row execute function internal.restaurant_delivery_dispatch_on_ready();

create or replace function public.restaurant_delivery_dispatch_settings_get(p_branch_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_row public.restaurant_branch_settings;
begin
  v_company_id := internal.restaurant_assert_branch_permission(
    p_branch_id,
    array[
      'restaurant.drivers.view',
      'restaurant.drivers.manage',
      'restaurant.delivery.assign',
      'restaurant.settings.view',
      'restaurant.settings.manage'
    ],
    'restaurant_delivery_forbidden'
  );
  select * into v_row
  from public.restaurant_branch_settings
  where branch_id = p_branch_id
    and company_id = v_company_id;

  return jsonb_build_object(
    'automatic_dispatch', coalesce(v_row.automatic_dispatch, false),
    'target_orders_per_trip', coalesce(v_row.target_orders_per_trip, 3),
    'max_orders_per_trip', coalesce(v_row.max_orders_per_trip, 5),
    'max_waiting_minutes', coalesce(v_row.max_waiting_minutes, 15),
    'zone_matching', coalesce(v_row.zone_matching, true),
    'assignment_strategy', coalesce(v_row.assignment_strategy, 'manual')
  );
end;
$$;

create or replace function public.restaurant_delivery_dispatch_settings_save(
  p_branch_id uuid,
  p_automatic_dispatch boolean,
  p_target_orders_per_trip integer,
  p_max_orders_per_trip integer,
  p_max_waiting_minutes integer,
  p_zone_matching boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_row public.restaurant_branch_settings;
begin
  v_company_id := internal.restaurant_assert_branch_permission(
    p_branch_id,
    array['restaurant.drivers.manage', 'restaurant.settings.manage'],
    'restaurant_settings_forbidden'
  );
  if p_target_orders_per_trip is null or p_max_orders_per_trip is null or p_max_waiting_minutes is null
     or p_target_orders_per_trip not between 1 and 100
     or p_max_orders_per_trip not between 1 and 100
     or p_target_orders_per_trip > p_max_orders_per_trip
     or p_max_waiting_minutes not between 1 and 240 then
    raise exception 'invalid_trip_settings';
  end if;

  update public.restaurant_branch_settings
  set automatic_dispatch = coalesce(p_automatic_dispatch, false),
      target_orders_per_trip = p_target_orders_per_trip,
      max_orders_per_trip = p_max_orders_per_trip,
      max_waiting_minutes = p_max_waiting_minutes,
      zone_matching = coalesce(p_zone_matching, true)
  where branch_id = p_branch_id
    and company_id = v_company_id
  returning * into v_row;

  if v_row.branch_id is null then
    raise exception 'branch_settings_required';
  end if;

  perform internal.restaurant_audit(
    v_company_id, 'UPDATE', 'restaurant_branch_settings', p_branch_id::text,
    jsonb_build_object(
      'automatic_dispatch', v_row.automatic_dispatch,
      'target_orders_per_trip', v_row.target_orders_per_trip,
      'max_orders_per_trip', v_row.max_orders_per_trip,
      'max_waiting_minutes', v_row.max_waiting_minutes,
      'zone_matching', v_row.zone_matching
    )
  );

  return public.restaurant_delivery_dispatch_settings_get(p_branch_id);
end;
$$;

create or replace function public.restaurant_delivery_dispatch_tick(p_branch_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  perform internal.restaurant_assert_branch_permission(
    p_branch_id,
    array['restaurant.drivers.view', 'restaurant.drivers.manage', 'restaurant.delivery.assign'],
    'restaurant_delivery_forbidden'
  );
  return internal.restaurant_delivery_dispatch_run(p_branch_id);
end;
$$;

create or replace function public.restaurant_delivery_trip_list(p_branch_id uuid)
returns jsonb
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
    array['restaurant.drivers.view', 'restaurant.drivers.manage', 'restaurant.delivery.assign'],
    'restaurant_delivery_forbidden'
  );

  return coalesce((
    select jsonb_agg(row_data order by created_at desc)
    from (
      select
        o.created_at,
        jsonb_build_object(
          'order_id', o.id,
          'order_number', o.order_number,
          'display_number', o.display_number,
          'display_date', o.display_date,
          'branch_id', o.branch_id,
          'branch_name', b.name,
          'zone_id', o.delivery_zone_id,
          'zone_name', z.name,
          'driver_id', a.driver_id,
          'driver_name', d.name,
          'order_status', o.status,
          'delivery_status', coalesce(o.delivery_status, 'unassigned'),
          'trip_id', t.id,
          'trip_status', t.status,
          'waiting_minutes', greatest(0, floor(extract(epoch from (now() - coalesce(t.opened_at, o.updated_at, o.created_at))) / 60)::integer),
          'created_at', o.created_at,
          'address', o.delivery_address_snapshot
        ) as row_data
      from public.restaurant_orders o
      join public.branches b on b.id = o.branch_id
      left join public.restaurant_delivery_zones z on z.id = o.delivery_zone_id
      left join public.restaurant_delivery_trip_orders link on link.order_id = o.id
      left join public.restaurant_delivery_trips t on t.id = link.trip_id and t.status <> 'cancelled'
      left join public.restaurant_delivery_assignments a
        on a.order_id = o.id
       and a.status in ('assigned', 'picked_up', 'out_for_delivery')
      left join public.restaurant_drivers d on d.id = a.driver_id
      where o.company_id = v_company_id
        and o.branch_id = p_branch_id
        and o.order_type = 'delivery'
        and o.status is distinct from 'cancelled'
        and coalesce(o.delivery_status, 'unassigned') is distinct from 'delivered'
      order by o.created_at desc
      limit 100
    ) listed
  ), '[]'::jsonb);
end;
$$;

-- Manual assignment keeps the existing rules and removes the order from an open trip.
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
  perform internal.restaurant_delivery_trip_detach_order(v_order.id);
  return jsonb_build_object('assigned', true, 'reason', null, 'assignment', to_jsonb(v_row));
end;
$$;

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
  if p_id is null and (p_branch_ids is null or cardinality(p_branch_ids) = 0) then
    raise exception 'branch_required';
  end if;
  if p_branch_ids is not null and cardinality(p_branch_ids) = 0 then
    raise exception 'branch_required';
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

create or replace function public.restaurant_pos_order_board(
  p_branch_id uuid,
  p_limit integer default 100
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 100);
  v_rows jsonb;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if p_branch_id is null then
    raise exception 'branch_required';
  end if;
  if not internal.super_admin_cross_company()
     and not internal.company_has_permission(v_company_id, 'restaurant.pos.manage')
     and not internal.company_has_permission(v_company_id, 'restaurant.orders.view')
     and not internal.company_has_permission(v_company_id, 'restaurant.orders.manage') then
    raise exception 'restaurant_orders_forbidden';
  end if;
  if not internal.super_admin_cross_company()
     and not internal.restaurant_branch_in_scope(p_branch_id) then
    raise exception 'restaurant_orders_forbidden';
  end if;

  select coalesce(jsonb_agg(row_data order by created_at desc), '[]'::jsonb)
    into v_rows
  from (
    select
      o.created_at,
      jsonb_build_object(
        'id', o.id,
        'order_number', o.order_number,
        'display_number', o.display_number,
        'display_date', o.display_date,
        'order_type', coalesce(o.order_type, case when o.fulfillment_method = 'delivery' then 'delivery' else 'takeaway' end),
        'status', o.status,
        'payment_status', o.payment_status,
        'subtotal', o.subtotal,
        'discount_amount', coalesce((o.pricing_breakdown->>'discount_amount')::numeric, 0),
        'service_amount', coalesce((o.pricing_breakdown->>'service_amount')::numeric, 0),
        'delivery_fee', o.delivery_fee,
        'tax_amount', o.tax_amount,
        'total', o.total,
        'currency', btrim(o.currency),
        'created_at', o.created_at,
        'guest_name', coalesce(nullif(btrim(o.guest_contact->>'name'), ''), ''),
        'guest_phone', coalesce(nullif(btrim(o.guest_contact->>'phone'), ''), ''),
        'table_name', coalesce(tbl.name, ''),
        'items', coalesce((
          select jsonb_agg(jsonb_build_object(
            'name', i.product_name,
            'quantity', i.quantity,
            'unit_price', i.unit_price,
            'line_subtotal', i.line_subtotal,
            'size', coalesce(i.variant_snapshot->>'name', ''),
            'extras', coalesce((
              select jsonb_agg(btrim(mod->>'name') order by ord)
              from jsonb_array_elements(coalesce(i.modifiers_snapshot, '[]'::jsonb)) with ordinality as extra(mod, ord)
              where btrim(coalesce(mod->>'name', '')) <> ''
            ), '[]'::jsonb),
            'image_url', (
              select img
              from public.catalog_products p
              cross join lateral unnest(coalesce(p.image_urls, '{}'::text[])) as img
              where p.id = i.product_id
                and btrim(img) <> ''
              limit 1
            )
          ) order by i.sort_order, i.created_at, i.id)
          from public.restaurant_order_items i
          where i.order_id = o.id
            and i.company_id = o.company_id
        ), '[]'::jsonb)
      ) as row_data
    from public.restaurant_orders o
    left join public.restaurant_tables tbl on tbl.id = o.table_id
    where o.company_id = v_company_id
      and o.branch_id = p_branch_id
    order by o.created_at desc
    limit v_limit
  ) listed;

  return coalesce(v_rows, '[]'::jsonb);
end;
$$;

create or replace function public.restaurant_customer_orders(p_customer_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_rows jsonb;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'customers.view')
     and not internal.company_has_permission(v_company_id, 'restaurant.orders.view')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_orders_forbidden';
  end if;
  if not exists (
    select 1 from public.customers c where c.id = p_customer_id and c.company_id = v_company_id
  ) then
    raise exception 'customer_not_found';
  end if;
  select coalesce(jsonb_agg(row_data order by created_at desc), '[]'::jsonb)
    into v_rows
  from (
    select
      o.created_at,
      jsonb_build_object(
        'id', o.id,
        'order_number', o.order_number,
        'display_number', o.display_number,
        'display_date', o.display_date,
        'order_type', o.order_type,
        'status', o.status,
        'kitchen_status', o.kitchen_status,
        'payment_status', o.payment_status,
        'total', o.total,
        'currency', btrim(o.currency),
        'created_at', o.created_at,
        'cashier_name', coalesce(nullif(btrim(p.full_name), ''), nullif(btrim(p.email), ''), ''),
        'driver_name', coalesce(d.name, '')
      ) as row_data
    from public.restaurant_orders o
    left join public.profiles p on p.user_id = o.created_by
    left join lateral (
      select drv.name
      from public.restaurant_delivery_assignments a
      join public.restaurant_drivers drv on drv.id = a.driver_id
      where a.order_id = o.id
      order by a.assigned_at desc
      limit 1
    ) d on true
    where o.company_id = v_company_id
      and o.customer_id = p_customer_id
    order by o.created_at desc
    limit 100
  ) listed;
  return coalesce(v_rows, '[]'::jsonb);
end;
$$;

alter table public.restaurant_delivery_trips enable row level security;
alter table public.restaurant_delivery_trip_orders enable row level security;

drop policy if exists restaurant_delivery_trips_select on public.restaurant_delivery_trips;
create policy restaurant_delivery_trips_select on public.restaurant_delivery_trips
  for select to authenticated
  using (
    internal.super_admin_cross_company()
    or (
      company_id = internal.current_company_id()
      and (
        internal.company_has_permission(company_id, 'restaurant.drivers.view')
        or internal.company_has_permission(company_id, 'restaurant.drivers.manage')
        or internal.company_has_permission(company_id, 'restaurant.delivery.assign')
      )
    )
  );

drop policy if exists restaurant_delivery_trip_orders_select on public.restaurant_delivery_trip_orders;
create policy restaurant_delivery_trip_orders_select on public.restaurant_delivery_trip_orders
  for select to authenticated
  using (
    internal.super_admin_cross_company()
    or (
      company_id = internal.current_company_id()
      and (
        internal.company_has_permission(company_id, 'restaurant.drivers.view')
        or internal.company_has_permission(company_id, 'restaurant.drivers.manage')
        or internal.company_has_permission(company_id, 'restaurant.delivery.assign')
      )
    )
  );

revoke all on table public.restaurant_delivery_trips from public, anon, authenticated;
revoke all on table public.restaurant_delivery_trip_orders from public, anon, authenticated;
grant select on table public.restaurant_delivery_trips to authenticated;
grant select on table public.restaurant_delivery_trip_orders to authenticated;
grant select, insert, update, delete on table public.restaurant_delivery_trips to service_role;
grant select, insert, update, delete on table public.restaurant_delivery_trip_orders to service_role;

revoke all on function internal.restaurant_delivery_order_batch_ready(public.restaurant_orders) from public, anon, authenticated;
revoke all on function internal.restaurant_delivery_trip_detach_order(uuid) from public, anon, authenticated;
revoke all on function internal.restaurant_delivery_pick_trip_driver(public.restaurant_orders[], text) from public, anon, authenticated;
revoke all on function internal.restaurant_delivery_dispatch_alert(public.restaurant_delivery_trips, integer) from public, anon, authenticated;
revoke all on function internal.restaurant_delivery_dispatch_run(uuid) from public, anon, authenticated;
revoke all on function internal.restaurant_delivery_dispatch_on_ready() from public, anon, authenticated;

revoke all on function public.restaurant_delivery_dispatch_settings_get(uuid) from public, anon;
revoke all on function public.restaurant_delivery_dispatch_settings_save(uuid, boolean, integer, integer, integer, boolean) from public, anon;
revoke all on function public.restaurant_delivery_dispatch_tick(uuid) from public, anon;
revoke all on function public.restaurant_delivery_trip_list(uuid) from public, anon;
revoke all on function public.restaurant_delivery_assign(uuid, uuid) from public, anon;
revoke all on function public.restaurant_driver_save(uuid, text, text, uuid[], uuid[], boolean, boolean, jsonb, integer, integer) from public, anon;
revoke all on function public.restaurant_pos_order_board(uuid, integer) from public, anon;
revoke all on function public.restaurant_customer_orders(uuid) from public, anon;

grant execute on function public.restaurant_delivery_dispatch_settings_get(uuid) to authenticated, service_role;
grant execute on function public.restaurant_delivery_dispatch_settings_save(uuid, boolean, integer, integer, integer, boolean) to authenticated, service_role;
grant execute on function public.restaurant_delivery_dispatch_tick(uuid) to authenticated, service_role;
grant execute on function public.restaurant_delivery_trip_list(uuid) to authenticated, service_role;
grant execute on function public.restaurant_delivery_assign(uuid, uuid) to authenticated, service_role;
grant execute on function public.restaurant_driver_save(uuid, text, text, uuid[], uuid[], boolean, boolean, jsonb, integer, integer) to authenticated, service_role;
grant execute on function public.restaurant_pos_order_board(uuid, integer) to authenticated, service_role;
grant execute on function public.restaurant_customer_orders(uuid) to authenticated, service_role;

do $$
begin
  if to_regclass('public.restaurant_delivery_trips') is null
     or to_regclass('public.restaurant_delivery_trip_orders') is null then
    raise exception '560 fail-closed: trip tables missing';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'restaurant_branch_settings'
      and column_name = 'automatic_dispatch'
  ) then
    raise exception '560 fail-closed: automatic_dispatch missing';
  end if;
  if has_function_privilege('anon', 'public.restaurant_delivery_dispatch_tick(uuid)', 'execute')
     or has_table_privilege('authenticated', 'public.restaurant_delivery_trips', 'insert') then
    raise exception '560 fail-closed: dispatch grants are too wide';
  end if;
end;
$$;
