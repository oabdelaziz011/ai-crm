-- 617 — Show restaurant, products, and reservations payment results in the dashboard bell.
-- A verified paid webhook writes one in-app notification per company user.
-- Duplicate deliveries keep the same idempotency key and do not create a second row.

create or replace function internal.notify_company_module_payment(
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
declare
  v_module text := lower(btrim(coalesce(p_module, '')));
  v_status text := lower(btrim(coalesce(p_status, '')));
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_title text;
  v_message text;
  v_type text;
begin
  if p_company_id is null or v_key is null then
    return;
  end if;
  if v_module not in ('restaurant', 'products', 'reservations') then
    return;
  end if;
  if v_status not in ('paid', 'failed', 'refunded', 'partially_refunded') then
    return;
  end if;

  v_type := case when v_status = 'paid' then 'success' else 'warning' end;
  v_title := case
    when v_status = 'paid' then 'notifications.events.modulePaymentPaid.title'
    when v_status = 'failed' then 'notifications.events.modulePaymentFailed.title'
    else 'notifications.events.modulePaymentRefunded.title'
  end;
  v_message := jsonb_build_object(
    'messageKey', case
      when v_status = 'paid' then 'notifications.events.modulePaymentPaid.message'
      when v_status = 'failed' then 'notifications.events.modulePaymentFailed.message'
      else 'notifications.events.modulePaymentRefunded.message'
    end,
    'params', jsonb_build_object(
      'module', v_module,
      'reference', coalesce(nullif(btrim(coalesce(p_reference, '')), ''), '—'),
      'amount', trim(to_char(round(coalesce(p_amount, 0), 2), 'FM999999990.00')),
      'currency', upper(btrim(coalesce(p_currency, ''))),
      'status', v_status
    )
  )::text;

  insert into public.notifications (
    company_id, user_id, title, message, type, category, priority, event_type, channel, delivery_status, idempotency_key
  )
  select
    p_company_id,
    recipient.user_id,
    v_title,
    v_message,
    v_type,
    'payment',
    'normal',
    'payment_received',
    'in_app',
    'delivered',
    v_key || ':' || recipient.user_id::text
  from (
    select distinct coalesce(
      case when exists (select 1 from auth.users u where u.id = p.user_id) then p.user_id end,
      case when exists (select 1 from auth.users u where u.id = p.id) then p.id end
    ) as user_id
    from public.profiles p
    where p.company_id = p_company_id
  ) recipient
  where recipient.user_id is not null
  on conflict do nothing;
end;
$$;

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
    end if;
  elsif p_status in ('refunded', 'partially_refunded') and v_attempt.status in ('paid', 'partially_refunded') then
    update public.company_payment_attempts set status = p_status, updated_at = now() where id = v_attempt.id;
    if v_attempt.module = 'products' then
      update public.sales_orders set payment_status = 'refunded', updated_at = now()
      where id = v_attempt.sales_order_id and company_id = p_company_id;
    else
      update public.scheduling_bookings set payment_status = 'refunded', updated_at = now()
      where id = v_attempt.booking_id and company_id = p_company_id;
    end if;
  end if;

  if v_became_paid then
    perform internal.notify_company_module_payment(
      p_company_id,
      v_attempt.module,
      v_reference,
      v_attempt.amount,
      v_attempt.currency,
      'paid',
      'company-payment:' || v_attempt.id::text || ':paid'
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

  if p_status = 'paid'
     and coalesce(v_result->>'applied', 'false') = 'true'
     and coalesce(v_result->>'reason', '') = 'applied'
     and coalesce(v_result->>'order_payment_status', '') = 'paid' then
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
      'paid',
      'restaurant-payment:' || coalesce(v_result->>'attempt_id', p_provider_event_id) || ':paid'
    );
  end if;

  return v_result;
end;
$$;

revoke all on function public.company_payment_apply_webhook(uuid, text, text, text, numeric, text, uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.company_payment_apply_webhook(uuid, text, text, text, numeric, text, uuid, text, text, jsonb) to service_role;
revoke all on function public.restaurant_payment_apply_webhook(uuid, text, text, text, numeric, text, uuid, uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.restaurant_payment_apply_webhook(uuid, text, text, text, numeric, text, uuid, uuid, text, text, jsonb) to service_role;
