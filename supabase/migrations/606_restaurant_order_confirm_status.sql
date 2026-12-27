-- Mark an accepted restaurant order confirmed once payment no longer blocks the kitchen.
-- POS confirmation previously left the order pending, so staff still saw a new
-- unpaid order after the customer had already been told the order was received.
-- Online orders stay pending until payment succeeds. Existing orders are not rewritten.

create or replace function internal.restaurant_order_mark_confirmed(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
begin
  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
  for update;

  if v_order.id is null or v_order.status is distinct from 'pending' then
    return;
  end if;

  if v_order.payment_method = 'online'
     and v_order.total > 0
     and v_order.payment_status is distinct from 'paid' then
    return;
  end if;

  perform internal.restaurant_order_assert_status_transition(v_order.status, 'confirmed');
  update public.restaurant_orders
  set status = 'confirmed'
  where id = v_order.id
    and status = 'pending';
end;
$$;

revoke all on function internal.restaurant_order_mark_confirmed(uuid) from public, anon, authenticated;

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
  perform internal.restaurant_order_mark_confirmed(p_order_id);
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
  perform internal.restaurant_order_mark_confirmed(p_order_id);
end;
$$;

revoke all on function internal.restaurant_order_after_confirm(uuid) from public, anon, authenticated;
revoke all on function internal.restaurant_order_after_paid(uuid) from public, anon, authenticated;
