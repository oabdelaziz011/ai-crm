-- Paid company renewal: next-package choice, full invoice, unpaid unlock.
-- Catalog package prices are not changed.

-- No second plans foreign key: existing plan:plans embeds must stay unambiguous.
alter table public.company_subscriptions
  add column if not exists scheduled_plan_id uuid;

alter table public.company_subscriptions
  add column if not exists scheduled_billing_cycle text;

alter table public.company_subscriptions
  add column if not exists scheduled_plan_apply_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'company_subscriptions_scheduled_billing_cycle_check'
  ) then
    alter table public.company_subscriptions
      add constraint company_subscriptions_scheduled_billing_cycle_check
      check (
        scheduled_billing_cycle is null
        or scheduled_billing_cycle in ('monthly', 'yearly')
      );
  end if;
end $$;

create or replace function public._company_renewal_quote_v1(
  p_company_id uuid,
  p_plan_id uuid,
  p_billing_cycle text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_plan public.plans%rowtype;
  v_terms public.company_commercial_terms%rowtype;
  v_cycle text := lower(trim(coalesce(p_billing_cycle, '')));
  v_list numeric;
  v_payable numeric;
  v_source text := 'none';
  v_discount numeric := 0;
  v_currency text;
  v_tax_rate numeric;
begin
  if v_cycle not in ('monthly', 'yearly') then
    raise exception 'Invalid billing cycle';
  end if;

  select * into v_plan from public.plans where id = p_plan_id;
  if not found or coalesce(v_plan.is_active, false) is not true then
    raise exception 'Package not found or inactive';
  end if;

  select * into v_terms from public.company_commercial_terms where company_id = p_company_id;

  v_list := case when v_cycle = 'yearly' then v_plan.price_yearly else v_plan.price_monthly end;

  if coalesce(v_plan.pricing_mode, 'fixed') = 'free' then
    v_payable := 0;
    v_source := 'free';
  elsif v_terms.company_id is not null
        and v_terms.pricing_source = 'custom'
        and (
          not exists (
            select 1 from public.company_subscriptions s
            where s.company_id = p_company_id and s.plan_id is not null
          )
          or p_plan_id is not distinct from (
            select s.plan_id from public.company_subscriptions s where s.company_id = p_company_id
          )
        ) then
    v_payable := case when v_cycle = 'yearly' then v_terms.custom_price_yearly else v_terms.custom_price_monthly end;
    v_source := 'custom';
  elsif v_terms.company_id is not null and v_terms.pricing_source = 'discount' and v_list is not null then
    v_discount := coalesce(v_terms.discount_percent, 0);
    v_payable := round(v_list * (1 - v_discount / 100.0), 2);
    v_source := 'discount';
  else
    v_payable := v_list;
    v_source := case when v_list is null then 'none' else 'list' end;
  end if;

  v_currency := public.resolve_subscription_billing_currency(p_company_id);
  v_tax_rate := coalesce(
    nullif(public.resolve_billing_setting_value('vat_percentage', p_company_id)::text, 'null')::numeric,
    0
  );

  return jsonb_build_object(
    'plan_id', v_plan.id,
    'plan_code', v_plan.code,
    'plan_name', coalesce(v_plan.display_name, v_plan.name),
    'pricing_mode', coalesce(v_plan.pricing_mode, 'fixed'),
    'billing_cycle', v_cycle,
    'list_amount', v_list,
    'discount_percent', v_discount,
    'discount_amount', case
      when v_list is not null and v_payable is not null then round(v_list - v_payable, 2)
      else 0
    end,
    'payable_amount', v_payable,
    'source', v_source,
    'currency', v_currency,
    'tax_rate', v_tax_rate,
    'tax_amount', case when v_payable is null then null else round(v_payable * v_tax_rate / 100.0, 2) end,
    'total_amount', case when v_payable is null then null else round(v_payable + round(v_payable * v_tax_rate / 100.0, 2), 2) end,
    'requires_agreed_amount', (v_source = 'custom' and (v_payable is null or v_payable <= 0))
      or (coalesce(v_plan.pricing_mode, 'fixed') = 'custom' and (v_payable is null or v_payable <= 0))
  );
end;
$$;

create or replace function public.apply_due_scheduled_company_packages_v1(
  p_limit integer default 100
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 100), 500));
  v_row record;
  v_applied integer := 0;
