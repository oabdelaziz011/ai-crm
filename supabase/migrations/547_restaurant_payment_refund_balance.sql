-- =============================================================================
-- 547 — Restaurant refundable balance for staff refunds
-- =============================================================================
-- The orders screen needs the captured, refunded, and remaining amounts from the
-- same rules restaurant_payment_refund uses. This read does not move money.

create or replace function public.restaurant_payment_refund_balance(p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_captured numeric(12,2);
  v_refunded numeric(12,2);
  v_reserved numeric(12,2);
  v_remaining numeric(12,2);
begin
  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and company_id = internal.current_company_id();
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;

  perform internal.restaurant_assert_branch_permission(
    v_order.branch_id, array['restaurant.payments.manage'], 'restaurant_payments_forbidden'
  );

  v_captured := round(internal.restaurant_payment_captured(v_order), 2);
  select coalesce(sum(amount), 0) into v_refunded
  from public.restaurant_payment_refunds
  where order_id = v_order.id
    and status = 'succeeded';
  select coalesce(sum(amount), 0) into v_reserved
  from public.restaurant_payment_refunds
  where order_id = v_order.id
    and status in ('pending', 'succeeded');
  v_remaining := greatest(v_captured - v_reserved, 0);

  return jsonb_build_object(
    'order_id', v_order.id,
    'currency', v_order.currency,
    'payment_status', v_order.payment_status,
    'captured', v_captured,
    'refunded', round(v_refunded, 2),
    'reserved', round(v_reserved, 2),
    'remaining', v_remaining
  );
end;
$$;

comment on function public.restaurant_payment_refund_balance(uuid) is
  'Captured, previously refunded, and remaining refundable amounts for one order. Staff with restaurant.payments.manage only.';

revoke all on function public.restaurant_payment_refund_balance(uuid) from public, anon;
grant execute on function public.restaurant_payment_refund_balance(uuid) to authenticated, service_role;
