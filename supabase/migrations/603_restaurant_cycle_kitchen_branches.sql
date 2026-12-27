-- Staff order and fulfillment moves keep kitchen tickets in the same stage.
-- Branch lists include country and city so POS place search stays inside the branch.
-- Existing orders are not rewritten.

create or replace function internal.restaurant_kitchen_status_rank(p_status text)
returns integer
language sql
immutable
as $$
  select case p_status
    when 'new' then 1
    when 'preparing' then 2
    when 'ready' then 3
    when 'served' then 4
    when 'out_for_delivery' then 4
    when 'completed' then 5
    else 0
  end;
$$;

create or replace function internal.restaurant_advance_kitchen_tickets(p_order_id uuid, p_target text)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_target_rank integer := internal.restaurant_kitchen_status_rank(p_target);
begin
  if p_order_id is null or v_target_rank = 0 then
    return;
  end if;

  update public.restaurant_kitchen_tickets
  set status = p_target,
      started_at = case
        when p_target in ('preparing', 'ready', 'served', 'out_for_delivery', 'completed')
          then coalesce(started_at, now())
        else started_at
      end,
      ready_at = case
        when p_target in ('ready', 'served', 'out_for_delivery', 'completed')
          then coalesce(ready_at, now())
        else ready_at
      end,
      served_at = case
        when p_target in ('served', 'completed') then coalesce(served_at, now())
        else served_at
      end,
      completed_at = case
        when p_target = 'completed' then coalesce(completed_at, now())
        else completed_at
      end
  where order_id = p_order_id
    and status <> 'cancelled'
    and internal.restaurant_kitchen_status_rank(status) > 0
    and internal.restaurant_kitchen_status_rank(status) < v_target_rank;
end;
$$;

revoke all on function internal.restaurant_advance_kitchen_tickets(uuid, text) from public, anon, authenticated;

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

  if v_next = 'preparing' then
    perform internal.restaurant_advance_kitchen_tickets(v_order.id, 'preparing');
    perform internal.restaurant_advance_fulfillment(v_order.id, 'preparing');
  elsif v_next = 'ready' then
    perform internal.restaurant_advance_kitchen_tickets(v_order.id, 'ready');
    perform internal.restaurant_advance_fulfillment(v_order.id, 'preparing');
    if v_order.fulfillment_method is distinct from 'delivery' then
      perform internal.restaurant_advance_fulfillment(v_order.id, 'ready_for_pickup');
    end if;
  elsif v_next = 'out_for_delivery' then
    perform internal.restaurant_advance_kitchen_tickets(v_order.id, 'out_for_delivery');
    perform internal.restaurant_advance_fulfillment(v_order.id, 'out_for_delivery');
  elsif v_next = 'completed' then
    perform internal.restaurant_advance_kitchen_tickets(v_order.id, 'completed');
    perform internal.restaurant_advance_fulfillment(v_order.id, 'delivered');
  elsif v_next = 'cancelled' then
    update public.restaurant_kitchen_tickets
    set status = 'cancelled'
    where order_id = v_order.id
      and status is distinct from 'cancelled';
  end if;

  perform internal.restaurant_sync_execution(v_order.id);
  perform internal.restaurant_audit(
    v_company_id, 'UPDATE', 'restaurant_orders', v_order.id::text,
    jsonb_build_object('status', v_next, 'fulfillment_status', v_fulfillment)
  );
  select * into v_order from public.restaurant_orders where id = v_order.id;
  return v_order;
end;
$$;

