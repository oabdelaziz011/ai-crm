-- =============================================================================
-- 569 — Keep manual fulfillment changes aligned with order and delivery
-- =============================================================================
-- restaurant_order_transition_fulfillment could mark a delivery out for delivery
-- or delivered without a driver trip, leaving order status and delivery status
-- behind. This replacement rejects those conflicting moves. Payment is unchanged.
-- Existing orders are not rewritten.
-- =============================================================================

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

  if v_next = 'out_for_delivery' then
    perform internal.restaurant_advance_order_status(v_order.id, 'out_for_delivery');
    update public.restaurant_orders
    set delivery_status = 'out_for_delivery'
    where id = v_order.id
      and delivery_status in ('assigned', 'picked_up');
  elsif v_next = 'delivered' and v_order.fulfillment_method is distinct from 'delivery' then
    perform internal.restaurant_advance_order_status(v_order.id, 'completed');
  elsif v_next = 'delivered' and v_order.delivery_status = 'delivered' then
    perform internal.restaurant_advance_order_status(v_order.id, 'completed');
  end if;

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