begin
  if auth.role() <> 'service_role'
     and not public.is_super_admin()
     and not public.can_edit_billing() then
    raise exception 'Insufficient permissions to apply scheduled packages';
  end if;

  for v_row in
    select s.company_id, s.scheduled_plan_id, s.scheduled_billing_cycle
    from public.company_subscriptions s
    where s.scheduled_plan_id is not null
      and s.scheduled_plan_apply_at is not null
      and s.scheduled_plan_apply_at <= now()
      and s.status = 'active'
    order by s.scheduled_plan_apply_at
    limit v_limit
    for update skip locked
  loop
    perform public.assign_company_package_v1(
      v_row.company_id,
      v_row.scheduled_plan_id,
      coalesce(v_row.scheduled_billing_cycle, 'monthly')
    );
    update public.company_subscriptions
    set scheduled_plan_id = null,
        scheduled_billing_cycle = null,
        scheduled_plan_apply_at = null,
        updated_at = now()
    where company_id = v_row.company_id;
    perform public.sync_company_subscription_denormalized(v_row.company_id);
    v_applied := v_applied + 1;
  end loop;

  return jsonb_build_object('applied', v_applied);
end;
$$;

create or replace function public.preview_company_renewal_v1(
  p_company_id uuid,
  p_plan_id uuid default null,
  p_billing_cycle text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company public.companies%rowtype;
  v_sub public.company_subscriptions%rowtype;
  v_plan_id uuid;
  v_cycle text;
  v_quote jsonb;
  v_immediate boolean;
  v_current_plan public.plans%rowtype;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;
  if not public.can_record_billing_payment() and not public.can_view_billing_company(p_company_id) then
    raise exception 'Insufficient permissions';
  end if;

  if public.is_super_admin() or public.can_edit_billing() then
    perform public.apply_due_scheduled_company_packages_v1(20);
  end if;

  select * into v_company from public.companies where id = p_company_id;
  if not found then
    raise exception 'company_not_found';
  end if;

  select * into v_sub from public.company_subscriptions where company_id = p_company_id;
  v_plan_id := coalesce(p_plan_id, v_sub.scheduled_plan_id, v_sub.plan_id, v_company.plan_id);
  v_cycle := lower(trim(coalesce(nullif(trim(p_billing_cycle), ''), v_sub.billing_cycle, v_company.billing_cycle, 'monthly')));

  if v_sub.plan_id is not null then
    select * into v_current_plan from public.plans where id = v_sub.plan_id;
  end if;

  if v_plan_id is not null then
    v_quote := public._company_renewal_quote_v1(p_company_id, v_plan_id, v_cycle);
  else
    v_quote := jsonb_build_object('requires_agreed_amount', true, 'payable_amount', null);
  end if;

  v_immediate := v_sub.id is null
    or v_sub.status in ('trialing', 'past_due', 'grace_period', 'expired')
    or v_sub.current_period_end is null
    or v_sub.current_period_end <= now();

  return jsonb_build_object(
    'company_id', p_company_id,
    'company_name', v_company.name,
    'company_status', v_company.status,
    'approval_status', coalesce(v_company.approval_status, 'approved'),
    'suspension_reason', v_company.suspension_reason,
    'subscription_id', v_sub.id,
    'subscription_status', v_sub.status,
    'current_plan_id', v_sub.plan_id,
    'current_plan_name', coalesce(v_current_plan.display_name, v_current_plan.name),
    'current_period_end', v_sub.current_period_end,
    'billing_cycle', v_cycle,
    'selected_plan_id', v_plan_id,
    'scheduled_plan_id', v_sub.scheduled_plan_id,
    'scheduled_plan_apply_at', v_sub.scheduled_plan_apply_at,
    'apply_immediately', v_immediate,
    'administrative_suspension', (
      v_company.status = 'Suspended'
      and coalesce(v_sub.status, '') not in ('past_due', 'grace_period', 'expired')
    ),
    'quote', v_quote
  );
end;
$$;

create or replace function public.renew_company_subscription_v1(
  p_company_id uuid,
  p_plan_id uuid,
  p_billing_cycle text,
  p_amount numeric default null,
  p_payment_method_code text default 'manual',
  p_idempotency_key text default null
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
    'unit_amount', v_subtotal,
    'list_amount', nullif(v_quote->>'list_amount', '')::numeric,
    'discount_amount', v_discount,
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
      'apply_immediately', v_immediate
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

-- Existing manual settlement: subscription currency, and a lapsed period starts now.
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
  p_advance_period boolean default true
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
        'advance_period', v_advance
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
      'unit_amount', v_subtotal,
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

create or replace function internal.run_subscription_lifecycle_enforcement_v1(
  p_limit integer default 100
)
returns jsonb
language plpgsql
security definer
set search_path to internal, public
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 100), 500));
  v_scheduled jsonb;
  v_trials jsonb;
  v_period jsonb;
  v_past_due jsonb;
  v_grace jsonb;
