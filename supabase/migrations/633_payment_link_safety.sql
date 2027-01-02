-- 628 - Safe payment-link replacement, late-payment reconciliation, and unknown checkout outcomes.
-- The merchant-account unique key (company_id, provider, mode, country_code) is unchanged.
-- Local only. Do not apply to production without explicit approval.

alter table public.restaurant_payment_attempts
  drop constraint if exists restaurant_payment_attempts_status_check;
alter table public.restaurant_payment_attempts
  add constraint restaurant_payment_attempts_status_check
  check (status in (
    'pending', 'processing', 'paid', 'failed', 'expired',
    'cancelled', 'refunded', 'partially_refunded', 'unknown'
  ));

alter table public.company_payment_attempts
  drop constraint if exists company_payment_attempts_status_check;
alter table public.company_payment_attempts
  add constraint company_payment_attempts_status_check
  check (status in (
    'pending', 'processing', 'paid', 'failed', 'expired',
    'cancelled', 'refunded', 'partially_refunded', 'unknown'
  ));

alter table public.restaurant_payment_attempts
  add column if not exists late_payment boolean not null default false,
  add column if not exists reconciliation_required boolean not null default false,
  add column if not exists checkout_outcome text;

alter table public.company_payment_attempts
  add column if not exists late_payment boolean not null default false,
  add column if not exists reconciliation_required boolean not null default false,
  add column if not exists checkout_outcome text;

alter table public.restaurant_payment_attempts
  drop constraint if exists restaurant_payment_attempts_checkout_outcome_check;
alter table public.restaurant_payment_attempts
  add constraint restaurant_payment_attempts_checkout_outcome_check
  check (checkout_outcome is null or checkout_outcome in ('confirmed', 'unknown', 'none'));

alter table public.company_payment_attempts
  drop constraint if exists company_payment_attempts_checkout_outcome_check;
alter table public.company_payment_attempts
  add constraint company_payment_attempts_checkout_outcome_check
  check (checkout_outcome is null or checkout_outcome in ('confirmed', 'unknown', 'none'));

alter table public.restaurant_orders
  add column if not exists payment_reconciliation_required boolean not null default false;
alter table public.sales_orders
  add column if not exists payment_reconciliation_required boolean not null default false;
alter table public.scheduling_bookings
  add column if not exists payment_reconciliation_required boolean not null default false;

