-- Bind commercial prices to the plan they were agreed for.
-- Scheduled or immediate package changes keep the current package price until apply,
-- then adopt the new package catalog price or a newly entered agreed price.
-- Catalog package prices are not changed.

alter table public.company_commercial_terms
  add column if not exists pricing_plan_id uuid references public.plans(id);

update public.company_commercial_terms t
set pricing_plan_id = s.plan_id
from public.company_subscriptions s
where s.company_id = t.company_id
  and t.pricing_plan_id is null
  and s.plan_id is not null;

alter table public.company_subscriptions
  add column if not exists scheduled_pricing_source text;

alter table public.company_subscriptions
  add column if not exists scheduled_agreed_amount numeric(12, 2);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'company_subscriptions_scheduled_pricing_source_check'
  ) then
    alter table public.company_subscriptions
      add constraint company_subscriptions_scheduled_pricing_source_check
      check (
        scheduled_pricing_source is null
        or scheduled_pricing_source in ('list', 'custom')
      );
  end if;
end $$;

create or replace function public._commercial_terms_match_plan(
  p_pricing_plan_id uuid,
  p_plan_id uuid
)
returns boolean
language sql
immutable
as $$
  select p_pricing_plan_id is not null
    and p_plan_id is not null
    and p_pricing_plan_id = p_plan_id;
$$;

create or replace function public.resolve_company_payable_amount(p_company_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_sub public.company_subscriptions%rowtype;
  v_plan public.plans%rowtype;
  v_terms public.company_commercial_terms%rowtype;
  v_cycle text;
  v_list numeric;
  v_payable numeric;
  v_source text := 'none';
  v_currency text;
  v_online boolean := false;
  v_plan_mode text;
  v_terms_match boolean := false;
begin
  if p_company_id is null then
    raise exception 'company_id_required';
  end if;

  if auth.role() <> 'service_role'
     and not public.is_super_admin()
     and public.current_company_id() is distinct from p_company_id then
    raise exception 'Insufficient permissions';
  end if;

  select * into v_sub from public.company_subscriptions where company_id = p_company_id;
  if not found then
    return jsonb_build_object(
      'company_id', p_company_id,
      'payable_amount', null,
      'list_amount', null,
      'source', 'none',
      'currency', public.resolve_subscription_billing_currency(p_company_id),
      'online_checkout_allowed', false
    );
  end if;

  v_cycle := v_sub.billing_cycle;
  if v_sub.plan_id is not null then
    select * into v_plan from public.plans where id = v_sub.plan_id;
  end if;

  select * into v_terms from public.company_commercial_terms where company_id = p_company_id;
  v_terms_match := public._commercial_terms_match_plan(v_terms.pricing_plan_id, v_sub.plan_id);

  v_list := case
    when v_plan.id is null then null
    when v_cycle = 'yearly' then v_plan.price_yearly
    else v_plan.price_monthly
  end;

  v_plan_mode := coalesce(v_plan.pricing_mode, 'fixed');

  if v_plan.id is not null and v_plan_mode = 'free' then
    v_payable := 0;
    v_source := 'free';
  elsif v_terms_match and v_terms.pricing_source = 'custom' then
    v_payable := case
      when v_cycle = 'yearly' then v_terms.custom_price_yearly
      else v_terms.custom_price_monthly
    end;
    v_source := 'custom';
  elsif v_terms_match and v_terms.pricing_source = 'discount' and v_list is not null then
    v_payable := round(v_list * (1 - coalesce(v_terms.discount_percent, 0) / 100.0), 2);
    v_source := 'discount';
  else
    v_payable := v_list;
    v_source := case when v_list is null then 'none' else 'list' end;
  end if;

  v_currency := public.resolve_subscription_billing_currency(p_company_id);

  v_online := (
    v_source in ('list', 'discount', 'custom')
    and v_plan_mode <> 'free'
    and not (v_plan_mode = 'custom' and v_source = 'list')
    and v_sub.plan_id is not null
    and v_cycle in ('monthly', 'yearly')
    and v_payable is not null
    and v_payable > 0
    and v_currency is not null
  );

  return jsonb_build_object(
    'company_id', p_company_id,
    'plan_id', v_sub.plan_id,
    'billing_cycle', v_cycle,
    'pricing_mode', v_plan.pricing_mode,
    'list_amount', v_list,
    'payable_amount', v_payable,
    'source', v_source,
    'discount_percent', coalesce(v_terms.discount_percent, 0),
    'custom_price_monthly', v_terms.custom_price_monthly,
    'custom_price_yearly', v_terms.custom_price_yearly,
    'pricing_plan_id', v_terms.pricing_plan_id,
    'currency', v_currency,
    'online_checkout_allowed', v_online
  );
end;
$$;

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
  v_current_plan_id uuid;
  v_cycle text := lower(trim(coalesce(p_billing_cycle, '')));
  v_list numeric;
  v_payable numeric;
  v_source text := 'none';
  v_discount numeric := 0;
  v_currency text;
  v_tax_rate numeric;
  v_terms_match boolean := false;
begin
  if v_cycle not in ('monthly', 'yearly') then
    raise exception 'Invalid billing cycle';
  end if;

  select * into v_plan from public.plans where id = p_plan_id;
  if not found or coalesce(v_plan.is_active, false) is not true then
    raise exception 'Package not found or inactive';
  end if;

  select s.plan_id into v_current_plan_id
  from public.company_subscriptions s
  where s.company_id = p_company_id;

  select * into v_terms from public.company_commercial_terms where company_id = p_company_id;
  v_terms_match := public._commercial_terms_match_plan(v_terms.pricing_plan_id, v_current_plan_id)
    and p_plan_id is not distinct from v_current_plan_id;

  v_list := case when v_cycle = 'yearly' then v_plan.price_yearly else v_plan.price_monthly end;

  if coalesce(v_plan.pricing_mode, 'fixed') = 'free' then
    v_payable := 0;
    v_source := 'free';
  elsif v_terms.company_id is not null
        and v_terms.pricing_source = 'custom'
        and (
          v_current_plan_id is null
          or v_terms_match
        ) then
    v_payable := case when v_cycle = 'yearly' then v_terms.custom_price_yearly else v_terms.custom_price_monthly end;
    v_source := 'custom';
  elsif v_terms_match and v_terms.pricing_source = 'discount' and v_list is not null then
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
      or (coalesce(v_plan.pricing_mode, 'fixed') = 'custom' and (v_payable is null or v_payable <= 0)),
    'allows_new_agreed_amount', v_current_plan_id is not null and p_plan_id is distinct from v_current_plan_id
  );
