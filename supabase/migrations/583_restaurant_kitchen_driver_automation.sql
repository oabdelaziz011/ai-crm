-- =============================================================================
-- 583 — Phase 5 kitchen-ready dispatch, trip recovery, website auto-routing
-- =============================================================================
-- Reuses restaurant_orders, kitchen tickets, drivers, assignments, and trips.
-- Does not add statuses. Dispatch requires kitchen ready. Authenticated callers
-- can no longer use the legacy company-wide status RPC. Website checkout no
-- longer accepts a customer-selected branch.
-- =============================================================================

create or replace function internal.restaurant_kitchen_is_ready(p_order public.restaurant_orders)
returns boolean
language sql
stable
as $$
  select coalesce(p_order.kitchen_status, '') in ('ready', 'served', 'out_for_delivery', 'completed')
      or exists (
        select 1
        from public.restaurant_kitchen_tickets t
        where t.order_id = p_order.id
          and t.status in ('ready', 'served', 'out_for_delivery', 'completed')
      );
$$;

revoke all on function internal.restaurant_kitchen_is_ready(public.restaurant_orders) from public, anon, authenticated;

create or replace function internal.restaurant_delivery_order_batch_ready(p_order public.restaurant_orders)
returns boolean
language sql
stable
as $$
  select
    p_order.order_type = 'delivery'
    and p_order.status = 'ready'
    and internal.restaurant_kitchen_is_ready(p_order)
    and p_order.status not in ('completed', 'cancelled')
    and coalesce(p_order.delivery_status, 'unassigned') in ('unassigned', 'failed', 'returned', 'cancelled')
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

revoke all on function internal.restaurant_delivery_order_batch_ready(public.restaurant_orders) from public, anon, authenticated;

drop index if exists public.idx_restaurant_delivery_trips_open_group;
create unique index idx_restaurant_delivery_trips_open_group
  on public.restaurant_delivery_trips (
    branch_id,
    coalesce(zone_id, '00000000-0000-0000-0000-000000000000'::uuid)
  )
  where status in ('collecting', 'blocked', 'awaiting_manual');