create or replace function public.payment_attempt_set_checkout_state(
  p_company_id uuid,
  p_attempt_id uuid,
  p_scope text,
  p_status text,
  p_checkout_outcome text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_scope text := lower(btrim(coalesce(p_scope, '')));
  v_status text := lower(btrim(coalesce(p_status, '')));
  v_outcome text := nullif(lower(btrim(coalesce(p_checkout_outcome, ''))), '');
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'company_payments_forbidden';
  end if;
  if v_status not in ('unknown', 'cancelled', 'failed', 'expired') then
    raise exception 'invalid_payment_status';
  end if;
  if v_outcome is not null and v_outcome not in ('confirmed', 'unknown', 'none') then
    raise exception 'invalid_payment_status';
  end if;

  if v_scope = 'restaurant' then
    update public.restaurant_payment_attempts
    set status = v_status,
        checkout_outcome = coalesce(v_outcome, checkout_outcome),
        updated_at = now()
    where id = p_attempt_id
      and company_id = p_company_id
      and status in ('pending', 'processing', 'unknown');
    if not found then
      raise exception 'attempt_not_open';
    end if;
  elsif v_scope = 'company' then
    update public.company_payment_attempts
    set status = v_status,
        checkout_outcome = coalesce(v_outcome, checkout_outcome),
        updated_at = now()
    where id = p_attempt_id
      and company_id = p_company_id
      and status in ('pending', 'processing', 'unknown');
    if not found then
      raise exception 'attempt_not_open';
    end if;
  else
    raise exception 'invalid_payment_module';
  end if;

  return jsonb_build_object('attempt_id', p_attempt_id, 'status', v_status, 'checkout_outcome', v_outcome);
end;
$$;

create or replace function public.payment_reconciliation_resolve(
  p_company_id uuid,
  p_module text,
  p_target_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_module text := lower(btrim(coalesce(p_module, '')));
begin
  if auth.role() is distinct from 'service_role'
     and not (
       internal.current_company_id() = p_company_id
       and (
         internal.company_has_permission(p_company_id, 'settings.edit')
         or internal.company_has_permission(p_company_id, 'restaurant.payments.manage')
         or internal.super_admin_cross_company()
       )
     ) then
    raise exception 'company_payments_forbidden';
  end if;

  if v_module = 'restaurant' then
    update public.restaurant_orders
    set payment_reconciliation_required = false
    where id = p_target_id and company_id = p_company_id
      and payment_status in ('paid', 'refunded', 'partially_refunded');
    update public.restaurant_payment_attempts
    set reconciliation_required = false
    where order_id = p_target_id and company_id = p_company_id;
  elsif v_module = 'products' then
    update public.sales_orders
    set payment_reconciliation_required = false
    where id = p_target_id and company_id = p_company_id
      and payment_status in ('paid', 'refunded');
    update public.company_payment_attempts
    set reconciliation_required = false
    where sales_order_id = p_target_id and company_id = p_company_id;
  elsif v_module = 'reservations' then
    update public.scheduling_bookings
    set payment_reconciliation_required = false
    where id = p_target_id and company_id = p_company_id
      and payment_status in ('paid', 'refunded');
    update public.company_payment_attempts
    set reconciliation_required = false
    where booking_id = p_target_id and company_id = p_company_id;
  else
    raise exception 'invalid_payment_module';
  end if;

  return jsonb_build_object('resolved', true, 'module', v_module, 'target_id', p_target_id);
end;
$$;

create or replace function public.restaurant_payment_apply_webhook_core(
  p_company_id uuid,
  p_provider text,
  p_provider_event_id text,
  p_status text,
  p_amount numeric default null,
  p_currency text default null,
  p_attempt_id uuid default null,
  p_order_id uuid default null,
  p_provider_order_ref text default null,
  p_provider_txn_ref text default null,
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'internal'
as $$
declare
  v_provider text := lower(btrim(coalesce(p_provider, '')));
  v_event text := nullif(btrim(coalesce(p_provider_event_id, '')), '');
  v_status text := lower(btrim(coalesce(p_status, '')));
  v_txn text := nullif(btrim(coalesce(p_provider_txn_ref, '')), '');
  v_order_ref text := nullif(btrim(coalesce(p_provider_order_ref, '')), '');
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_attempt public.restaurant_payment_attempts;
  v_order public.restaurant_orders;
  v_refund public.restaurant_payment_refunds;
  v_reject text;
  v_reason text := 'applied';
  v_applied boolean := true;
  v_attempt_to text;
  v_refunded numeric;
  v_late boolean := false;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'restaurant_payments_forbidden';
  end if;
  if v_provider not in ('paymob', 'sandbox', 'stripe') then
    raise exception 'invalid_provider';
  end if;
  if v_event is null then
    raise exception 'provider_event_id_required';
  end if;
  if v_status not in ('processing', 'paid', 'failed', 'expired', 'cancelled', 'refunded', 'partially_refunded') then
    raise exception 'invalid_payment_status';
  end if;
  if p_attempt_id is null and v_order_ref is null then
    raise exception 'attempt_reference_required';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('restaurant_payment_event:' || v_provider || ':' || v_event, 0));
  if exists (
    select 1 from public.restaurant_payment_events e
    where e.provider = v_provider and e.provider_event_id = v_event
  ) then
    return jsonb_build_object('applied', false, 'reason', 'duplicate_event');
  end if;

  select * into v_attempt
  from public.restaurant_payment_attempts a
  where a.provider = v_provider
    and a.company_id = p_company_id
    and (
      (p_attempt_id is not null and a.id = p_attempt_id)
      or (p_attempt_id is null and a.provider_order_ref = v_order_ref)
    );

  if v_attempt.id is null then
    v_reject := 'attempt_not_found';
  else
    select * into v_order from public.restaurant_orders where id = v_attempt.order_id for update;
    select * into v_attempt from public.restaurant_payment_attempts where id = v_attempt.id for update;

    if p_order_id is not null and p_order_id <> v_attempt.order_id then
      v_reject := 'order_mismatch';
    elsif v_order_ref is not null and v_attempt.provider_order_ref is not null
          and v_order_ref <> v_attempt.provider_order_ref then
      v_reject := 'provider_order_mismatch';
    elsif p_currency is not null and upper(btrim(p_currency)) <> btrim(v_attempt.currency) then
      v_reject := 'currency_mismatch';
    elsif v_status in ('paid', 'refunded', 'partially_refunded')
          and (p_amount is null or p_currency is null or v_txn is null) then
      v_reject := 'missing_amount_currency_or_txn';
    elsif v_status = 'paid' and round(p_amount, 2) <> v_attempt.amount then
      v_reject := 'amount_mismatch';
    elsif v_status = 'paid' and exists (
      select 1 from public.restaurant_payment_attempts o
      where o.provider = v_provider and o.company_id = p_company_id
        and o.provider_txn_ref = v_txn and o.id <> v_attempt.id
    ) then
      v_reject := 'txn_reused';
    elsif v_status = 'paid' and v_attempt.provider_txn_ref is not null
          and v_attempt.status in ('paid', 'partially_refunded', 'refunded')
          and v_attempt.provider_txn_ref <> v_txn then
      v_reject := 'txn_mismatch';
    end if;
  end if;

  if v_reject is not null then
    insert into public.restaurant_payment_events (
      company_id, order_id, attempt_id, provider, event_type, to_status, amount, payload
    )
    select p_company_id, v_order.id, v_attempt.id, v_provider, 'webhook_rejected', v_status, round(p_amount, 2),
           v_payload || jsonb_build_object('reason', v_reject, 'provider_event_id', v_event)
    where exists (select 1 from public.companies c where c.id = p_company_id);
    return jsonb_build_object('applied', false, 'reason', v_reject);
  end if;

  v_attempt_to := v_attempt.status;

  if v_status = 'paid' then
    if v_attempt.status in ('paid', 'partially_refunded', 'refunded') then
      v_applied := false;
      v_reason := 'already_paid';
    else
      v_late := v_attempt.status in ('expired', 'cancelled', 'unknown', 'failed')
        or v_attempt.expires_at <= now()
        or v_order.status in ('cancelled', 'completed');
      update public.restaurant_payment_attempts
      set status = 'paid', paid_at = now(), provider_txn_ref = v_txn,
          provider_order_ref = coalesce(provider_order_ref, v_order_ref),
          late_payment = v_late,
          reconciliation_required = v_late,
          checkout_outcome = 'confirmed'
      where id = v_attempt.id;
      v_attempt_to := 'paid';
      if v_order.payment_status in ('unpaid', 'cod_pending', 'pending', 'processing', 'failed', 'expired', 'cancelled') then
        v_order := internal.restaurant_payment_apply(v_order.id, 'paid', 'online');
        if v_late or v_order.status in ('cancelled', 'completed') then
          update public.restaurant_orders
          set payment_reconciliation_required = true
          where id = v_order.id;
          v_reason := case when v_order.status = 'cancelled' then 'paid_on_cancelled_order' else 'late_payment' end;
        else
          perform internal.restaurant_order_after_paid(v_order.id);
        end if;
      else
        v_reason := 'duplicate_capture';
        update public.restaurant_payment_attempts
        set reconciliation_required = true, late_payment = true
        where id = v_attempt.id;
        update public.restaurant_orders
        set payment_reconciliation_required = true
        where id = v_order.id;
      end if;
    end if;

  elsif v_status in ('processing', 'failed', 'expired', 'cancelled') then
    if v_attempt.status not in ('pending', 'processing', 'unknown') or v_status = v_attempt.status then
      v_applied := false;
      v_reason := 'stale_event';
    else
      update public.restaurant_payment_attempts
      set status = v_status,
          provider_txn_ref = coalesce(provider_txn_ref, case when v_status = 'processing' then v_txn end)
      where id = v_attempt.id;
      v_attempt_to := v_status;
      if v_order.status <> 'cancelled'
         and v_order.payment_status in ('unpaid', 'pending', 'processing', 'failed', 'expired', 'cancelled')
         and v_order.payment_status <> v_status
         and not exists (
           select 1 from public.restaurant_payment_attempts o
           where o.order_id = v_order.id and o.id <> v_attempt.id
             and o.status in ('pending', 'processing', 'unknown')
         ) then
        v_order := internal.restaurant_payment_apply(v_order.id, v_status);
      end if;
    end if;

  else
    if v_attempt.status not in ('paid', 'partially_refunded') then
      v_applied := false;
      v_reason := 'attempt_not_captured';
    elsif exists (
      select 1 from public.restaurant_payment_refunds f
      where f.attempt_id = v_attempt.id and f.provider_refund_ref = v_txn and f.status = 'succeeded'
    ) then
      v_applied := false;
      v_reason := 'refund_already_recorded';
    else
      select * into v_refund
      from public.restaurant_payment_refunds f
      where f.attempt_id = v_attempt.id
        and f.status = 'pending'
        and f.amount = round(p_amount, 2)
      order by f.created_at
      limit 1
      for update;
      if v_refund.id is not null then
        update public.restaurant_payment_refunds
        set status = 'succeeded', provider_refund_ref = v_txn
        where id = v_refund.id;
      else
        select coalesce(sum(amount), 0) into v_refunded
        from public.restaurant_payment_refunds
        where attempt_id = v_attempt.id and status in ('pending', 'succeeded');
        if round(p_amount, 2) <= 0 or round(p_amount, 2) > v_attempt.amount - v_refunded then
          v_applied := false;
          v_reason := 'refund_exceeds_captured';
        else
          insert into public.restaurant_payment_refunds (
            company_id, order_id, attempt_id, method, status, amount, currency, reason, provider_refund_ref
          ) values (
            p_company_id, v_order.id, v_attempt.id, 'online', 'succeeded', round(p_amount, 2),
            v_attempt.currency, 'provider_initiated', v_txn
          );
        end if;
      end if;
      if v_applied then
        perform internal.restaurant_payment_recompute(v_order.id);
        select status into v_attempt_to from public.restaurant_payment_attempts where id = v_attempt.id;
        select * into v_order from public.restaurant_orders where id = v_order.id;
      end if;
    end if;
  end if;

  insert into public.restaurant_payment_events (
    company_id, order_id, attempt_id, provider, provider_event_id, event_type,
    from_status, to_status, amount, currency, payload
  ) values (
    p_company_id, v_order.id, v_attempt.id, v_provider, v_event, 'webhook_' || v_reason,
    v_attempt.status, v_attempt_to, round(p_amount, 2), v_attempt.currency, v_payload
  );

  return jsonb_build_object(
    'applied', v_applied,
    'reason', v_reason,
    'attempt_id', v_attempt.id,
    'order_id', v_order.id,
    'attempt_status', v_attempt_to,
    'order_payment_status', v_order.payment_status,
    'late_payment', v_late,
    'reconciliation_required', v_late or v_reason = 'duplicate_capture'
  );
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
set search_path to 'public'
as $$
declare
  v_attempt public.company_payment_attempts;
  v_event_id text := nullif(btrim(coalesce(p_provider_event_id, '')), '');
  v_reference text;
  v_became_paid boolean := false;
  v_became_failed boolean := false;
  v_became_refunded boolean := false;
  v_notify_status text;
  v_account_id uuid;
  v_late boolean := false;
  v_order_status text;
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

  begin
    v_account_id := nullif(p_payload->>'account_id', '')::uuid;
  exception
    when others then
      v_account_id := null;
  end;

  select * into v_attempt
  from public.company_payment_attempts a
  where a.company_id = p_company_id
    and a.provider = p_provider
    and (v_account_id is null or a.account_id = v_account_id)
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

  if p_status = 'paid' and v_attempt.status in ('paid', 'refunded', 'partially_refunded') then
    return jsonb_build_object(
      'applied', false,
      'reason', 'already_paid',
      'attempt_id', v_attempt.id,
      'module', v_attempt.module,
      'status', v_attempt.status,
      'late_payment', v_attempt.late_payment,
      'reconciliation_required', v_attempt.reconciliation_required
    );
  end if;

  if p_status = 'paid' and v_attempt.status not in ('paid', 'refunded', 'partially_refunded') then
    v_late := v_attempt.status in ('expired', 'cancelled', 'unknown', 'failed') or v_attempt.expires_at <= now();
    if v_attempt.module = 'products' then
      select status into v_order_status from public.sales_orders
      where id = v_attempt.sales_order_id and company_id = p_company_id;
      v_late := v_late or v_order_status in ('cancelled', 'delivered');
    else
      select status into v_order_status from public.scheduling_bookings
      where id = v_attempt.booking_id and company_id = p_company_id;
      v_late := v_late or v_order_status in ('cancelled', 'completed', 'no_show');
    end if;
    update public.company_payment_attempts
    set status = 'paid',
        provider_txn_ref = coalesce(nullif(btrim(coalesce(p_provider_txn_ref, '')), ''), provider_txn_ref),
        paid_at = now(),
        updated_at = now(),
        late_payment = v_late,
        reconciliation_required = v_late,
        checkout_outcome = 'confirmed'
    where id = v_attempt.id;
    if v_attempt.module = 'products' then
      update public.sales_orders
      set payment_status = 'paid',
          payment_reconciliation_required = v_late,
          updated_at = now()
      where id = v_attempt.sales_order_id and company_id = p_company_id;
      select order_number into v_reference from public.sales_orders where id = v_attempt.sales_order_id;
    else
      update public.scheduling_bookings
      set payment_status = 'paid',
          payment_reconciliation_required = v_late,
          updated_at = now()
      where id = v_attempt.booking_id and company_id = p_company_id;
      v_reference := coalesce(v_attempt.booking_id::text, v_attempt.id::text);
    end if;
    v_became_paid := true;
  elsif p_status in ('failed', 'expired', 'cancelled') and v_attempt.status in ('pending', 'processing', 'unknown') then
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

  return jsonb_build_object(
    'applied', true,
    'reason', case when v_late then 'late_payment' else 'applied' end,
    'attempt_id', v_attempt.id,
    'module', v_attempt.module,
    'status', p_status,
    'late_payment', v_late,
    'reconciliation_required', v_late
  );
end;
$$;

-- Keep attempt creation from opening a second payable session while a checkout outcome is unknown.
create or replace function internal.payment_attempt_has_unknown(p_company_id uuid, p_order_id uuid, p_scope text)
returns boolean
language sql
stable
as $$
  select case
    when p_scope = 'restaurant' then exists (
      select 1 from public.restaurant_payment_attempts
      where company_id = p_company_id and order_id = p_order_id and status = 'unknown'
    )
    else exists (
      select 1 from public.company_payment_attempts
      where company_id = p_company_id
        and (sales_order_id = p_order_id or booking_id = p_order_id)
        and status = 'unknown'
    )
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
set search_path to 'public'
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
     and coalesce(v_result->>'reason', '') in ('applied', 'late_payment', 'paid_on_cancelled_order') then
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

create or replace function public.company_payment_attempt_create(
  p_company_id uuid,
  p_module text,
  p_target_id uuid,
  p_idempotency_key text,
  p_expires_minutes integer default 30,
  p_account_id uuid default null
)
returns public.company_payment_attempts
language plpgsql
security definer
set search_path to 'public', 'internal'
as $$
declare
  v_account public.company_payment_accounts;
  v_row public.company_payment_attempts;
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_amount numeric(12,2);
  v_currency text;
  v_branch uuid;
  v_route jsonb;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'company_payments_forbidden';
  end if;
  if v_key is null or char_length(v_key) > 200 then
    raise exception 'invalid_idempotency_key';
  end if;
  select * into v_row from public.company_payment_attempts
  where company_id = p_company_id and idempotency_key = v_key;
  if v_row.id is not null then
    return v_row;
  end if;
  if not internal.company_payment_module_enabled(p_company_id, p_module) then
    raise exception 'payment_unavailable';
  end if;

  if p_module = 'products' then
    select o.total_amount, upper(btrim(o.currency))
      into v_amount, v_currency
    from public.sales_orders o
    where o.id = p_target_id and o.company_id = p_company_id and o.payment_method = 'online'
    for update;
  elsif p_module = 'reservations' then
    select round(coalesce(b.amount_cents, 0)::numeric / 100, 2), internal.normalize_currency_code(b.currency), b.branch_id
      into v_amount, v_currency, v_branch
    from public.scheduling_bookings b
    where b.id = p_target_id and b.company_id = p_company_id and b.deleted_at is null
    for update;
  else
    raise exception 'invalid_payment_module';
  end if;
  if v_amount is null or v_amount <= 0 then
    raise exception 'nothing_to_pay';
  end if;
  if v_currency is null or v_currency !~ '^[A-Z]{3}$' then
    raise exception 'currency_mismatch';
  end if;
  if exists (
    select 1 from public.company_payment_attempts
    where company_id = p_company_id
      and status = 'unknown'
      and (
        (p_module = 'products' and sales_order_id = p_target_id)
        or (p_module = 'reservations' and booking_id = p_target_id)
      )
  ) then
    raise exception 'checkout_outcome_unknown';
  end if;

  if p_account_id is not null then
    select * into v_account
    from public.company_payment_accounts
    where id = p_account_id and company_id = p_company_id;
  else
    v_route := public.company_payment_route(p_company_id, v_currency);
    if coalesce((v_route->>'eligible')::boolean, false) then
      select * into v_account
      from public.company_payment_accounts
      where id = (v_route->>'account_id')::uuid and company_id = p_company_id;
    else
      raise exception 'currency_unsupported';
    end if;
  end if;
  if v_account.id is null or v_account.connection_status <> 'verified' then
    raise exception 'payment_unavailable';
  end if;
  if not internal.company_payment_account_eligible(
    v_account,
    v_currency,
    internal.company_payment_company_country(p_company_id)
  ) then
    raise exception 'currency_unsupported';
  end if;

  update public.company_payment_attempts
  set status = case when expires_at <= now() then 'expired' else 'cancelled' end,
      updated_at = now()
  where company_id = p_company_id
    and status in ('pending', 'processing')
    and (
      (p_module = 'products' and sales_order_id = p_target_id)
      or (p_module = 'reservations' and booking_id = p_target_id)
    );

  insert into public.company_payment_attempts (
    company_id, branch_id, module, sales_order_id, booking_id, account_id, provider, status,
    amount, currency, idempotency_key, expires_at
  ) values (
    p_company_id, v_branch, p_module,
    case when p_module = 'products' then p_target_id end,
    case when p_module = 'reservations' then p_target_id end,
    v_account.id, v_account.provider, 'pending', v_amount, v_currency, v_key,
    now() + make_interval(mins => least(greatest(coalesce(p_expires_minutes, 30), 5), 1440))
  ) returning * into v_row;

  if p_module = 'reservations' then
    update public.scheduling_bookings
    set payment_status = 'pending', updated_at = now()
    where id = p_target_id and company_id = p_company_id and payment_status in ('pending', 'partial');
  end if;
  return v_row;
end;
$$;

create or replace function public.restaurant_payment_attempt_create(
  p_company_id uuid,
  p_order_id uuid,
  p_idempotency_key text,
  p_currency text default null,
  p_expires_minutes integer default 30,
  p_account_id uuid default null
)
returns public.restaurant_payment_attempts
language plpgsql
security definer
set search_path to 'public', 'internal'
as $$
declare
  v_order public.restaurant_orders;
  v_account public.restaurant_merchant_payment_accounts;
  v_company public.company_payment_accounts;
  v_row public.restaurant_payment_attempts;
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_route jsonb;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'restaurant_payments_forbidden';
  end if;
  if v_key is null or char_length(v_key) > 200 then
    raise exception 'invalid_idempotency_key';
  end if;

  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and company_id = p_company_id
  for update;
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;

  select * into v_row
  from public.restaurant_payment_attempts
  where company_id = p_company_id
    and idempotency_key = v_key;
  if v_row.id is not null then
    if v_row.order_id <> v_order.id then
      raise exception 'idempotency_key_reused';
    end if;
    return v_row;
  end if;

  if v_order.status = 'cancelled' then
    raise exception 'order_cancelled';
  end if;
  if v_order.payment_method <> 'online' then
    raise exception 'order_not_online_payment';
  end if;
  if v_order.payment_status in ('paid', 'refunded', 'partially_refunded') then
    raise exception 'order_already_paid';
  end if;
  if v_order.total <= 0 then
    raise exception 'nothing_to_pay';
  end if;
  if p_currency is not null and upper(btrim(p_currency)) <> btrim(v_order.currency) then
    raise exception 'currency_mismatch';
  end if;
  if exists (
    select 1 from public.restaurant_payment_attempts
    where order_id = v_order.id and company_id = p_company_id and status = 'unknown'
  ) then
    raise exception 'checkout_outcome_unknown';
  end if;

  if p_account_id is not null then
    select * into v_account
    from public.restaurant_merchant_payment_accounts
    where id = p_account_id and company_id = p_company_id;
  else
    v_route := public.company_payment_route(p_company_id, btrim(v_order.currency));
    if coalesce((v_route->>'eligible')::boolean, false) then
      select * into v_account
      from public.restaurant_merchant_payment_accounts
      where id = (v_route->>'account_id')::uuid and company_id = p_company_id;
    else
      raise exception 'currency_unsupported';
    end if;
  end if;
  if v_account.id is null or v_account.connection_status <> 'verified' then
    raise exception 'payment_unavailable';
  end if;
  select * into v_company from public.company_payment_accounts where id = v_account.id;
  if v_company.id is not null and v_company.company_id is distinct from p_company_id then
    raise exception 'payment_unavailable';
  end if;

  update public.restaurant_payment_attempts
  set status = case when expires_at <= now() then 'expired' else 'cancelled' end
  where order_id = v_order.id
    and status in ('pending', 'processing');

  insert into public.restaurant_payment_attempts (
    company_id, branch_id, order_id, account_id, provider, status,
    amount, currency, idempotency_key, expires_at
  ) values (
    p_company_id, v_order.branch_id, v_order.id, v_account.id, v_account.provider, 'pending',
    v_order.total, v_order.currency, v_key,
    now() + make_interval(mins => least(greatest(coalesce(p_expires_minutes, 30), 5), 1440))
  )
  returning * into v_row;

  if v_order.payment_status <> 'pending' then
    perform internal.restaurant_payment_apply(v_order.id, 'pending');
  end if;

  insert into public.restaurant_payment_events (
    company_id, order_id, attempt_id, provider, event_type, from_status, to_status, amount, currency
  ) values (
    p_company_id, v_order.id, v_row.id, v_row.provider, 'attempt_created',
    v_order.payment_status, 'pending', v_row.amount, v_row.currency
  );
  return v_row;
end;
$$;

create or replace function public.company_payment_links_list()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'settings.edit')
     and not internal.company_has_permission(v_company_id, 'restaurant.payments.view')
     and not internal.company_has_permission(v_company_id, 'restaurant.payments.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'company_payments_forbidden';
  end if;

  return coalesce((
    select jsonb_agg(link order by created_at desc)
    from (
      select jsonb_build_object(
        'id', a.id,
        'module', 'restaurant',
        'order_id', a.order_id,
        'customer', nullif(btrim(coalesce(o.guest_contact->>'name', '')), ''),
        'amount', a.amount,
        'currency', btrim(a.currency),
        'provider', a.provider,
        'account_id', a.account_id,
        'checkout_url', a.checkout_url,
        'created_at', a.created_at,
        'expires_at', a.expires_at,
        'status', case
          when a.status in ('pending', 'processing') and a.expires_at <= now() then 'expired'
          when a.status = 'processing' then 'pending'
          when a.status = 'partially_refunded' then 'refunded'
          else a.status
        end,
        'provider_order_ref', a.provider_order_ref,
        'provider_txn_ref', a.provider_txn_ref,
        'late_payment', a.late_payment,
        'reconciliation_required', a.reconciliation_required,
        'checkout_outcome', a.checkout_outcome
      ) as link,
      a.created_at
      from public.restaurant_payment_attempts a
      join public.restaurant_orders o on o.id = a.order_id and o.company_id = a.company_id
      where a.company_id = v_company_id

      union all

      select jsonb_build_object(
        'id', a.id,
        'module', a.module,
        'order_id', coalesce(a.sales_order_id, a.booking_id),
        'customer', case
          when a.module = 'products' then nullif(btrim(coalesce(so.customer_name, '')), '')
          else nullif(btrim(coalesce(cu.name, '')), '')
        end,
        'amount', a.amount,
        'currency', btrim(a.currency),
        'provider', a.provider,
        'account_id', a.account_id,
        'checkout_url', a.checkout_url,
        'created_at', a.created_at,
        'expires_at', a.expires_at,
        'status', case
          when a.status in ('pending', 'processing') and a.expires_at <= now() then 'expired'
          when a.status = 'processing' then 'pending'
          when a.status = 'partially_refunded' then 'refunded'
          else a.status
        end,
        'provider_order_ref', a.provider_order_ref,
        'provider_txn_ref', a.provider_txn_ref,
        'late_payment', a.late_payment,
        'reconciliation_required', a.reconciliation_required,
        'checkout_outcome', a.checkout_outcome
      ) as link,
      a.created_at
      from public.company_payment_attempts a
      left join public.sales_orders so
        on so.id = a.sales_order_id and so.company_id = a.company_id
      left join public.scheduling_bookings bk
        on bk.id = a.booking_id and bk.company_id = a.company_id
      left join public.customers cu
        on cu.id = bk.customer_id and cu.company_id = a.company_id
      where a.company_id = v_company_id
    ) links
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.payment_attempt_set_checkout_state(uuid, uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.payment_reconciliation_resolve(uuid, text, uuid) from public, anon;
revoke all on function public.company_payment_links_list() from public, anon;
grant execute on function public.payment_attempt_set_checkout_state(uuid, uuid, text, text, text) to service_role;
grant execute on function public.payment_reconciliation_resolve(uuid, text, uuid) to authenticated, service_role;
grant execute on function public.company_payment_links_list() to authenticated, service_role;
grant execute on function public.company_payment_attempt_create(uuid, text, uuid, text, integer, uuid) to service_role;
grant execute on function public.restaurant_payment_attempt_create(uuid, uuid, text, text, integer, uuid) to service_role;