end;
$$;

create or replace function public.upsert_company_commercial_terms_v1(
  p_company_id uuid,
  p_pricing_source text,
  p_discount_percent numeric default 0,
  p_custom_price_monthly numeric default null,
  p_custom_price_yearly numeric default null,
  p_notes text default null,
  p_subscription_billing_currency text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_source text := lower(trim(coalesce(p_pricing_source, 'list')));
  v_row public.company_commercial_terms%rowtype;
  v_currency text;
  v_existing text;
  v_plan_id uuid;
begin
  if auth.role() <> 'service_role' and not public.is_super_admin() then
    raise exception 'Insufficient permissions to configure company commercial terms';
  end if;
  if p_company_id is null then
    raise exception 'company_id_required';
  end if;
  if v_source not in ('list', 'discount', 'custom') then
    raise exception 'invalid_pricing_source';
  end if;
  if v_source = 'custom'
     and coalesce(p_custom_price_monthly, 0) <= 0
     and coalesce(p_custom_price_yearly, 0) <= 0 then
    raise exception 'custom_price_required';
  end if;

  select plan_id into v_plan_id
  from public.company_subscriptions
  where company_id = p_company_id;

  select upper(nullif(trim(subscription_billing_currency), ''))
  into v_existing
  from public.company_commercial_terms
  where company_id = p_company_id;

  v_currency := upper(nullif(trim(coalesce(p_subscription_billing_currency, '')), ''));
  if v_currency is null then
    v_currency := coalesce(v_existing, public.resolve_subscription_billing_currency(p_company_id));
  end if;
  if v_currency !~ '^[A-Z]{3}$' then
    raise exception 'invalid_subscription_billing_currency';
  end if;

  insert into public.company_commercial_terms (
    company_id, pricing_source, discount_percent,
    custom_price_monthly, custom_price_yearly, notes,
    subscription_billing_currency, pricing_plan_id,
    configured_at, configured_by, updated_at
  )
  values (
    p_company_id, v_source, coalesce(p_discount_percent, 0),
    p_custom_price_monthly, p_custom_price_yearly, nullif(trim(coalesce(p_notes, '')), ''),
    v_currency, v_plan_id,
    now(), auth.uid(), now()
  )
  on conflict (company_id) do update
  set
    pricing_source = excluded.pricing_source,
    discount_percent = excluded.discount_percent,
    custom_price_monthly = excluded.custom_price_monthly,
    custom_price_yearly = excluded.custom_price_yearly,
    notes = excluded.notes,
    subscription_billing_currency = excluded.subscription_billing_currency,
    pricing_plan_id = excluded.pricing_plan_id,
    configured_at = now(),
    configured_by = auth.uid(),
    updated_at = now()
  returning * into v_row;

  update public.company_subscriptions
  set billing_currency = v_currency,
      updated_at = now()
  where company_id = p_company_id
    and (billing_currency is distinct from v_currency);

  perform public.write_billing_audit_log(
    'company_commercial_terms_updated',
    p_company_id,
    null,
    to_jsonb(v_row),
    'manual',
    jsonb_build_object(
      'source', 'upsert_company_commercial_terms_v1',
      'subscription_billing_currency', v_currency,
      'pricing_plan_id', v_plan_id
    )
  );

  return jsonb_build_object(
    'ok', true,
    'terms', to_jsonb(v_row),
    'payable', public.resolve_company_payable_amount(p_company_id)
  );
end;
$$;

create or replace function public._reset_company_custom_commercial_overlay(p_company_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_was_custom boolean := false;
  v_plan_id uuid;
  v_codes text[] := '{}';
  v_code text;
  v_granted text[] := '{}';
begin
  if p_company_id is null then
    return;
  end if;

  select exists (
    select 1
    from public.company_commercial_terms
    where company_id = p_company_id
      and pricing_source = 'custom'
  ) into v_was_custom;

  if not v_was_custom then
    return;
  end if;

  select coalesce(custom_granted_feature_codes, '{}')
    into v_granted
  from public.company_commercial_terms
  where company_id = p_company_id;

  update public.company_commercial_terms
  set
    pricing_source = 'list',
    discount_percent = 0,
    custom_price_monthly = null,
    custom_price_yearly = null,
    custom_package_name = null,
    custom_granted_feature_codes = null,
    pricing_plan_id = null,
    configured_at = now(),
    configured_by = auth.uid(),
    updated_at = now()
  where company_id = p_company_id
    and pricing_source = 'custom';

  if coalesce(array_length(v_granted, 1), 0) > 0 then
    update public.company_feature_overrides
    set is_active = false, updated_by = auth.uid(), updated_at = now()
    where company_id = p_company_id
      and is_active = true
      and source = 'contract'
      and feature_code = any (v_granted);
  end if;

  update public.company_usage_limit_overrides
  set is_active = false, updated_at = now(), configured_at = now(), configured_by = auth.uid()
  where company_id = p_company_id
    and is_active = true;

  select plan_id into v_plan_id
  from public.company_subscriptions
  where company_id = p_company_id;

  if v_plan_id is not null then
    perform public._apply_company_resource_limits_from_plan(p_company_id, v_plan_id, 'package');
    v_codes := coalesce(public._package_feature_codes(v_plan_id), '{}');
    foreach v_code in array v_codes loop
      perform public._set_company_feature_grant_internal(
        p_company_id,
        v_code,
        true,
        'package',
        now(),
        null,
        'Restored after leaving custom package',
        'Catalog package grant after custom overlay reset'
      );
    end loop;
  end if;
end;
$$;

create or replace function public._apply_company_package_price_v1(
  p_company_id uuid,
  p_plan_id uuid,
  p_billing_cycle text,
  p_pricing_source text,
  p_agreed_amount numeric
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan public.plans%rowtype;
  v_cycle text := lower(trim(coalesce(p_billing_cycle, 'monthly')));
  v_source text := lower(trim(coalesce(p_pricing_source, 'list')));
  v_monthly numeric;
  v_yearly numeric;
begin
  if p_company_id is null or p_plan_id is null then
    return;
  end if;

  select * into v_plan from public.plans where id = p_plan_id;
  if not found then
    return;
  end if;

  if v_source = 'custom' and coalesce(p_agreed_amount, 0) > 0 then
    v_monthly := case when v_cycle = 'yearly' then v_plan.price_monthly else round(p_agreed_amount, 2) end;
    v_yearly := case when v_cycle = 'yearly' then round(p_agreed_amount, 2) else v_plan.price_yearly end;
    insert into public.company_commercial_terms (
      company_id, pricing_source, discount_percent,
      custom_price_monthly, custom_price_yearly, pricing_plan_id,
      configured_at, configured_by, updated_at
    ) values (
      p_company_id, 'custom', 0, v_monthly, v_yearly, p_plan_id, now(), auth.uid(), now()
    )
    on conflict (company_id) do update
    set pricing_source = 'custom',
        discount_percent = 0,
        custom_price_monthly = excluded.custom_price_monthly,
        custom_price_yearly = excluded.custom_price_yearly,
        custom_package_name = null,
        pricing_plan_id = excluded.pricing_plan_id,
        configured_at = now(),
        configured_by = auth.uid(),
        updated_at = now();
  else
    insert into public.company_commercial_terms (
      company_id, pricing_source, discount_percent,
      custom_price_monthly, custom_price_yearly, pricing_plan_id,
      configured_at, configured_by, updated_at
    ) values (
      p_company_id, 'list', 0, null, null, p_plan_id, now(), auth.uid(), now()
    )
    on conflict (company_id) do update
    set pricing_source = 'list',
        discount_percent = 0,
        custom_price_monthly = null,
        custom_price_yearly = null,
        custom_package_name = null,
        pricing_plan_id = excluded.pricing_plan_id,
        configured_at = now(),
        configured_by = auth.uid(),
        updated_at = now();
  end if;
end;
$$;

create or replace function public._notify_platform_company_event_v1(
  p_company_id uuid,
  p_title_key text,
  p_message_key text,
  p_type text,
  p_navigation_target text,
  p_params jsonb default '{}'::jsonb,
  p_notify_company boolean default false
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid;
  v_inbox uuid;
  v_company_name text;
  v_message text;
  v_params jsonb;
begin
  if p_company_id is null then
    return;
  end if;

  select name into v_company_name from public.companies where id = p_company_id;
  v_params := coalesce(p_params, '{}'::jsonb) || jsonb_build_object(
    'companyId', p_company_id,
    'companyName', coalesce(v_company_name, ''),
    'entityType', 'company',
    'entityId', p_company_id,
    'navigationTarget', p_navigation_target
  );
  v_message := jsonb_build_object(
    'messageKey', p_message_key,
    'params', v_params
  )::text;

  for v_uid, v_inbox in
    select p.id, p.company_id
    from public.profiles p
    where coalesce(p.is_super_admin, false) = true
  loop
    perform public.insert_notification(
      coalesce(v_inbox, p_company_id),
      v_uid,
      p_title_key,
      v_message,
      coalesce(p_type, 'info'),
      'subscription'
    );
  end loop;

  if coalesce(p_notify_company, false) then
    for v_uid in
      select distinct p.id
      from public.profiles p
      where p.company_id = p_company_id
        and coalesce(p.is_super_admin, false) = false
        and coalesce(p.is_active, true) = true
        and (
          exists (
            select 1
            from public.user_roles ur
            join public.role_permissions rp on rp.role_id = ur.role_id
            join public.permissions perm on perm.id = rp.permission_id
            where ur.user_id = p.id
              and perm.code in ('company.subscription', 'subscriptions.view', 'billing.view_own')
          )
          or exists (
            select 1
            from public.user_permissions up
            join public.permissions perm on perm.id = up.permission_id
            where up.user_id = p.id
              and perm.code in ('company.subscription', 'subscriptions.view', 'billing.view_own')
          )
        )
    loop
      perform public.insert_notification(
        p_company_id,
        v_uid,
        p_title_key,
        jsonb_build_object(
          'messageKey', p_message_key,
          'params', v_params || jsonb_build_object('navigationTarget', '/dashboard/workspace?tab=subscription')
        )::text,
        coalesce(p_type, 'info'),
        'subscription'
      );
    end loop;
  end if;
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
  v_previous_plan uuid;
  v_previous_name text;
  v_next_name text;
begin
  if auth.role() <> 'service_role'
     and not public.is_super_admin()
     and not public.can_edit_billing() then
    raise exception 'Insufficient permissions to apply scheduled packages';
  end if;

  for v_row in
    select s.company_id, s.plan_id, s.scheduled_plan_id, s.scheduled_billing_cycle,
           s.scheduled_pricing_source, s.scheduled_agreed_amount
    from public.company_subscriptions s
    where s.scheduled_plan_id is not null
      and s.scheduled_plan_apply_at is not null
      and s.scheduled_plan_apply_at <= now()
      and s.status = 'active'
    order by s.scheduled_plan_apply_at
    limit v_limit
    for update skip locked
  loop
    v_previous_plan := v_row.plan_id;
    select coalesce(display_name, name) into v_previous_name from public.plans where id = v_previous_plan;
    select coalesce(display_name, name) into v_next_name from public.plans where id = v_row.scheduled_plan_id;

    perform public.assign_company_package_v1(
      v_row.company_id,
      v_row.scheduled_plan_id,
      coalesce(v_row.scheduled_billing_cycle, 'monthly')
    );

    if v_row.scheduled_plan_id is distinct from v_previous_plan then
      perform public._apply_company_package_price_v1(
        v_row.company_id,
        v_row.scheduled_plan_id,
        coalesce(v_row.scheduled_billing_cycle, 'monthly'),
        coalesce(v_row.scheduled_pricing_source, 'list'),
        v_row.scheduled_agreed_amount
      );
      perform public._notify_platform_company_event_v1(
        v_row.company_id,
        'notifications.events.companyPackageChanged.title',
        'notifications.events.companyPackageChanged.message',
        'info',
        '/dashboard/companies',
        jsonb_build_object(
          'previousPackage', coalesce(v_previous_name, ''),
          'nextPackage', coalesce(v_next_name, ''),
          'changeKind', 'applied'
        ),
        true
      );
    end if;

    update public.company_subscriptions
    set scheduled_plan_id = null,
        scheduled_billing_cycle = null,
        scheduled_plan_apply_at = null,
        scheduled_pricing_source = null,
        scheduled_agreed_amount = null,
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
  v_current_payable jsonb;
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

  v_current_payable := public.resolve_company_payable_amount(p_company_id);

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
    'current_payable_amount', v_current_payable->'payable_amount',
    'current_list_amount', v_current_payable->'list_amount',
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
  v_plan_changed boolean := false;
  v_next_source text := 'list';
  v_list numeric;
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
  v_plan_changed := v_sub.plan_id is not null and p_plan_id is distinct from v_sub.plan_id;

  v_quote := public._company_renewal_quote_v1(p_company_id, p_plan_id, v_cycle);
  v_payable := nullif(v_quote->>'payable_amount', '')::numeric;
  v_list := nullif(v_quote->>'list_amount', '')::numeric;
  v_currency := v_quote->>'currency';
  v_tax_rate := coalesce((v_quote->>'tax_rate')::numeric, 0);
  v_discount := coalesce((v_quote->>'discount_amount')::numeric, 0);

  if coalesce((v_quote->>'requires_agreed_amount')::boolean, false) then
    if p_amount is null or p_amount <= 0 then
      raise exception 'Agreed amount is required';
    end if;
    v_subtotal := round(p_amount, 2);
  elsif v_plan_changed then
    if p_amount is null then
      if v_payable is null or v_payable <= 0 then
        raise exception 'Payable amount is missing';
      end if;
      v_subtotal := v_payable;
    else
      if p_amount <= 0 then
        raise exception 'Agreed amount is required';
      end if;
      v_subtotal := round(p_amount, 2);
    end if;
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
  if v_plan_changed and (
    coalesce((v_quote->>'requires_agreed_amount')::boolean, false)
    or (v_list is not null and abs(v_agreed - v_list) > 0.009)
  ) then
    v_next_source := 'custom';
  end if;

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
    if v_plan_changed then
      perform public._apply_company_package_price_v1(
        p_company_id, p_plan_id, v_cycle, v_next_source, v_agreed
      );
    end if;
    update public.company_subscriptions
    set scheduled_plan_id = null,
        scheduled_billing_cycle = null,
        scheduled_plan_apply_at = null,
        scheduled_pricing_source = null,
        scheduled_agreed_amount = null,
        updated_at = v_now
    where id = v_sub.id;
  else
    v_period_start := v_sub.current_period_end;
    if p_plan_id is distinct from v_sub.plan_id or v_cycle is distinct from v_sub.billing_cycle then
      update public.company_subscriptions
      set scheduled_plan_id = p_plan_id,
          scheduled_billing_cycle = v_cycle,
          scheduled_plan_apply_at = v_sub.current_period_end,
          scheduled_pricing_source = case when v_plan_changed then v_next_source else null end,
          scheduled_agreed_amount = case when v_plan_changed then v_agreed else null end,
          updated_at = v_now
      where id = v_sub.id;
    else
      update public.company_subscriptions
      set scheduled_plan_id = null,
          scheduled_billing_cycle = null,
          scheduled_plan_apply_at = null,
          scheduled_pricing_source = null,
          scheduled_agreed_amount = null,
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
    'list_amount', v_list,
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

  if v_plan_changed then
    perform public._notify_platform_company_event_v1(
      p_company_id,
      'notifications.events.companyPackageChanged.title',
      'notifications.events.companyPackageChanged.message',
      'info',
      '/dashboard/companies',
      jsonb_build_object(
        'previousPackage', coalesce(v_previous_plan.display_name, v_previous_plan.name, ''),
        'nextPackage', coalesce(v_plan.display_name, v_plan.name, ''),
        'changeKind', case when v_immediate then 'applied' else 'scheduled' end
      ),
      true
    );
  end if;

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
    'previous_status', v_previous_status,
    'agreed_amount', v_agreed
  );
end;
$$;

create or replace function public.change_company_package_v1(
  p_company_id uuid,
  p_plan_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = internal, public
as $$
declare
  v_result jsonb;
  v_preserved text[] := '{}';
  v_skipped boolean := false;
  v_previous_plan uuid;
  v_previous_name text;
  v_next_name text;
begin
  select plan_id into v_previous_plan
  from public.company_subscriptions
  where company_id = p_company_id;

  v_result := internal.change_company_package_v1(p_company_id, p_plan_id, p_reason);
  perform public._reset_company_custom_commercial_overlay(p_company_id);

  select coalesce(array_agg(o.feature_code order by o.feature_code), '{}'::text[])
    into v_preserved
  from public.company_feature_overrides o
  where o.company_id = p_company_id
    and o.is_active = true
    and o.override_state = 'enabled'
    and o.source in ('manual', 'contract', 'system');

  v_result := coalesce(v_result, '{}'::jsonb)
    || jsonb_build_object('preserved_non_package_features', to_jsonb(v_preserved));

  v_skipped := coalesce((v_result->>'skipped')::boolean, false);
  if not v_skipped then
    update public.billing_audit_logs
    set new_value = coalesce(new_value, '{}'::jsonb)
      || jsonb_build_object('preserved_non_package_features', to_jsonb(v_preserved))
    where id = (
      select l.id
      from public.billing_audit_logs l
      where l.company_id = p_company_id
        and l.event_type in ('package_upgraded', 'package_downgraded', 'package_changed')
      order by l.occurred_at desc
      limit 1
    );

    if v_previous_plan is distinct from p_plan_id then
      select coalesce(display_name, name) into v_previous_name from public.plans where id = v_previous_plan;
      select coalesce(display_name, name) into v_next_name from public.plans where id = p_plan_id;
      perform public._notify_platform_company_event_v1(
        p_company_id,
        'notifications.events.companyPackageChanged.title',
        'notifications.events.companyPackageChanged.message',
        'info',
        '/dashboard/companies',
        jsonb_build_object(
          'previousPackage', coalesce(v_previous_name, ''),
          'nextPackage', coalesce(v_next_name, ''),
          'changeKind', 'changed'
        ),
        true
      );
    end if;
  end if;

  return v_result;
end;
$$;

create table if not exists public.company_commercial_requests (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  request_type text not null check (request_type in ('feature', 'usage_limit', 'resource_limit', 'package_upgrade')),
  target_key text not null,
  payload jsonb not null default '{}'::jsonb,
  reason text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  admin_note text,
  requested_by uuid references auth.users(id) on delete set null,
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists company_commercial_requests_pending_target_uidx
  on public.company_commercial_requests (company_id, request_type, target_key)
  where status = 'pending';

create index if not exists company_commercial_requests_status_idx
  on public.company_commercial_requests (status, created_at desc);

alter table public.company_commercial_requests enable row level security;

drop policy if exists company_commercial_requests_select on public.company_commercial_requests;
create policy company_commercial_requests_select
  on public.company_commercial_requests for select
  using (
    public.is_super_admin()
    or company_id = public.current_company_id()
  );

revoke all on table public.company_commercial_requests from anon, public;
grant select on table public.company_commercial_requests to authenticated, service_role;

create or replace function public._can_request_company_commercial(p_company_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    public.is_super_admin()
    or (
      p_company_id is not null
      and p_company_id = public.current_company_id()
      and (
        public.user_has_permission('company.subscription')
        or public.user_has_permission('subscriptions.view')
        or public.user_has_permission('billing.view_own')
      )
    );
$$;

create or replace function public.create_company_commercial_request_v1(
  p_company_id uuid,
  p_request_type text,
  p_payload jsonb,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type text := lower(trim(coalesce(p_request_type, '')));
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_target text;
  v_company public.companies%rowtype;
  v_row public.company_commercial_requests%rowtype;
  v_plan public.plans%rowtype;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;
  if not public._can_request_company_commercial(p_company_id) then
    raise exception 'Insufficient permissions';
  end if;
  if v_type not in ('feature', 'usage_limit', 'resource_limit', 'package_upgrade') then
    raise exception 'invalid_request_type';
  end if;

  select * into v_company from public.companies where id = p_company_id;
  if not found then
    raise exception 'company_not_found';
  end if;
  if coalesce(v_company.approval_status, 'approved') <> 'approved' then
    raise exception 'Company must be approved';
  end if;

  if v_type = 'feature' then
    v_target := nullif(trim(coalesce(v_payload->>'feature_code', '')), '');
    if v_target is null or not exists (
      select 1 from public.feature_definitions d where d.code = v_target and d.is_active = true
    ) then
      raise exception 'unknown_feature_code';
    end if;
  elsif v_type = 'usage_limit' then
    v_target := nullif(trim(coalesce(v_payload->>'metric_code', '')), '');
    if v_target is null or not exists (
      select 1 from public.usage_metric_definitions d where d.code = v_target and d.is_active = true
    ) then
      raise exception 'unknown_metric_code';
    end if;
    if coalesce((v_payload->>'is_unlimited')::boolean, false) is not true
       and coalesce(nullif(v_payload->>'included_quantity', '')::numeric, 0) <= 0 then
      raise exception 'usage_limit_required';
    end if;
  elsif v_type = 'resource_limit' then
    v_target := nullif(trim(coalesce(v_payload->>'resource', '')), '');
    if v_target not in ('users', 'branches') then
      raise exception 'invalid_resource';
    end if;
    if coalesce(nullif(v_payload->>'requested_limit', '')::integer, 0) <= 0 then
      raise exception 'resource_limit_required';
    end if;
  else
    v_target := nullif(trim(coalesce(v_payload->>'plan_id', '')), '');
    if v_target is null then
      raise exception 'plan_required';
    end if;
    select * into v_plan from public.plans where id = v_target::uuid and is_active = true;
    if not found then
      raise exception 'Package not found or inactive';
    end if;
  end if;

  insert into public.company_commercial_requests (
    company_id, request_type, target_key, payload, reason, requested_by
  ) values (
    p_company_id, v_type, v_target, v_payload, nullif(trim(coalesce(p_reason, '')), ''), auth.uid()
  )
  returning * into v_row;

  perform public._notify_platform_company_event_v1(
    p_company_id,
    'notifications.events.companyRequestCreated.title',
    'notifications.events.companyRequestCreated.message',
    'info',
    '/dashboard/companies?tab=requests',
    jsonb_build_object('requestType', v_type, 'requestId', v_row.id),
    false
  );

  return to_jsonb(v_row);
exception
  when unique_violation then
    raise exception 'pending_request_exists';
end;
$$;

create or replace function public.cancel_company_commercial_request_v1(p_request_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.company_commercial_requests%rowtype;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;

  select * into v_row from public.company_commercial_requests where id = p_request_id for update;
  if not found then
    raise exception 'request_not_found';
  end if;
  if not public._can_request_company_commercial(v_row.company_id) then
    raise exception 'Insufficient permissions';
  end if;
  if v_row.status <> 'pending' then
    raise exception 'request_not_pending';
  end if;

  update public.company_commercial_requests
  set status = 'cancelled', updated_at = now()
  where id = p_request_id
  returning * into v_row;

  return to_jsonb(v_row);
end;
$$;

create or replace function public.review_company_commercial_request_v1(
  p_request_id uuid,
  p_decision text,
  p_admin_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_decision text := lower(trim(coalesce(p_decision, '')));
  v_row public.company_commercial_requests%rowtype;
  v_limits public.company_resource_limits%rowtype;
  v_requested integer;
  v_users integer;
  v_branches integer;
begin
  if auth.role() <> 'service_role' and not public.is_super_admin() then
    raise exception 'Insufficient permissions';
  end if;
  if v_decision not in ('approved', 'rejected') then
    raise exception 'invalid_decision';
  end if;

  select * into v_row from public.company_commercial_requests where id = p_request_id for update;
  if not found then
    raise exception 'request_not_found';
  end if;
  if v_row.status <> 'pending' then
    raise exception 'request_not_pending';
  end if;

  if v_decision = 'approved' then
    if v_row.request_type = 'feature' then
      perform public.set_company_feature_grant(
        v_row.company_id,
        v_row.target_key,
        true,
        'manual',
        now(),
        null,
        coalesce(v_row.reason, 'Approved company request'),
        'Approved company feature request'
      );
    elsif v_row.request_type = 'usage_limit' then
      perform public.upsert_company_usage_limit_overrides_v1(
        v_row.company_id,
        jsonb_build_array(jsonb_build_object(
          'metric_code', v_row.target_key,
          'included_quantity', v_row.payload->>'included_quantity',
          'is_unlimited', coalesce((v_row.payload->>'is_unlimited')::boolean, false),
          'notes', coalesce(p_admin_note, v_row.reason, 'Approved company request')
        ))
      );
    elsif v_row.request_type = 'resource_limit' then
      v_requested := (v_row.payload->>'requested_limit')::integer;
      select * into v_limits from public.company_resource_limits where company_id = v_row.company_id;
      v_users := v_limits.max_users;
      v_branches := v_limits.max_branches;
      if v_row.target_key = 'users' then
        if v_requested < public._count_occupying_users(v_row.company_id) then
          raise exception 'resource_limit_below_usage';
        end if;
        v_users := v_requested;
      else
        if v_requested < public._count_occupying_branches(v_row.company_id) then
          raise exception 'resource_limit_below_usage';
        end if;
        v_branches := v_requested;
      end if;
      perform public.set_company_resource_limits_v1(v_row.company_id, v_users, v_branches, 'contract');
    end if;
  end if;

  update public.company_commercial_requests
  set status = v_decision,
      admin_note = nullif(trim(coalesce(p_admin_note, '')), ''),
      reviewed_by = auth.uid(),
      reviewed_at = now(),
      updated_at = now()
  where id = p_request_id
  returning * into v_row;

  if v_row.requested_by is not null then
    perform public.insert_notification(
      v_row.company_id,
      v_row.requested_by,
      case when v_decision = 'approved'
        then 'notifications.events.companyRequestApproved.title'
        else 'notifications.events.companyRequestRejected.title'
      end,
      jsonb_build_object(
        'messageKey', case when v_decision = 'approved'
          then 'notifications.events.companyRequestApproved.message'
          else 'notifications.events.companyRequestRejected.message'
        end,
        'params', jsonb_build_object(
          'requestType', v_row.request_type,
          'navigationTarget', '/dashboard/workspace?tab=requests'
        )
      )::text,
      case when v_decision = 'approved' then 'success' else 'warning' end,
      'subscription'
    );
  end if;

  return to_jsonb(v_row) || jsonb_build_object(
    'package_unchanged', v_row.request_type = 'package_upgrade'
  );
end;
$$;

create or replace function public.list_company_commercial_requests_v1(
  p_company_id uuid default null,
  p_status text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_rows jsonb;
begin
  if auth.uid() is null and auth.role() <> 'service_role' then
    raise exception 'not_authenticated';
  end if;
  if p_company_id is null and not public.is_super_admin() and auth.role() <> 'service_role' then
    raise exception 'Insufficient permissions';
  end if;
  if p_company_id is not null
     and not public.is_super_admin()
     and auth.role() <> 'service_role'
     and public.current_company_id() is distinct from p_company_id then
    raise exception 'Insufficient permissions';
  end if;

  select coalesce(jsonb_agg(item order by item->>'created_at' desc), '[]'::jsonb)
    into v_rows
  from (
    select jsonb_build_object(
      'id', r.id,
      'company_id', r.company_id,
      'company_name', c.name,
      'request_type', r.request_type,
      'target_key', r.target_key,
      'payload', r.payload,
      'reason', r.reason,
      'status', r.status,
      'admin_note', r.admin_note,
      'requested_by', r.requested_by,
      'reviewed_by', r.reviewed_by,
      'reviewed_at', r.reviewed_at,
      'created_at', r.created_at
    ) as item
    from public.company_commercial_requests r
    join public.companies c on c.id = r.company_id
    where (p_company_id is null or r.company_id = p_company_id)
      and (p_status is null or r.status = p_status)
    order by r.created_at desc
    limit 200
  ) listed;

  return v_rows;
end;
$$;

create or replace function public.get_company_commercial_request_options_v1(p_company_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public._can_request_company_commercial(p_company_id)
     and not public.is_super_admin()
     and auth.role() <> 'service_role' then
    raise exception 'Insufficient permissions';
  end if;

  return jsonb_build_object(
    'features', coalesce((
      select jsonb_agg(jsonb_build_object('code', d.code, 'label', d.label) order by d.sort_order, d.code)
      from public.feature_definitions d
      where d.is_active = true
    ), '[]'::jsonb),
    'metrics', coalesce((
      select jsonb_agg(jsonb_build_object('code', d.code, 'label', coalesce(d.label, d.code)) order by d.code)
      from public.usage_metric_definitions d
      where d.is_active = true
    ), '[]'::jsonb),
    'plans', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id,
        'code', p.code,
        'name', coalesce(p.display_name, p.name)
      ) order by p.price_monthly nulls last, p.code)
      from public.plans p
      where p.is_active = true
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public._commercial_terms_match_plan(uuid, uuid) from public, anon, authenticated;
revoke all on function public._apply_company_package_price_v1(uuid, uuid, text, text, numeric) from public, anon, authenticated;
revoke all on function public._notify_platform_company_event_v1(uuid, text, text, text, text, jsonb, boolean) from public, anon, authenticated;
revoke all on function public._can_request_company_commercial(uuid) from public, anon;
grant execute on function public._can_request_company_commercial(uuid) to authenticated, service_role;

revoke all on function public.create_company_commercial_request_v1(uuid, text, jsonb, text) from public, anon;
revoke all on function public.cancel_company_commercial_request_v1(uuid) from public, anon;
revoke all on function public.review_company_commercial_request_v1(uuid, text, text) from public, anon;
revoke all on function public.list_company_commercial_requests_v1(uuid, text) from public, anon;
revoke all on function public.get_company_commercial_request_options_v1(uuid) from public, anon;

grant execute on function public.create_company_commercial_request_v1(uuid, text, jsonb, text) to authenticated, service_role;
grant execute on function public.cancel_company_commercial_request_v1(uuid) to authenticated, service_role;
grant execute on function public.review_company_commercial_request_v1(uuid, text, text) to authenticated, service_role;
grant execute on function public.list_company_commercial_requests_v1(uuid, text) to authenticated, service_role;
grant execute on function public.get_company_commercial_request_options_v1(uuid) to authenticated, service_role;

grant execute on function public.renew_company_subscription_v1(uuid, uuid, text, numeric, text, text, numeric, numeric) to authenticated, service_role;
grant execute on function public.preview_company_renewal_v1(uuid, uuid, text) to authenticated, service_role;
grant execute on function public.apply_due_scheduled_company_packages_v1(integer) to authenticated, service_role;
grant execute on function public.change_company_package_v1(uuid, uuid, text) to authenticated, service_role;
grant execute on function public.resolve_company_payable_amount(uuid) to authenticated, service_role;
grant execute on function public.upsert_company_commercial_terms_v1(uuid, text, numeric, numeric, numeric, text, text) to authenticated, service_role;