create or replace function internal.restaurant_delivery_trip_detach_order(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_trip public.restaurant_delivery_trips;
  v_order public.restaurant_orders;
begin
  select * into v_order from public.restaurant_orders where id = p_order_id;
  select t.* into v_trip
  from public.restaurant_delivery_trip_orders o
  join public.restaurant_delivery_trips t on t.id = o.trip_id
  where o.order_id = p_order_id
    and (
      t.status in ('collecting', 'blocked', 'awaiting_manual')
      or (
        t.status = 'dispatched'
        and coalesce(v_order.delivery_status, 'unassigned') in ('unassigned', 'failed', 'returned', 'cancelled')
        and not exists (
          select 1
          from public.restaurant_delivery_assignments a
          where a.order_id = p_order_id
            and a.status in ('assigned', 'picked_up', 'out_for_delivery')
        )
      )
    );

  if v_trip.id is null then
    return;
  end if;

  delete from public.restaurant_delivery_trip_orders
  where trip_id = v_trip.id
    and order_id = p_order_id;

  if v_trip.status in ('collecting', 'blocked', 'awaiting_manual')
     and not exists (
       select 1 from public.restaurant_delivery_trip_orders where trip_id = v_trip.id
     ) then
    update public.restaurant_delivery_trips
    set status = 'cancelled'
    where id = v_trip.id
      and status in ('collecting', 'blocked', 'awaiting_manual');
  end if;
end;
$$;

revoke all on function internal.restaurant_delivery_trip_detach_order(uuid) from public, anon, authenticated;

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
  if v_order.status is distinct from 'ready' then
    raise exception 'order_not_ready';
  end if;
  if not internal.restaurant_kitchen_is_ready(v_order) then
    raise exception 'kitchen_not_ready';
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

  if coalesce(v_order.delivery_status, 'unassigned') in ('failed', 'returned', 'cancelled') then
    update public.restaurant_orders
    set delivery_status = 'unassigned'
    where id = v_order.id;
    select * into v_order from public.restaurant_orders where id = p_order_id;
  end if;

  v_row := internal.restaurant_delivery_create_assignment(v_order, v_driver_id, v_strategy, null, null);
  perform internal.restaurant_delivery_trip_detach_order(v_order.id);
  return jsonb_build_object('assigned', true, 'reason', null, 'assignment', to_jsonb(v_row));
end;
$$;

create or replace function internal.restaurant_delivery_dispatch_on_ready()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  if new.order_type = 'delivery'
     and new.status = 'ready'
     and internal.restaurant_kitchen_is_ready(new)
     and (
       old.status is distinct from 'ready'
       or (
         old.kitchen_status is distinct from new.kitchen_status
         and internal.restaurant_kitchen_is_ready(new)
       )
       or (
         old.delivery_status is distinct from new.delivery_status
         and coalesce(new.delivery_status, 'unassigned') in ('unassigned', 'failed', 'returned', 'cancelled')
       )
     ) then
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

drop trigger if exists restaurant_delivery_dispatch_on_ready on public.restaurant_orders;
create trigger restaurant_delivery_dispatch_on_ready
  after update of status, kitchen_status, delivery_status on public.restaurant_orders
  for each row execute function internal.restaurant_delivery_dispatch_on_ready();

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

  if v_next = 'out_for_delivery' then
    perform internal.restaurant_advance_order_status(v_order.id, 'out_for_delivery');
    perform internal.restaurant_advance_fulfillment(v_order.id, 'out_for_delivery');
    perform internal.restaurant_kitchen_sync_delivery(v_order.id, 'out_for_delivery');
  elsif v_next = 'delivered' then
    perform internal.restaurant_advance_order_status(v_order.id, 'completed');
    perform internal.restaurant_advance_fulfillment(v_order.id, 'delivered');
    perform internal.restaurant_kitchen_sync_delivery(v_order.id, 'delivered');
  elsif v_next in ('failed', 'returned', 'cancelled') then
    select * into v_order from public.restaurant_orders where id = p_order_id for update;
    if v_order.status = 'out_for_delivery' and internal.restaurant_kitchen_is_ready(v_order) then
      update public.restaurant_orders
      set status = 'ready'
      where id = v_order.id
        and status = 'out_for_delivery';
    end if;
    perform internal.restaurant_delivery_trip_detach_order(v_order.id);
    begin
      perform internal.restaurant_delivery_dispatch_run(v_order.branch_id);
    exception when others then
      insert into public.restaurant_delivery_dispatch_runs (company_id, branch_id, source, error)
      values (v_order.company_id, v_order.branch_id, 'failed_recovery', SQLERRM);
    end;
  end if;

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

create or replace function public.restaurant_kitchen_reject(p_ticket_id uuid)
returns public.restaurant_kitchen_tickets
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_ticket public.restaurant_kitchen_tickets;
  v_order public.restaurant_orders;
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
  select * into v_order from public.restaurant_orders where id = v_ticket.order_id for update;
  if v_order.status in ('cancelled', 'completed') then
    raise exception 'order_closed';
  end if;
  if v_ticket.status not in ('new', 'preparing') then
    raise exception 'invalid_kitchen_transition';
  end if;

  perform internal.restaurant_order_assert_status_transition(v_order.status, 'cancelled');

  update public.restaurant_orders
  set status = 'cancelled'
  where id = v_order.id;

  perform internal.restaurant_advance_fulfillment(v_order.id, 'preparing');
  update public.restaurant_orders
  set fulfillment_status = 'cancelled'
  where id = v_order.id
    and fulfillment_status not in ('delivered', 'cancelled');

  perform internal.restaurant_kitchen_sync_delivery(v_order.id, 'cancelled');
  perform internal.restaurant_audit(
    v_order.company_id, 'UPDATE', 'restaurant_orders', v_order.id::text,
    jsonb_build_object('status', 'cancelled', 'source', 'kitchen_reject')
  );

  select * into v_ticket from public.restaurant_kitchen_tickets where id = p_ticket_id;
  return v_ticket;
end;
$$;

revoke all on function public.restaurant_kitchen_reject(uuid) from public, anon;
grant execute on function public.restaurant_kitchen_reject(uuid) to authenticated, service_role;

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
  if p_from = 'out_for_delivery' and p_to in ('completed', 'cancelled', 'ready') then
    return;
  end if;
  raise exception 'invalid_status_transition';
end;
$$;

revoke all on function public.restaurant_order_transition_status(uuid, text) from public, anon, authenticated;
grant execute on function public.restaurant_order_transition_status(uuid, text) to service_role;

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
    select jsonb_agg(row_data order by sort_open desc, created_at desc)
    from (
      select
        o.created_at,
        case when coalesce(o.delivery_status, 'unassigned') = 'delivered' then 0 else 1 end as sort_open,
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
          'kitchen_status', o.kitchen_status,
          'delivery_status', coalesce(o.delivery_status, 'unassigned'),
          'trip_id', t.id,
          'trip_status', t.status,
          'trip_opened_at', t.opened_at,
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
       and a.status in ('assigned', 'picked_up', 'out_for_delivery', 'delivered')
      left join public.restaurant_drivers d on d.id = a.driver_id
      where o.company_id = v_company_id
        and o.branch_id = p_branch_id
        and o.order_type = 'delivery'
        and o.status is distinct from 'cancelled'
        and (
          coalesce(o.delivery_status, 'unassigned') is distinct from 'delivered'
          or o.updated_at >= now() - interval '7 days'
        )
      order by sort_open desc, o.created_at desc
      limit 100
    ) listed
  ), '[]'::jsonb);
