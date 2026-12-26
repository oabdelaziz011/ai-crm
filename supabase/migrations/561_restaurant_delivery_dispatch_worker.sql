-- =============================================================================
-- 561 — Server-side delivery dispatch, separate driver limits, explicit strategy
-- =============================================================================
-- 560 collected trips and dispatched them, but waiting-time expiry ran only when
-- the drivers page ticked or an order became ready. The driver form also stored
-- "maximum orders per trip" in max_active_orders, and a manual strategy was
-- silently treated as round robin. This migration separates those limits, keeps
-- manual strategy from auto-assigning, and adds a service-role worker tick.
-- Order lifecycle, payment, and permissions stay on the existing assignment rules.
-- =============================================================================

alter table public.restaurant_drivers
  add column if not exists max_orders_per_trip integer;

-- Existing rows showed max_active_orders as the trip limit. Copy that number once
-- so the saved value stays the trip limit, then the two columns are independent.
update public.restaurant_drivers
set max_orders_per_trip = max_active_orders
where max_orders_per_trip is null;

alter table public.restaurant_drivers
  alter column max_orders_per_trip set default 3,
  alter column max_orders_per_trip set not null;

alter table public.restaurant_drivers
  drop constraint if exists restaurant_drivers_max_orders_per_trip_check;
alter table public.restaurant_drivers
  add constraint restaurant_drivers_max_orders_per_trip_check
  check (max_orders_per_trip between 1 and 100);

comment on column public.restaurant_drivers.max_orders_per_trip is
  'Maximum orders this driver can carry on one trip. Independent of max_active_orders.';
comment on column public.restaurant_drivers.max_active_orders is
  'Maximum active assigned orders for this driver across trips. Independent of max_orders_per_trip.';

alter table public.restaurant_delivery_trips
  drop constraint if exists restaurant_delivery_trips_status_check;
alter table public.restaurant_delivery_trips
  add constraint restaurant_delivery_trips_status_check
  check (status in ('collecting', 'blocked', 'awaiting_manual', 'dispatched', 'cancelled'));

create table if not exists public.restaurant_delivery_dispatch_runs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid references public.companies(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete cascade,
  source text not null,
  result jsonb,
  error text,
  created_at timestamptz not null default clock_timestamp()
);

create index if not exists idx_restaurant_delivery_dispatch_runs_created
  on public.restaurant_delivery_dispatch_runs (created_at desc);

revoke all on table public.restaurant_delivery_dispatch_runs from public, anon, authenticated;
grant select, insert on table public.restaurant_delivery_dispatch_runs to service_role;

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
    and t.status in ('collecting', 'blocked', 'awaiting_manual');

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
      and status in ('collecting', 'blocked', 'awaiting_manual');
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
  v_eligible uuid[] := '{}'::uuid[];
begin
  if v_needed = 0 or p_strategy not in ('round_robin', 'quota') then
    return null;
  end if;

  for v_driver in
    select d.*
    from public.restaurant_drivers d
    where d.company_id = p_orders[1].company_id
      and d.max_orders_per_trip >= v_needed
      and d.max_active_orders >= (
        select count(*)
        from public.restaurant_delivery_assignments a
        where a.driver_id = d.id
          and a.status in ('assigned', 'picked_up', 'out_for_delivery')
      ) + v_needed
    order by d.created_at, d.id
  loop
    v_driver_id := v_driver.id;
    foreach v_order in array p_orders loop
      if internal.restaurant_driver_ineligibility(v_driver, v_order, true) is not null then
        v_driver_id := null;
        exit;
      end if;
    end loop;
    if v_driver_id is not null then
      v_eligible := array_append(v_eligible, v_driver_id);
    end if;
  end loop;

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
      update public.restaurant_drivers
      set quota_used = 0
      where id = any (v_eligible);
      select d.id into v_driver_id
      from public.restaurant_drivers d
      where d.id = any (v_eligible)
      order by d.created_at, d.id
      limit 1;
    end if;
    update public.restaurant_drivers
    set quota_used = quota_used + 1
    where id = v_driver_id;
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
  v_awaiting integer := 0;