revoke all on function public.restaurant_order_transition_status(uuid, text) from public, anon, authenticated;
grant execute on function public.restaurant_order_transition_status(uuid, text) to service_role;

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
  v_assigned boolean;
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

  if v_next = 'out_for_delivery' then
    select exists (
      select 1 from public.restaurant_delivery_assignments a
      where a.order_id = v_order.id
        and a.status in ('assigned', 'picked_up', 'out_for_delivery')
    ) into v_assigned;
    if not v_assigned then
      raise exception 'delivery_assignment_required';
    end if;
  end if;

  if v_next = 'delivered' and v_order.fulfillment_method = 'delivery'
     and v_order.delivery_status is distinct from 'delivered' then
    raise exception 'delivery_not_delivered';
  end if;

  perform internal.restaurant_order_assert_fulfillment_transition(v_order.fulfillment_status, v_next);

  update public.restaurant_orders
  set fulfillment_status = v_next
  where id = v_order.id
  returning * into v_order;

  if v_next = 'preparing' then
    perform internal.restaurant_advance_kitchen_tickets(v_order.id, 'preparing');
    perform internal.restaurant_advance_order_status(v_order.id, 'preparing');
  elsif v_next = 'ready_for_pickup' then
    perform internal.restaurant_advance_kitchen_tickets(v_order.id, 'ready');
    perform internal.restaurant_advance_order_status(v_order.id, 'ready');
  elsif v_next = 'out_for_delivery' then
    perform internal.restaurant_advance_kitchen_tickets(v_order.id, 'out_for_delivery');
    perform internal.restaurant_advance_order_status(v_order.id, 'out_for_delivery');
    update public.restaurant_orders
    set delivery_status = 'out_for_delivery'
    where id = v_order.id
      and delivery_status in ('assigned', 'picked_up');
  elsif v_next = 'delivered' and v_order.fulfillment_method is distinct from 'delivery' then
    perform internal.restaurant_advance_kitchen_tickets(v_order.id, 'completed');
    perform internal.restaurant_advance_order_status(v_order.id, 'completed');
  elsif v_next = 'delivered' and v_order.delivery_status = 'delivered' then
    perform internal.restaurant_advance_kitchen_tickets(v_order.id, 'completed');
    perform internal.restaurant_advance_order_status(v_order.id, 'completed');
  elsif v_next = 'cancelled' then
    update public.restaurant_kitchen_tickets
    set status = 'cancelled'
    where order_id = v_order.id
      and status is distinct from 'cancelled';
    if v_order.status not in ('cancelled', 'completed') then
      perform internal.restaurant_order_assert_status_transition(v_order.status, 'cancelled');
      update public.restaurant_orders
      set status = 'cancelled'
      where id = v_order.id;
    end if;
  end if;

  perform internal.restaurant_sync_execution(v_order.id);
  perform internal.restaurant_audit(
    v_company_id, 'UPDATE', 'restaurant_orders', v_order.id::text,
    jsonb_build_object('fulfillment_status', v_next)
  );
  select * into v_order from public.restaurant_orders where id = v_order.id;
  return v_order;
end;
$$;

revoke all on function public.restaurant_order_transition_fulfillment(uuid, text) from public, anon;
grant execute on function public.restaurant_order_transition_fulfillment(uuid, text) to authenticated, service_role;

drop function if exists public.restaurant_accessible_branches();

create function public.restaurant_accessible_branches()
returns table (
  id uuid,
  name text,
  timezone text,
  latitude numeric,
  longitude numeric,
  country text,
  city text
)
language sql
stable
security definer
set search_path = public, internal
as $$
  select b.id, b.name, b.timezone, b.latitude, b.longitude, b.country, b.city
  from public.branches b
  where b.deleted_at is null
    and b.company_id = internal.current_company_id()
    and (
      internal.restaurant_can_access_branch(b.id)
      or (
        internal.restaurant_branch_in_scope(b.id)
        and (
          internal.company_has_permission(b.company_id, 'restaurant.pos.manage')
          or internal.company_has_permission(b.company_id, 'restaurant.tables.view')
          or internal.company_has_permission(b.company_id, 'restaurant.tables.manage')
          or internal.company_has_permission(b.company_id, 'restaurant.kitchen.view')
          or internal.company_has_permission(b.company_id, 'restaurant.kitchen.manage')
          or internal.company_has_permission(b.company_id, 'restaurant.orders.view')
          or internal.company_has_permission(b.company_id, 'restaurant.orders.manage')
          or internal.company_has_permission(b.company_id, 'restaurant.delivery.assign')
          or internal.company_has_permission(b.company_id, 'restaurant.drivers.view')
          or internal.company_has_permission(b.company_id, 'restaurant.reports.view')
        )
      )
    )
  order by b.name;
$$;

revoke all on function public.restaurant_accessible_branches() from public, anon;
grant execute on function public.restaurant_accessible_branches() to authenticated, service_role;
