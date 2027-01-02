-- A completed company refund must update the related order or booking.
-- Local only. Do not apply to production without explicit approval.

create or replace function public.company_payment_refund_complete(
  p_refund_id uuid,
  p_success boolean,
  p_provider_refund_ref text default null,
  p_error text default null
)
returns public.company_payment_refunds
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.company_payment_refunds;
  v_attempt public.company_payment_attempts;
  v_refunded numeric(12,2);
  v_status text;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'company_payments_forbidden';
  end if;
  update public.company_payment_refunds
  set status = case when p_success then 'succeeded' else 'failed' end,
      provider_refund_ref = coalesce(nullif(btrim(coalesce(p_provider_refund_ref, '')), ''), provider_refund_ref),
      last_error = case when p_success then null else left(coalesce(p_error, 'refund_failed'), 200) end,
      updated_at = now()
  where id = p_refund_id
  returning * into v_row;
  if v_row.id is null then
    raise exception 'refund_not_found';
  end if;
  if p_success then
    select * into v_attempt from public.company_payment_attempts where id = v_row.attempt_id;
    select coalesce(sum(amount), 0) into v_refunded
    from public.company_payment_refunds
    where attempt_id = v_attempt.id and status = 'succeeded';
    v_status := case when v_refunded >= v_attempt.amount then 'refunded' else 'partially_refunded' end;
    update public.company_payment_attempts
    set status = v_status,
        updated_at = now()
    where id = v_attempt.id;
    if v_attempt.module = 'products' then
      update public.sales_orders
      set payment_status = 'refunded',
          updated_at = now()
      where id = v_attempt.sales_order_id
        and company_id = v_attempt.company_id
        and payment_status in ('paid', 'refunded');
    elsif v_attempt.module = 'reservations' then
      update public.scheduling_bookings
      set payment_status = 'refunded',
          updated_at = now()
      where id = v_attempt.booking_id
        and company_id = v_attempt.company_id
        and payment_status in ('paid', 'refunded');
    end if;
  end if;
  return v_row;
end;
$$;

revoke all on function public.company_payment_refund_complete(uuid, boolean, text, text) from public, anon, authenticated;
grant execute on function public.company_payment_refund_complete(uuid, boolean, text, text) to service_role;
