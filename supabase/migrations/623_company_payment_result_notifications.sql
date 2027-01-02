-- 618 — Notify the dashboard when a restaurant, products, or reservations payment
-- fails, is refunded, or cannot open Paymob checkout. Paid webhooks keep the
-- same one-row-per-user idempotency key from 617.

create or replace function public.company_payment_notify_result(
  p_company_id uuid,
  p_module text,
  p_reference text,
  p_amount numeric,
  p_currency text,
  p_status text,
  p_idempotency_key text
)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'company_payments_forbidden';
  end if;
  perform internal.notify_company_module_payment(
    p_company_id,
    p_module,
    p_reference,
    p_amount,
    p_currency,
    p_status,
    p_idempotency_key
  );
end;
$$;

revoke all on function public.company_payment_notify_result(uuid, text, text, numeric, text, text, text) from public, anon, authenticated;
grant execute on function public.company_payment_notify_result(uuid, text, text, numeric, text, text, text) to service_role;

create or replace function public.company_payment_apply_webhook(
  p_company_id uuid,
  p_provider text,
  p_provider_event_id text,
  p_status text,
  p_amount numeric,
  p_currency text,
  p_attempt_id uuid,
  p_provider_order_ref text,
  p_provider_txn_ref text,
  p_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_attempt public.company_payment_attempts;
  v_event_id text := nullif(btrim(coalesce(p_provider_event_id, '')), '');
  v_reference text;
  v_became_paid boolean := false;
  v_became_failed boolean := false;
  v_became_refunded boolean := false;
  v_notify_status text;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'company_payments_forbidden';
  end if;
  if v_event_id is null then
    raise exception 'invalid_payload';
  end if;
  if exists (
    select 1 from public.company_payment_events e
    where e.provider = p_provider and e.provider_event_id = v_event_id
  ) then
    return jsonb_build_object('applied', false, 'reason', 'duplicate');
  end if;

  select * into v_attempt
  from public.company_payment_attempts a
  where a.company_id = p_company_id
    and a.provider = p_provider
    and (
      (p_attempt_id is not null and a.id = p_attempt_id)
      or (p_provider_order_ref is not null and a.provider_order_ref = p_provider_order_ref)
      or (p_provider_txn_ref is not null and a.provider_txn_ref = p_provider_txn_ref)
    )
  order by a.created_at desc
  limit 1
  for update;
  if v_attempt.id is null then
    return jsonb_build_object('applied', false, 'reason', 'restaurant');
  end if;
  if p_amount is not null and round(p_amount, 2) <> v_attempt.amount then
    raise exception 'amount_mismatch';
  end if;
  if p_currency is not null and upper(btrim(p_currency)) <> btrim(v_attempt.currency) then
    raise exception 'currency_mismatch';
  end if;

  insert into public.company_payment_events (
    company_id, attempt_id, module, provider, provider_event_id, event_type, from_status, to_status, amount, currency, payload
  ) values (
    p_company_id, v_attempt.id, v_attempt.module, p_provider, v_event_id, 'webhook', v_attempt.status, p_status, v_attempt.amount, v_attempt.currency, coalesce(p_payload, '{}'::jsonb)
  );

  if p_status = 'paid' and v_attempt.status not in ('paid', 'refunded', 'partially_refunded') then
    update public.company_payment_attempts
    set status = 'paid', provider_txn_ref = coalesce(nullif(btrim(coalesce(p_provider_txn_ref, '')), ''), provider_txn_ref), paid_at = now(), updated_at = now()
    where id = v_attempt.id;
    if v_attempt.module = 'products' then
      update public.sales_orders set payment_status = 'paid', updated_at = now()
      where id = v_attempt.sales_order_id and company_id = p_company_id;
      select order_number into v_reference from public.sales_orders where id = v_attempt.sales_order_id;
    else
      update public.scheduling_bookings set payment_status = 'paid', updated_at = now()
      where id = v_attempt.booking_id and company_id = p_company_id;
      v_reference := coalesce(v_attempt.booking_id::text, v_attempt.id::text);
    end if;
    v_became_paid := true;
  elsif p_status in ('failed', 'expired', 'cancelled') and v_attempt.status in ('pending', 'processing') then
    update public.company_payment_attempts
    set status = p_status, updated_at = now()
    where id = v_attempt.id;
    if v_attempt.module = 'products' then
      update public.sales_orders set payment_status = 'failed', updated_at = now()
      where id = v_attempt.sales_order_id and company_id = p_company_id and payment_status = 'pending';
      select order_number into v_reference from public.sales_orders where id = v_attempt.sales_order_id;
    else
      v_reference := coalesce(v_attempt.booking_id::text, v_attempt.id::text);
    end if;
    v_became_failed := true;
  elsif p_status in ('refunded', 'partially_refunded') and v_attempt.status in ('paid', 'partially_refunded') then
    update public.company_payment_attempts set status = p_status, updated_at = now() where id = v_attempt.id;
    if v_attempt.module = 'products' then
      update public.sales_orders set payment_status = 'refunded', updated_at = now()
      where id = v_attempt.sales_order_id and company_id = p_company_id;
      select order_number into v_reference from public.sales_orders where id = v_attempt.sales_order_id;
    else
      update public.scheduling_bookings set payment_status = 'refunded', updated_at = now()
      where id = v_attempt.booking_id and company_id = p_company_id;
      v_reference := coalesce(v_attempt.booking_id::text, v_attempt.id::text);
    end if;
    v_became_refunded := true;
  end if;

  v_notify_status := case
    when v_became_paid then 'paid'
    when v_became_failed then 'failed'
    when v_became_refunded then case when p_status = 'partially_refunded' then 'partially_refunded' else 'refunded' end
    else null
  end;
  if v_notify_status is not null then
    perform internal.notify_company_module_payment(
      p_company_id,
      v_attempt.module,
      v_reference,
      v_attempt.amount,
      v_attempt.currency,
      v_notify_status,
      'company-payment:' || v_attempt.id::text || ':' || v_notify_status
    );
  end if;

  return jsonb_build_object('applied', true, 'reason', 'applied', 'attempt_id', v_attempt.id, 'module', v_attempt.module, 'status', p_status);
end;
$$;

create or replace function public.restaurant_payment_apply_webhook(
  p_company_id uuid,
  p_provider text,
  p_provider_event_id text,
  p_status text,
  p_amount numeric,
  p_currency text,
  p_attempt_id uuid default null,
  p_order_id uuid default null,
  p_provider_order_ref text default null,
  p_provider_txn_ref text default null,
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result jsonb;
  v_reference text;
  v_notify_status text;
begin
  v_result := public.restaurant_payment_apply_webhook_core(
    p_company_id, p_provider, p_provider_event_id, p_status, p_amount, p_currency,
    p_attempt_id, p_order_id, p_provider_order_ref, p_provider_txn_ref, p_payload
  );
  if coalesce(v_result->>'reason', '') = 'attempt_not_found' then
    return public.company_payment_apply_webhook(
      p_company_id, p_provider, p_provider_event_id, p_status, p_amount, p_currency,
      p_attempt_id, p_provider_order_ref, p_provider_txn_ref, p_payload
    );
  end if;

  if coalesce(v_result->>'applied', 'false') = 'true'
     and coalesce(v_result->>'reason', '') = 'applied' then
    v_notify_status := case
      when p_status = 'paid' and coalesce(v_result->>'order_payment_status', '') = 'paid' then 'paid'
      when p_status in ('failed', 'expired', 'cancelled') then 'failed'
      when p_status in ('refunded', 'partially_refunded') then p_status
      else null
    end;
    if v_notify_status is not null then
      select coalesce(nullif(btrim(o.order_number), ''), o.id::text)
        into v_reference
      from public.restaurant_orders o
      where o.id = nullif(v_result->>'order_id', '')::uuid;
      perform internal.notify_company_module_payment(
        p_company_id,
        'restaurant',
        v_reference,
        p_amount,
        p_currency,
        v_notify_status,
        'restaurant-payment:' || coalesce(v_result->>'attempt_id', p_provider_event_id) || ':' || v_notify_status
      );
    end if;
  end if;

  return v_result;
end;
$$;

revoke all on function public.company_payment_apply_webhook(uuid, text, text, text, numeric, text, uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.company_payment_apply_webhook(uuid, text, text, text, numeric, text, uuid, text, text, jsonb) to service_role;
revoke all on function public.restaurant_payment_apply_webhook(uuid, text, text, text, numeric, text, uuid, uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.restaurant_payment_apply_webhook(uuid, text, text, text, numeric, text, uuid, uuid, text, text, jsonb) to service_role;