begin
  perform public._assert_lifecycle_enforcement_caller();

  if not pg_try_advisory_xact_lock(
    hashtext('run_subscription_lifecycle_enforcement_v1')
  ) then
    return jsonb_build_object(
      'ok', true,
      'skipped', true,
      'reason', 'concurrent_run',
      'limit', v_limit,
      'note', 'Another lifecycle enforcement run holds the lock; no duplicate transition'
    );
  end if;

  v_scheduled := public.apply_due_scheduled_company_packages_v1(v_limit);
  v_trials := public.enforce_trial_expirations_v1(v_limit);
  v_period := public.enforce_active_period_due_v1(v_limit);
  v_past_due := public.enforce_past_due_to_grace_v1(v_limit);
  v_grace := public.enforce_grace_period_expirations_v1(v_limit);

  perform public.write_billing_audit_log(
    'subscription_lifecycle_enforced',
    null,
    null,
    jsonb_build_object(
      'scheduled_packages', v_scheduled,
      'trials', v_trials,
      'active_period_due', v_period,
      'past_due_to_grace', v_past_due,
      'grace_expirations', v_grace,
      'limit', v_limit,
      'note', 'No payment fabricated; renewal requires renew_subscription_from_payment'
    ),
    'system',
    jsonb_build_object('source', 'run_subscription_lifecycle_enforcement_v1')
  );

  return jsonb_build_object(
    'ok', true,
    'skipped', false,
    'limit', v_limit,
    'scheduled_packages', v_scheduled,
    'trials', v_trials,
    'active_period_due', v_period,
    'past_due_to_grace', v_past_due,
    'grace_expirations', v_grace,
    'renewal', jsonb_build_object(
      'automatic_paid_renewal', false,
      'authoritative_rpc', 'renew_subscription_from_payment',
      'note', 'Scheduler never fabricates payment success'
    )
  );
end;
$$;

revoke all on function public._company_renewal_quote_v1(uuid, uuid, text) from public, anon;
revoke all on function public.apply_due_scheduled_company_packages_v1(integer) from public, anon;
revoke all on function public.preview_company_renewal_v1(uuid, uuid, text) from public, anon;
revoke all on function public.renew_company_subscription_v1(uuid, uuid, text, numeric, text, text) from public, anon;

grant execute on function public.apply_due_scheduled_company_packages_v1(integer) to authenticated, service_role;
grant execute on function public.preview_company_renewal_v1(uuid, uuid, text) to authenticated, service_role;
grant execute on function public.renew_company_subscription_v1(uuid, uuid, text, numeric, text, text) to authenticated, service_role;
grant execute on function public.renew_subscription_from_payment(
  uuid, numeric, text, text, text, text, jsonb, text, text, text, uuid, boolean
) to authenticated, service_role;