begin
  select * into v_settings
  from public.restaurant_branch_settings
  where branch_id = p_branch_id;

  if v_settings.branch_id is null or not v_settings.automatic_dispatch then
    return jsonb_build_object(
      'enabled', false, 'dispatched', 0, 'blocked', 0, 'collecting', 0, 'awaiting_manual', 0
    );
  end if;

  v_company_id := v_settings.company_id;
  perform pg_advisory_xact_lock(hashtextextended('restaurant_delivery_assign:' || v_company_id::text, 0));

  for v_order in
    select o.*
    from public.restaurant_delivery_trip_orders link
    join public.restaurant_delivery_trips t on t.id = link.trip_id
    join public.restaurant_orders o on o.id = link.order_id
    where t.branch_id = p_branch_id
      and t.status in ('collecting', 'blocked', 'awaiting_manual')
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
      and status in ('collecting', 'blocked', 'awaiting_manual')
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

    if v_trip.status is distinct from 'awaiting_manual'
       and v_count < v_settings.target_orders_per_trip
       and v_trip.opened_at > clock_timestamp() - make_interval(mins => v_settings.max_waiting_minutes) then
      v_collecting := v_collecting + 1;
      continue;
    end if;

    if v_strategy not in ('round_robin', 'quota') then
      update public.restaurant_delivery_trips
      set status = 'awaiting_manual',
          last_attempt_at = clock_timestamp()
      where id = v_trip.id
        and status in ('collecting', 'blocked', 'awaiting_manual');
      v_awaiting := v_awaiting + 1;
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
        v_strategy,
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
      and status in ('collecting', 'blocked', 'awaiting_manual');

    if not found then
      raise exception 'trip_already_dispatched';
    end if;
    v_dispatched := v_dispatched + 1;
  end loop;

  return jsonb_build_object(
    'enabled', true,
    'dispatched', v_dispatched,
    'blocked', v_blocked,
    'collecting', v_collecting,
    'awaiting_manual', v_awaiting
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
      insert into public.restaurant_delivery_dispatch_runs (company_id, branch_id, source, error)
      values (new.company_id, new.branch_id, 'ready_trigger', SQLERRM);
    end;
  end if;
  return new;
end;
$$;

create or replace function public.restaurant_delivery_dispatch_worker_tick(p_limit integer default 25)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 100);
  v_branch record;
  v_result jsonb;
  v_branches integer := 0;
  v_dispatched integer := 0;
  v_blocked integer := 0;
  v_awaiting integer := 0;
  v_errors integer := 0;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'restaurant_delivery_forbidden';
  end if;

  for v_branch in
    select s.branch_id, s.company_id
    from public.restaurant_branch_settings s
    where s.automatic_dispatch
      and (
        exists (
          select 1
          from public.restaurant_delivery_trips t
          where t.branch_id = s.branch_id
            and t.status in ('collecting', 'blocked', 'awaiting_manual')
        )
        or exists (
          select 1
          from public.restaurant_orders o
          where o.branch_id = s.branch_id
            and o.company_id = s.company_id
            and internal.restaurant_delivery_order_batch_ready(o)
            and not exists (
              select 1 from public.restaurant_delivery_trip_orders link where link.order_id = o.id
            )
        )
      )
    order by s.branch_id
    limit v_limit
  loop
    begin
      v_result := internal.restaurant_delivery_dispatch_run(v_branch.branch_id);
      insert into public.restaurant_delivery_dispatch_runs (company_id, branch_id, source, result)
      values (v_branch.company_id, v_branch.branch_id, 'worker', v_result);
      v_branches := v_branches + 1;
      v_dispatched := v_dispatched + coalesce((v_result->>'dispatched')::integer, 0);
      v_blocked := v_blocked + coalesce((v_result->>'blocked')::integer, 0);
      v_awaiting := v_awaiting + coalesce((v_result->>'awaiting_manual')::integer, 0);
    exception when others then
      v_errors := v_errors + 1;
      insert into public.restaurant_delivery_dispatch_runs (company_id, branch_id, source, error)
      values (v_branch.company_id, v_branch.branch_id, 'worker', SQLERRM);
    end;
  end loop;

  return jsonb_build_object(
    'branches', v_branches,
    'dispatched', v_dispatched,
    'blocked', v_blocked,
    'awaiting_manual', v_awaiting,
    'errors', v_errors
  );
end;
$$;

drop function if exists public.restaurant_driver_save(uuid, text, text, uuid[], uuid[], boolean, boolean, jsonb, integer, integer);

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
  p_quota integer default null,
  p_max_orders_per_trip integer default null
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
  if p_max_orders_per_trip is not null and p_max_orders_per_trip not between 1 and 100 then
    raise exception 'invalid_max_orders_per_trip';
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
      company_id, name, phone, is_active, is_available, working_hours,
      max_active_orders, max_orders_per_trip, quota
    ) values (
      v_company_id, v_name, v_phone, coalesce(p_is_active, true), coalesce(p_is_available, false),
      coalesce(p_working_hours, '{}'::jsonb), coalesce(p_max_active_orders, 3),
      coalesce(p_max_orders_per_trip, 3), p_quota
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
        max_orders_per_trip = coalesce(p_max_orders_per_trip, max_orders_per_trip),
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
    jsonb_build_object(
      'is_active', v_row.is_active,
      'is_available', v_row.is_available,
      'max_active_orders', v_row.max_active_orders,
      'max_orders_per_trip', v_row.max_orders_per_trip
    )
  );
  return v_row;
end;
$$;

revoke all on function internal.restaurant_delivery_trip_detach_order(uuid) from public, anon, authenticated;
revoke all on function internal.restaurant_delivery_pick_trip_driver(public.restaurant_orders[], text) from public, anon, authenticated;
revoke all on function internal.restaurant_delivery_dispatch_run(uuid) from public, anon, authenticated;
revoke all on function internal.restaurant_delivery_dispatch_on_ready() from public, anon, authenticated;

revoke all on function public.restaurant_delivery_dispatch_worker_tick(integer) from public, anon, authenticated;
revoke all on function public.restaurant_driver_save(uuid, text, text, uuid[], uuid[], boolean, boolean, jsonb, integer, integer, integer) from public, anon;

grant execute on function public.restaurant_delivery_dispatch_worker_tick(integer) to service_role;
grant execute on function public.restaurant_driver_save(uuid, text, text, uuid[], uuid[], boolean, boolean, jsonb, integer, integer, integer) to authenticated, service_role;

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'restaurant_drivers'
      and column_name = 'max_orders_per_trip'
  ) then
    raise exception '561 fail-closed: max_orders_per_trip missing';
  end if;
  if to_regclass('public.restaurant_delivery_dispatch_runs') is null then
    raise exception '561 fail-closed: dispatch run log missing';
  end if;
  if has_function_privilege('authenticated', 'public.restaurant_delivery_dispatch_worker_tick(integer)', 'execute')
     or has_function_privilege('anon', 'public.restaurant_delivery_dispatch_worker_tick(integer)', 'execute') then
    raise exception '561 fail-closed: worker tick grants are too wide';
  end if;
end;
$$;