end;
$$;

create or replace function public.restaurant_website_holding_branch(p_company_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_branch_id uuid;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'restaurant_website_forbidden';
  end if;
  select b.id into v_branch_id
  from public.branches b
  join public.restaurant_branch_settings bs
    on bs.branch_id = b.id
   and bs.company_id = b.company_id
  where b.company_id = p_company_id
    and b.deleted_at is null
    and b.status = 'active'
    and coalesce(bs.accepting_orders, false)
  order by b.created_at, b.id
  limit 1;
  if v_branch_id is null then
    raise exception 'branch_not_accepting';
  end if;
  return v_branch_id;
end;
$$;

revoke all on function public.restaurant_website_holding_branch(uuid) from public, anon, authenticated;
grant execute on function public.restaurant_website_holding_branch(uuid) to service_role;

create or replace function internal.restaurant_website_replace_holding_cart(
  p_cart public.restaurant_carts,
  p_branch_id uuid
)
returns public.restaurant_carts
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_new public.restaurant_carts;
  v_item public.restaurant_cart_items;
begin
  if p_cart.branch_id is not distinct from p_branch_id then
    return p_cart;
  end if;
  if p_cart.status is distinct from 'open' then
    raise exception 'cart_closed';
  end if;

  v_new := public.restaurant_cart_create(
    p_branch_id,
    'website',
    p_cart.session_key,
    p_cart.content_language
  );

  update public.restaurant_carts
  set customer_id = p_cart.customer_id,
      guest_contact = p_cart.guest_contact,
      payment_method = p_cart.payment_method,
      content_language = coalesce(p_cart.content_language, content_language),
      updated_at = now()
  where id = v_new.id;

  for v_item in
    select *
    from public.restaurant_cart_items
    where cart_id = p_cart.id
    order by sort_order, created_at, id
  loop
    perform public.restaurant_cart_add_item(
      v_new.id,
      v_item.product_id,
      v_item.quantity,
      v_item.variant_id,
      internal.restaurant_cart_item_modifier_ids(v_item.id, v_item.company_id),
      v_item.special_instructions,
      v_item.item_notes,
      p_cart.session_key
    );
  end loop;

  update public.restaurant_carts
  set status = 'abandoned',
      updated_at = now()
  where id = p_cart.id
    and status = 'open';

  select * into v_new from public.restaurant_carts where id = v_new.id;
  return v_new;
end;
$$;

revoke all on function internal.restaurant_website_replace_holding_cart(public.restaurant_carts, uuid) from public, anon, authenticated;

create or replace function public.restaurant_website_route_fulfillment(
  p_cart_id uuid,
  p_session_key text,
  p_method text,
  p_delivery_address jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_method text := nullif(btrim(coalesce(p_method, '')), '');
  v_route jsonb;
  v_branch_id uuid;
  v_zone_id uuid;
  v_status text;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'restaurant_website_forbidden';
  end if;
  v_cart := internal.restaurant_cart_assert_open(
    internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate')
  );
  if v_cart.source_channel is distinct from 'website' then
    raise exception 'cart_forbidden';
  end if;
  if v_method is null or v_method not in ('pickup', 'delivery') then
    raise exception 'invalid_fulfillment_method';
  end if;
  if p_delivery_address is null or jsonb_typeof(p_delivery_address) <> 'object' then
    raise exception 'delivery_location_required';
  end if;

  if v_method = 'pickup' then
    v_route := internal.restaurant_route_pickup(v_cart.company_id, p_delivery_address);
  else
    v_route := internal.restaurant_route_delivery(v_cart.company_id, p_delivery_address);
  end if;

  v_status := coalesce(v_route->>'status', '');
  if v_status = 'NEEDS_PRECISE_LOCATION' then
    raise exception 'delivery_location_required';
  end if;
  if v_status = 'OUT_OF_COVERAGE' or coalesce((v_route->>'covered')::boolean, false) is not true then
    raise exception 'delivery_area_uncovered';
  end if;

  v_branch_id := nullif(v_route->>'branchId', '')::uuid;
  if v_branch_id is null then
    v_branch_id := nullif(v_route->'branch'->>'id', '')::uuid;
  end if;
  v_zone_id := nullif(v_route->>'zoneId', '')::uuid;
  if v_zone_id is null then
    v_zone_id := nullif(v_route->'zone'->>'id', '')::uuid;
  end if;
  if v_branch_id is null then
    raise exception 'delivery_area_uncovered';
  end if;

  v_cart := internal.restaurant_website_replace_holding_cart(v_cart, v_branch_id);
  if v_method = 'pickup' then
    perform public.restaurant_cart_set_fulfillment(v_cart.id, 'pickup', null, p_delivery_address, p_session_key);
  else
    perform public.restaurant_cart_set_fulfillment(v_cart.id, 'delivery', v_zone_id, p_delivery_address, p_session_key);
  end if;

  select * into v_cart from public.restaurant_carts where id = v_cart.id;
  return jsonb_build_object(
    'cartId', v_cart.id,
    'branchId', v_cart.branch_id,
    'zoneId', v_cart.delivery_zone_id,
    'route', v_route
  );
end;
$$;

revoke all on function public.restaurant_website_route_fulfillment(uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.restaurant_website_route_fulfillment(uuid, text, text, jsonb) to service_role;

revoke all on function public.restaurant_delivery_assign(uuid, uuid) from public, anon;
grant execute on function public.restaurant_delivery_assign(uuid, uuid) to authenticated, service_role;
revoke all on function public.restaurant_delivery_transition(uuid, text, text) from public, anon;
grant execute on function public.restaurant_delivery_transition(uuid, text, text) to authenticated, service_role;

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
      and status in ('collecting', 'blocked', 'awaiting_manual')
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
