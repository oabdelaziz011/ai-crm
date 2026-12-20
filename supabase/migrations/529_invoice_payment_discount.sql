-- Payment-time invoice discount, without changing catalog package prices.
-- Renewal and manual settlement accept a one-invoice discount.

create or replace function public._billing_invoice_discount_v1(
  p_base numeric,
  p_discount_amount numeric,
  p_discount_percent numeric
)
returns numeric
language plpgsql
immutable
as $$
declare
  v_amount numeric := coalesce(p_discount_amount, 0);
  v_percent numeric := p_discount_percent;
  v_discount numeric;
begin
  if p_base is null or p_base <= 0 then
    raise exception 'Payable amount is missing';
  end if;
  if v_amount < 0 then
    raise exception 'Discount cannot be negative';
  end if;
  if v_percent is not null and (v_percent < 0 or v_percent > 100) then
    raise exception 'Discount percent must be between 0 and 100';
  end if;
  if v_amount > 0 and v_percent is not null and v_percent > 0 then
    raise exception 'Use either a discount amount or a discount percent';
  end if;
  if v_percent is not null and v_percent > 0 then
    v_discount := round(p_base * v_percent / 100.0, 2);
  else
    v_discount := round(v_amount, 2);
  end if;
  if v_discount > p_base then
    raise exception 'Discount cannot exceed the amount due';
  end if;
  return v_discount;
end;
$$;

revoke all on function public._billing_invoice_discount_v1(numeric, numeric, numeric) from public, anon, authenticated;

drop function if exists public.renew_company_subscription_v1(uuid, uuid, text, numeric, text, text);
drop function if exists public.renew_subscription_from_payment(uuid, numeric, text, text, text, text, jsonb, text, text, text, uuid, boolean);

