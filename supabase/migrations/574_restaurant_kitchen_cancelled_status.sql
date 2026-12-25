-- =============================================================================
-- 574 — Record cancelled kitchen status when a restaurant order is cancelled
-- =============================================================================
-- Kitchen tickets already accept cancelled. Order kitchen_status did not, so a
-- cancelled order kept kitchen_status = new or preparing. New cancellations now
-- set kitchen_status to cancelled. Existing rows, payment, and currency are not
-- rewritten.
-- =============================================================================

alter table public.restaurant_orders
  drop constraint if exists restaurant_orders_kitchen_status_check;
alter table public.restaurant_orders
  add constraint restaurant_orders_kitchen_status_check
  check (kitchen_status in (
    'new', 'preparing', 'ready', 'served', 'out_for_delivery', 'completed', 'cancelled'
  ));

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

  update public.restaurant_orders
  set kitchen_status = 'cancelled'
  where id = new.id
    and kitchen_status is distinct from 'cancelled';

  return null;
end;
$$;

create or replace function internal.restaurant_sync_execution(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_stages constant text[] := array['new', 'preparing', 'ready', 'out_for_delivery', 'served', 'completed'];
  v_kitchen text;
  v_assigned boolean;
begin
  select * into v_order from public.restaurant_orders where id = p_order_id for update;
  if v_order.id is null then
    return;
  end if;

  if v_order.status = 'cancelled' then
    update public.restaurant_orders
    set kitchen_status = 'cancelled'
    where id = p_order_id
      and kitchen_status is distinct from 'cancelled';
    return;
  end if;

  select case
      when bool_or(t.status = 'preparing') then 'preparing'
      else v_stages[min(array_position(v_stages, t.status))]
    end
    into v_kitchen
  from public.restaurant_kitchen_tickets t
  where t.order_id = p_order_id
    and t.status <> 'cancelled';

  if v_kitchen is not null then
    update public.restaurant_orders
    set kitchen_status = v_kitchen
    where id = p_order_id
      and kitchen_status is distinct from v_kitchen;
  end if;

  if v_order.status = 'completed' then
    return;
  end if;

  select exists (
    select 1
    from public.restaurant_delivery_assignments a
    where a.order_id = p_order_id
      and a.status in ('assigned', 'picked_up', 'out_for_delivery', 'delivered')
  ) into v_assigned;

  if v_kitchen = 'preparing' then
    perform internal.restaurant_advance_order_status(p_order_id, 'preparing');
    perform internal.restaurant_advance_fulfillment(p_order_id, 'preparing');
  elsif v_kitchen in ('ready', 'served') then
    perform internal.restaurant_advance_order_status(p_order_id, 'ready');
    perform internal.restaurant_advance_fulfillment(p_order_id, 'preparing');
    if v_order.fulfillment_method is distinct from 'delivery' then
      perform internal.restaurant_advance_fulfillment(p_order_id, 'ready_for_pickup');
    end if;
    if v_kitchen = 'served' then
      perform internal.restaurant_advance_fulfillment(p_order_id, 'delivered');
    end if;
  elsif v_kitchen = 'out_for_delivery' then
    perform internal.restaurant_advance_order_status(p_order_id, 'ready');
    if v_assigned then
      perform internal.restaurant_advance_order_status(p_order_id, 'out_for_delivery');
      perform internal.restaurant_advance_fulfillment(p_order_id, 'out_for_delivery');
    end if;
  elsif v_kitchen = 'completed' then
    if v_order.order_type = 'delivery' then
      if v_order.delivery_status = 'delivered' then
        perform internal.restaurant_advance_order_status(p_order_id, 'completed');
        perform internal.restaurant_advance_fulfillment(p_order_id, 'delivered');
      end if;
    else
      perform internal.restaurant_advance_order_status(p_order_id, 'completed');
      perform internal.restaurant_advance_fulfillment(p_order_id, 'delivered');
    end if;
  end if;
end;
$$;

revoke all on function internal.restaurant_order_kitchen_on_cancel() from public, anon, authenticated;
revoke all on function internal.restaurant_sync_execution(uuid) from public, anon, authenticated;