create or replace function public.renew_company_subscription_v1(
  p_company_id uuid,
  p_plan_id uuid,
  p_billing_cycle text,
  p_amount numeric default null,
  p_payment_method_code text default 'manual',
  p_idempotency_key text default null,
  p_discount_amount numeric default 0,
  p_discount_percent numeric default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company public.companies%rowtype;
  v_sub public.company_subscriptions%rowtype;
  v_plan public.plans%rowtype;
  v_previous_plan public.plans%rowtype;
  v_quote jsonb;
  v_cycle text := lower(trim(coalesce(p_billing_cycle, '')));
  v_payable numeric;
  v_subtotal numeric;
  v_tax_rate numeric;
  v_tax_amount numeric;
  v_total numeric;
  v_currency text;
  v_immediate boolean;
  v_period_start timestamptz;
  v_period_end timestamptz;
  v_now timestamptz := now();
  v_method_id uuid;
  v_method_label text;
  v_provider text;
  v_payment_id uuid;
  v_invoice_id uuid;
  v_receipt_id uuid;
  v_invoice_number text;
  v_receipt_number text;
  v_existing uuid;
  v_key text := nullif(trim(p_idempotency_key), '');
  v_previous_status text;
  v_discount numeric;
  v_agreed numeric;
  v_payment_discount numeric;
  v_line jsonb;
begin
  if auth.role() <> 'authenticated' and auth.role() <> 'service_role' then
    raise exception 'Authentication required';
  end if;
  if auth.role() <> 'service_role' and not public.can_record_billing_payment() then
    raise exception 'Insufficient permissions to record subscription payment';
  end if;
  if auth.role() <> 'service_role' and not public.can_view_billing_company(p_company_id) then
    raise exception 'Cannot record payment for this company';
  end if;
  if p_company_id is null or p_plan_id is null then
    raise exception 'company_id and plan_id are required';
  end if;
  if v_cycle not in ('monthly', 'yearly') then
    raise exception 'Invalid billing cycle';
  end if;

  if v_key is not null then
    select bp.id into v_existing
    from public.billing_payments bp
    where bp.company_id = p_company_id
      and trim(bp.idempotency_key) = v_key
      and bp.status = 'succeeded'
    limit 1;
    if v_existing is not null then
      return public._billing_payment_settlement_result_v1(v_existing) || jsonb_build_object('idempotent_replay', true);
    end if;
  end if;

  perform public.apply_due_scheduled_company_packages_v1(20);

  select * into v_company from public.companies where id = p_company_id for update;
  if not found then
    raise exception 'company_not_found';
  end if;
  if coalesce(v_company.approval_status, 'approved') <> 'approved' then
    raise exception 'Company must be approved before renewal';
  end if;

  select * into v_plan from public.plans where id = p_plan_id and is_active = true;
  if not found then
    raise exception 'Package not found or inactive';
  end if;

  select * into v_sub from public.company_subscriptions where company_id = p_company_id for update;
  if not found then
    insert into public.company_subscriptions (
      company_id, plan_id, status, billing_cycle, auto_renewal
    ) values (
      p_company_id, p_plan_id, 'expired', v_cycle, true
    )
    returning * into v_sub;
  end if;

  if v_sub.status = 'canceled' then
    raise exception 'Cannot renew a canceled subscription';
  end if;

  v_previous_status := v_sub.status;
  if v_sub.plan_id is not null then
    select * into v_previous_plan from public.plans where id = v_sub.plan_id;
  end if;

  v_quote := public._company_renewal_quote_v1(p_company_id, p_plan_id, v_cycle);
  v_payable := nullif(v_quote->>'payable_amount', '')::numeric;
  v_currency := v_quote->>'currency';
  v_tax_rate := coalesce((v_quote->>'tax_rate')::numeric, 0);
  v_discount := coalesce((v_quote->>'discount_amount')::numeric, 0);

  if coalesce((v_quote->>'requires_agreed_amount')::boolean, false) then
    if p_amount is null or p_amount <= 0 then
      raise exception 'Agreed amount is required';
    end if;
    v_subtotal := round(p_amount, 2);
  else
    if v_payable is null or v_payable <= 0 then
      raise exception 'Payable amount is missing';
    end if;
    if p_amount is not null and abs(p_amount - v_payable) > 0.009 then
      raise exception 'Amount mismatch: expected %, got %', v_payable, p_amount;
    end if;
    v_subtotal := v_payable;
  end if;

  v_agreed := v_subtotal;
  v_payment_discount := public._billing_invoice_discount_v1(v_agreed, p_discount_amount, p_discount_percent);
  v_subtotal := round(v_agreed - v_payment_discount, 2);
  if v_subtotal <= 0 then
    raise exception 'Discount leaves no payable amount';
  end if;

  v_tax_amount := round(v_subtotal * v_tax_rate / 100.0, 2);
  v_total := v_subtotal + v_tax_amount;

  v_immediate := v_sub.status in ('trialing', 'past_due', 'grace_period', 'expired')
    or v_sub.current_period_end is null
    or v_sub.current_period_end <= v_now
    or v_previous_status is null;

  if v_sub.status = 'trialing' then
    update public.company_feature_overrides
    set is_active = false,
        expires_at = least(coalesce(expires_at, v_now), v_now),
        updated_by = auth.uid(),
        updated_at = v_now,
        notes = coalesce(notes, 'expired on paid renewal')
    where company_id = p_company_id
      and source = 'trial'
      and is_active = true;
  end if;

  if v_immediate then
    v_period_start := v_now;
    perform public.assign_company_package_v1(p_company_id, p_plan_id, v_cycle);
  else
    v_period_start := v_sub.current_period_end;
    if p_plan_id is distinct from v_sub.plan_id or v_cycle is distinct from v_sub.billing_cycle then
      update public.company_subscriptions
      set scheduled_plan_id = p_plan_id,
          scheduled_billing_cycle = v_cycle,
          scheduled_plan_apply_at = v_sub.current_period_end,
          updated_at = v_now
      where id = v_sub.id;
    else
      update public.company_subscriptions
      set scheduled_plan_id = null,
          scheduled_billing_cycle = null,
          scheduled_plan_apply_at = null,
          updated_at = v_now
      where id = v_sub.id;
    end if;
  end if;

  v_period_end := case
    when v_cycle = 'yearly' then v_period_start + interval '1 year'
    else v_period_start + interval '1 month'
  end;

  v_method_id := public.resolve_payment_method_type_id(coalesce(nullif(trim(p_payment_method_code), ''), 'manual'), p_company_id);
  select coalesce(nullif(trim(pmt.display_name), ''), pmt.code)
    into v_method_label
  from public.payment_method_types pmt
  where pmt.id = v_method_id;
  v_provider := public.resolve_active_payment_provider_code(p_company_id);
  v_invoice_number := public.format_billing_document_number('invoice', p_company_id);
  v_receipt_number := public.format_billing_document_number('receipt', p_company_id);

  v_line := jsonb_build_object(
    'description', coalesce(v_plan.display_name, v_plan.name, 'Subscription'),
    'package_code', v_plan.code,
    'package_name', coalesce(v_plan.display_name, v_plan.name),
    'previous_package_name', coalesce(v_previous_plan.display_name, v_previous_plan.name),
    'billing_cycle', v_cycle,
    'period_start', v_period_start,
    'period_end', v_period_end,
    'quantity', 1,
    'unit_amount', v_agreed,
    'agreed_amount', v_agreed,
    'list_amount', nullif(v_quote->>'list_amount', '')::numeric,
    'commercial_discount_amount', v_discount,
    'discount_amount', v_payment_discount,
    'discount_percent', p_discount_percent,
    'total_amount', v_subtotal,
    'tax_rate', v_tax_rate,
    'tax_amount', v_tax_amount,
    'currency', v_currency,
    'payment_method', v_method_label,
    'receipt_number', v_receipt_number,
    'apply_immediately', v_immediate,
    'scheduled_plan_apply_at', case when v_immediate then null else v_period_start end
  );

  insert into public.billing_payments (
    company_id, subscription_id, payment_method_type_id, payment_method_label,
    provider, status, amount, currency, paid_at, metadata, idempotency_key
  ) values (
    p_company_id, v_sub.id, v_method_id, v_method_label,
    v_provider, 'succeeded', v_total, v_currency, v_now,
    jsonb_build_object(
      'source', 'renew_company_subscription_v1',
      'plan_id', p_plan_id,
      'billing_cycle', v_cycle,
      'apply_immediately', v_immediate,
      'agreed_amount', v_agreed,
      'discount_amount', v_payment_discount
    ),
    v_key
  )
  returning id into v_payment_id;

  insert into public.billing_invoices (
    invoice_number, company_id, subscription_id, billing_payment_id, status, currency,
    subtotal_amount, tax_amount, total_amount, period_start, period_end, line_items,
    billing_contact_snapshot, company_snapshot, issued_at, due_at, paid_at
  ) values (
    v_invoice_number, p_company_id, v_sub.id, v_payment_id, 'paid', v_currency,
    v_subtotal, v_tax_amount, v_total, v_period_start, v_period_end, jsonb_build_array(v_line),
    coalesce(public.build_billing_contact_snapshot(p_company_id), '{}'::jsonb),
    coalesce(public.build_billing_company_snapshot(p_company_id), '{}'::jsonb),
    v_now, v_now, v_now
  )
  returning id into v_invoice_id;

  insert into public.billing_receipts (
    receipt_number, company_id, subscription_id, billing_invoice_id, billing_payment_id,
    amount, currency, payment_method_label, company_snapshot, billing_contact_snapshot, issued_at
  ) values (
    v_receipt_number, p_company_id, v_sub.id, v_invoice_id, v_payment_id,
    v_total, v_currency, v_method_label,
    coalesce(public.build_billing_company_snapshot(p_company_id), '{}'::jsonb),
    coalesce(public.build_billing_contact_snapshot(p_company_id), '{}'::jsonb),
    v_now
  )
  returning id into v_receipt_id;

  update public.billing_payments
  set receipt_id = v_receipt_id,
      billing_invoice_id = v_invoice_id
  where id = v_payment_id;

  update public.company_subscriptions
  set status = 'active',
      billing_cycle = case when v_immediate then v_cycle else billing_cycle end,
      current_period_start = v_period_start,
      current_period_end = v_period_end,
      next_renewal_at = case when auto_renewal then v_period_end else null end,
      grace_period_ends_at = null,
      payment_method_label = coalesce(v_method_label, payment_method_label),
      updated_at = v_now
  where id = v_sub.id;

  perform public.sync_company_subscription_denormalized(p_company_id);

  perform public.emit_subscription_event(
    p_company_id, v_sub.id, 'invoice_generated', 'Invoice Generated', v_invoice_number,
    jsonb_build_object('invoice_id', v_invoice_id, 'invoice_number', v_invoice_number)
  );
  perform public.emit_subscription_event(
    p_company_id, v_sub.id, 'payment_received', 'Payment Received',
    v_total::text || ' ' || v_currency,
    jsonb_build_object('payment_id', v_payment_id, 'amount', v_total, 'currency', v_currency)
  );

  return jsonb_build_object(
    'payment_id', v_payment_id,
    'invoice_id', v_invoice_id,
    'receipt_id', v_receipt_id,
    'invoice_number', v_invoice_number,
    'receipt_number', v_receipt_number,
    'subscription_id', v_sub.id,
    'period_start', v_period_start,
    'period_end', v_period_end,
    'amount', v_total,
    'currency', v_currency,
    'apply_immediately', v_immediate,
    'idempotent_replay', false,
    'previous_status', v_previous_status
  );
end;
$$;

create or replace function public.renew_subscription_from_payment(
  p_company_id uuid,
  p_amount numeric default null,
  p_currency text default null,
  p_payment_method_label text default null,
  p_provider text default null,
  p_provider_payment_id text default null,
  p_metadata jsonb default '{}'::jsonb,
  p_payment_method_code text default null,
  p_idempotency_key text default null,
  p_amount_mode text default 'manual',
  p_expected_subscription_id uuid default null,
  p_advance_period boolean default true,
  p_discount_amount numeric default 0,
  p_discount_percent numeric default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sub public.company_subscriptions%rowtype;
  v_plan public.plans%rowtype;
  v_currency text;
  v_tax_rate numeric;
  v_subtotal numeric;
  v_tax_amount numeric;
  v_total numeric;
  v_expected_amount numeric;
  v_invoice_id uuid;
  v_payment_id uuid;
  v_receipt_id uuid;
  v_invoice_number text;
  v_receipt_number text;
  v_period_start timestamptz;
  v_period_end timestamptz;
  v_method_id uuid;
  v_now timestamptz := now();
  v_previous_status text;
  v_method_label text;
  v_provider_code text;
  v_bus_detail text;
  v_method_code text;
  v_payment_terms_days integer;
  v_due_at timestamptz;
  v_amount_mode text := lower(trim(coalesce(nullif(trim(p_amount_mode), ''), 'manual')));
  v_idempotency_key text := nullif(trim(p_idempotency_key), '');
  v_provider_payment_id text := nullif(trim(p_provider_payment_id), '');
  v_existing_id uuid;
  v_existing_status text;
  v_existing_company_id uuid;
  v_advance boolean := coalesce(p_advance_period, true);
  v_agreed numeric;
  v_payment_discount numeric := 0;
  v_list_amount numeric;
  v_payable jsonb;
begin
  if auth.role() <> 'authenticated' and auth.role() <> 'service_role' then
    raise exception 'Authentication required';
  end if;

  if auth.role() <> 'service_role' and not public.can_record_billing_payment() then
    raise exception 'Insufficient permissions to record subscription payment';
  end if;

  if auth.role() <> 'service_role' and not public.can_view_billing_company(p_company_id) then
    raise exception 'Cannot record payment for this company';
  end if;

  if p_company_id is null then
    raise exception 'company_id is required';
  end if;

  if v_amount_mode not in ('manual', 'list_price') then
    raise exception 'Invalid amount_mode: % (expected manual|list_price)', v_amount_mode;
  end if;

  if v_idempotency_key is not null then
    select bp.id, bp.status into v_existing_id, v_existing_status
    from public.billing_payments bp
    where bp.company_id = p_company_id
      and trim(bp.idempotency_key) = v_idempotency_key
    limit 1;

    if v_existing_id is not null then
      if v_existing_status <> 'succeeded' then
        raise exception 'Idempotency key % already used by non-succeeded payment %',
          v_idempotency_key, v_existing_id;
      end if;
      return public._billing_payment_settlement_result_v1(v_existing_id);
    end if;
  end if;

  if v_provider_payment_id is not null then
    select bp.id, bp.company_id
    into v_existing_id, v_existing_company_id
    from public.billing_payments bp
    where trim(bp.provider_payment_id) = v_provider_payment_id
      and bp.company_id <> p_company_id
    limit 1;

    if v_existing_id is not null then
      raise exception 'Provider payment % belongs to another company', v_provider_payment_id;
    end if;

    v_existing_id := null;
    v_existing_status := null;

    if nullif(trim(p_provider), '') is not null then
      select bp.id, bp.status
      into v_existing_id, v_existing_status
      from public.billing_payments bp
      where bp.company_id = p_company_id
        and trim(bp.provider_payment_id) = v_provider_payment_id
        and coalesce(nullif(trim(bp.provider), ''), '') = nullif(trim(p_provider), '')
      limit 1;
    else
      select bp.id, bp.status
      into v_existing_id, v_existing_status
      from public.billing_payments bp
      where bp.company_id = p_company_id
        and trim(bp.provider_payment_id) = v_provider_payment_id
      order by bp.created_at asc
      limit 1;
    end if;

    if v_existing_id is not null then
      if v_existing_status <> 'succeeded' then
        raise exception 'Provider payment % already used by non-succeeded payment %',
          v_provider_payment_id, v_existing_id;
      end if;
      return public._billing_payment_settlement_result_v1(v_existing_id);
    end if;
  end if;

  select * into v_sub from public.company_subscriptions where company_id = p_company_id for update;
  if not found then
    raise exception 'Subscription not found for company %', p_company_id;
  end if;

  if p_expected_subscription_id is not null and v_sub.id <> p_expected_subscription_id then
    raise exception 'Subscription mismatch for company %', p_company_id;
  end if;

  if v_sub.company_id <> p_company_id then
    raise exception 'Subscription company isolation violation';
  end if;

  v_previous_status := v_sub.status;

  if v_sub.plan_id is null then
    raise exception 'Subscription has no plan/package; cannot settle payment';
  end if;

  select * into v_plan from public.plans where id = v_sub.plan_id;
  if not found then
    raise exception 'Plan not found for subscription';
  end if;

  v_currency := public.resolve_subscription_billing_currency(p_company_id);
  if v_currency is null then
    raise exception 'subscription billing currency is not configured';
  end if;

  if nullif(trim(p_currency), '') is not null
     and lower(trim(p_currency)) <> lower(v_currency) then
    raise exception 'Currency mismatch: expected %, got %', v_currency, trim(p_currency);
  end if;

  if v_amount_mode = 'list_price' then
    if v_plan.pricing_mode <> 'fixed' then
      raise exception
        'list_price settlement requires fixed-price package (got pricing_mode=%)',
        v_plan.pricing_mode;
    end if;

    if v_sub.billing_cycle not in ('monthly', 'yearly') then
      raise exception 'Invalid subscription billing_cycle: %', v_sub.billing_cycle;
    end if;

    v_expected_amount := case
      when v_sub.billing_cycle = 'yearly' then v_plan.price_yearly
      else v_plan.price_monthly
    end;

    if v_expected_amount is null or v_expected_amount <= 0 then
      raise exception 'Authoritative package list price is missing or non-positive';
    end if;

    if p_amount is not null and abs(p_amount - v_expected_amount) > 0.009 then
      raise exception 'Amount mismatch: expected %, got %', v_expected_amount, p_amount;
    end if;

    v_subtotal := v_expected_amount;
  else
    if p_amount is null then
      raise exception 'Amount is required for manual payment settlement';
    end if;
    if p_amount < 0 then
      raise exception 'Amount cannot be negative';
    end if;
    v_subtotal := p_amount;
  end if;

  v_payable := public.resolve_company_payable_amount(p_company_id);
  v_list_amount := nullif(v_payable->>'list_amount', '')::numeric;
  if v_amount_mode = 'manual' then
    v_expected_amount := nullif(v_payable->>'payable_amount', '')::numeric;
    if v_expected_amount is not null and v_expected_amount > 0 and abs(v_subtotal - v_expected_amount) > 0.009 then
      raise exception 'Amount mismatch: expected %, got %', v_expected_amount, v_subtotal;
    end if;
  end if;

  v_agreed := v_subtotal;
  v_payment_discount := public._billing_invoice_discount_v1(v_agreed, p_discount_amount, p_discount_percent);
  v_subtotal := round(v_agreed - v_payment_discount, 2);
  if v_subtotal <= 0 then
    raise exception 'Discount leaves no payable amount';
  end if;

  v_tax_rate := coalesce(
    nullif(public.resolve_billing_setting_value('vat_percentage', p_company_id)::text, 'null')::numeric,
    0
  );

  v_tax_amount := round(v_subtotal * v_tax_rate / 100.0, 2);
  v_total := v_subtotal + v_tax_amount;

  if v_advance then
    if v_sub.current_period_end is null or v_sub.current_period_end <= v_now then
      v_period_start := v_now;
    else
      v_period_start := v_sub.current_period_end;
    end if;
    v_period_end := case when v_sub.billing_cycle = 'yearly'
      then v_period_start + interval '1 year'
      else v_period_start + interval '1 month'
    end;
  else
    v_period_start := coalesce(v_sub.current_period_start, v_now);
    v_period_end := coalesce(v_sub.current_period_end, v_now);
  end if;

  v_method_code := coalesce(nullif(trim(p_payment_method_code), ''), 'manual');
  v_method_id := public.resolve_payment_method_type_id(v_method_code, p_company_id);

  select coalesce(
    nullif(trim(p_payment_method_label), ''),
    nullif(trim(pmt.display_name), ''),
    pmt.code
  )
  into v_method_label
  from public.payment_method_types pmt
  where pmt.id = v_method_id;

  v_provider_code := coalesce(
    nullif(trim(p_provider), ''),
    public.resolve_active_payment_provider_code(p_company_id)
  );

  if v_provider_payment_id is not null then
    select bp.id into v_existing_id
    from public.billing_payments bp
    where trim(bp.provider_payment_id) = v_provider_payment_id
      and coalesce(nullif(trim(bp.provider), ''), '') =
          coalesce(nullif(trim(v_provider_code), ''), '')
    limit 1;

    if v_existing_id is not null then
      return public._billing_payment_settlement_result_v1(v_existing_id);
    end if;
  end if;

  v_payment_terms_days := greatest(
    coalesce(public.resolve_billing_setting_integer('default_payment_terms_days', p_company_id), 30),
    0
  );
  v_due_at := v_now + (v_payment_terms_days || ' days')::interval;

  v_invoice_number := public.format_billing_document_number('invoice', p_company_id);
  v_receipt_number := public.format_billing_document_number('receipt', p_company_id);

  begin
    insert into public.billing_payments (
      company_id, subscription_id, payment_method_type_id, payment_method_label,
      provider, provider_payment_id, status, amount, currency, paid_at, metadata,
      idempotency_key
    )
    values (
      p_company_id, v_sub.id, v_method_id, v_method_label,
      v_provider_code, v_provider_payment_id, 'succeeded', v_total, v_currency, v_now,
      coalesce(p_metadata, '{}'::jsonb) || jsonb_build_object(
        'payment_method_code', v_method_code,
        'amount_mode', v_amount_mode,
        'list_price_subtotal', case when v_amount_mode = 'list_price' then v_subtotal else null end,
        'advance_period', v_advance,
        'agreed_amount', v_agreed,
        'discount_amount', v_payment_discount
      ),
      v_idempotency_key
    )
    returning id into v_payment_id;
  exception
    when unique_violation then
      if v_idempotency_key is not null then
        select bp.id into v_existing_id
        from public.billing_payments bp
        where bp.company_id = p_company_id
          and trim(bp.idempotency_key) = v_idempotency_key
        limit 1;
      end if;
      if v_existing_id is null and v_provider_payment_id is not null then
        select bp.id into v_existing_id
        from public.billing_payments bp
        where trim(bp.provider_payment_id) = v_provider_payment_id
        limit 1;
      end if;
      if v_existing_id is null then
        raise;
      end if;
      return public._billing_payment_settlement_result_v1(v_existing_id);
  end;

  insert into public.billing_invoices (
    invoice_number, company_id, subscription_id, billing_payment_id, status, currency,
    subtotal_amount, tax_amount, total_amount, period_start, period_end, line_items,
    billing_contact_snapshot, company_snapshot, issued_at, due_at, paid_at
  )
  values (
    v_invoice_number, p_company_id, v_sub.id, v_payment_id, 'paid', v_currency,
    v_subtotal, v_tax_amount, v_total, v_period_start, v_period_end,
    jsonb_build_array(jsonb_build_object(
      'description', coalesce(v_plan.display_name, v_plan.name, 'Subscription'),
      'package_code', v_plan.code,
      'package_name', coalesce(v_plan.display_name, v_plan.name),
      'billing_cycle', v_sub.billing_cycle,
      'period_start', v_period_start,
      'period_end', v_period_end,
      'quantity', 1,
      'unit_amount', v_agreed,
      'agreed_amount', v_agreed,
      'list_amount', v_list_amount,
      'discount_amount', v_payment_discount,
      'discount_percent', p_discount_percent,
      'total_amount', v_subtotal,
      'tax_rate', v_tax_rate,
      'tax_amount', v_tax_amount,
      'currency', v_currency,
      'payment_method', v_method_label,
      'receipt_number', v_receipt_number
    )),
    coalesce(public.build_billing_contact_snapshot(p_company_id), '{}'::jsonb),
    coalesce(public.build_billing_company_snapshot(p_company_id), '{}'::jsonb),
    v_now, v_due_at, v_now
  )
  returning id into v_invoice_id;

  insert into public.billing_receipts (
    receipt_number, company_id, subscription_id, billing_invoice_id, billing_payment_id,
    amount, currency, payment_method_label, company_snapshot, billing_contact_snapshot, issued_at
  )
  values (
    v_receipt_number, p_company_id, v_sub.id, v_invoice_id, v_payment_id,
    v_total, v_currency, v_method_label,
    coalesce(public.build_billing_company_snapshot(p_company_id), '{}'::jsonb),
    coalesce(public.build_billing_contact_snapshot(p_company_id), '{}'::jsonb),
    v_now
  )
  returning id into v_receipt_id;

  update public.billing_payments
  set receipt_id = v_receipt_id,
      billing_invoice_id = v_invoice_id
  where id = v_payment_id;

  if v_advance then
    update public.company_subscriptions
    set status = 'active',
        current_period_start = v_period_start,
        current_period_end = v_period_end,
        next_renewal_at = case when auto_renewal then v_period_end else null end,
        trial_ends_at = case when v_sub.status = 'trialing' then v_period_end else trial_ends_at end,
        grace_period_ends_at = null,
        payment_method_label = coalesce(v_method_label, payment_method_label),
        updated_at = v_now
    where id = v_sub.id;
  else
    update public.company_subscriptions
    set status = 'active',
        grace_period_ends_at = null,
        payment_method_label = coalesce(v_method_label, payment_method_label),
        updated_at = v_now
    where id = v_sub.id;
  end if;

  perform public.sync_company_subscription_denormalized(p_company_id);
  perform public.emit_subscription_event(p_company_id, v_sub.id, 'invoice_generated', 'Invoice Generated', v_invoice_number,
    jsonb_build_object('invoice_id', v_invoice_id, 'invoice_number', v_invoice_number, 'due_at', v_due_at));
  perform public.emit_subscription_event(p_company_id, v_sub.id, 'payment_received', 'Payment Received',
    v_total::text || ' ' || v_currency, jsonb_build_object(
      'payment_id', v_payment_id, 'amount', v_total, 'currency', v_currency,
      'provider', v_provider_code, 'amount_mode', v_amount_mode,
      'idempotency_key', v_idempotency_key, 'advance_period', v_advance
    ));
  perform public.emit_subscription_event(p_company_id, v_sub.id, 'receipt_generated', 'Receipt Generated', v_receipt_number,
    jsonb_build_object('receipt_id', v_receipt_id, 'receipt_number', v_receipt_number));
  perform public.emit_subscription_event(p_company_id, v_sub.id,
    case when v_previous_status in ('trialing', 'expired', 'grace_period', 'past_due') then 'subscription_activated' else 'renewed' end,
    case when v_previous_status in ('trialing', 'expired', 'grace_period', 'past_due') then 'Subscription Activated' else 'Subscription Renewed' end,
    null, jsonb_build_object('period_end', v_period_end, 'previous_status', v_previous_status, 'auto_renewal', v_sub.auto_renewal, 'advance_period', v_advance));

  perform public.write_billing_audit_log('manual_payment_recorded', p_company_id, null,
    jsonb_build_object(
      'payment_id', v_payment_id, 'invoice_id', v_invoice_id, 'receipt_id', v_receipt_id,
      'amount', v_total, 'currency', v_currency, 'provider', v_provider_code,
      'payment_method_code', v_method_code, 'amount_mode', v_amount_mode,
      'idempotency_key', v_idempotency_key, 'provider_payment_id', v_provider_payment_id,
      'advance_period', v_advance
    ),
    case when v_amount_mode = 'list_price' then 'system' else 'manual' end,
    jsonb_build_object('provider', v_provider_code));
  perform public.write_billing_audit_log('receipt_generated', p_company_id, null,
    jsonb_build_object('receipt_id', v_receipt_id, 'receipt_number', v_receipt_number),
    'system', jsonb_build_object('payment_id', v_payment_id));

  v_bus_detail := v_total::text || ' ' || v_currency;

  perform public.notification_bus_emit_v1(
    'financial.payment.succeeded', p_company_id, auth.uid(),
    jsonb_build_object('payment_id', v_payment_id, 'amount', v_total, 'currency', v_currency, 'detail', v_bus_detail),
    null, 'financial.payment.succeeded:' || v_payment_id::text
  );
  perform public.notification_bus_emit_v1(
    'financial.invoice.generated', p_company_id, auth.uid(),
    jsonb_build_object('invoice_id', v_invoice_id, 'invoice_number', v_invoice_number, 'detail', v_invoice_number),
    null, 'financial.invoice.generated:' || v_invoice_id::text
  );
  perform public.notification_bus_emit_v1(
    'financial.receipt.generated', p_company_id, auth.uid(),
    jsonb_build_object('receipt_id', v_receipt_id, 'receipt_number', v_receipt_number, 'detail', v_receipt_number),
    null, 'financial.receipt.generated:' || v_receipt_id::text
  );

  if v_previous_status = 'active' and v_advance then
    perform public.notification_bus_emit_v1(
      'billing.subscription.renewed', p_company_id, auth.uid(),
      jsonb_build_object('subscription_id', v_sub.id, 'period_end', v_period_end, 'detail', 'Subscription renewed'),
      null, 'billing.subscription.renewed:' || v_payment_id::text
    );
  elsif v_previous_status <> 'active' then
    perform public.notification_bus_emit_v1(
      'billing.subscription.created', p_company_id, auth.uid(),
      jsonb_build_object('subscription_id', v_sub.id, 'previous_status', v_previous_status, 'detail', 'Subscription activated'),
      null, 'billing.subscription.created:' || v_payment_id::text
    );
  end if;

  return jsonb_build_object(
    'payment_id', v_payment_id,
    'invoice_id', v_invoice_id,
    'receipt_id', v_receipt_id,
    'invoice_number', v_invoice_number,
    'receipt_number', v_receipt_number,
    'subscription_id', v_sub.id,
    'period_end', v_period_end,
    'due_at', v_due_at,
    'payment_terms_days', v_payment_terms_days,
    'provider', v_provider_code,
    'payment_method_code', v_method_code,
    'idempotent_replay', false,
    'amount_mode', v_amount_mode,
    'amount', v_total,
    'currency', v_currency,
    'advance_period', v_advance
  );
end;
$$;

revoke all on function public.renew_company_subscription_v1(uuid, uuid, text, numeric, text, text, numeric, numeric) from public, anon;
grant execute on function public.renew_company_subscription_v1(uuid, uuid, text, numeric, text, text, numeric, numeric) to authenticated, service_role;

revoke all on function public.renew_subscription_from_payment(uuid, numeric, text, text, text, text, jsonb, text, text, text, uuid, boolean, numeric, numeric) from public, anon;
grant execute on function public.renew_subscription_from_payment(uuid, numeric, text, text, text, text, jsonb, text, text, text, uuid, boolean, numeric, numeric) to authenticated, service_role;
