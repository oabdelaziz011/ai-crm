-- Company review stores the agreed package, cycle, price, and trial length.
-- Trial companies stay trialing until the agreed period ends or payment converts them.
-- The payable amount remains company_commercial_terms via resolve_company_payable_amount.

create or replace function internal.apply_company_review_access_v1(
  p_company_id uuid,
  p_billing_cycle text,
  p_trial_days integer
)
returns jsonb
language plpgsql
security definer
set search_path to internal, public
as $$
declare
  v_cycle text := lower(trim(coalesce(p_billing_cycle, '')));
  v_days integer := coalesce(p_trial_days, 0);
  v_sub public.company_subscriptions%rowtype;
  v_now timestamptz := now();
  v_trial_ends timestamptz;
  v_period_end timestamptz;
  v_status text;
begin
  if auth.role() <> 'authenticated' and auth.role() <> 'service_role' then
    raise exception 'Authentication required';
  end if;

  if auth.role() <> 'service_role' and not public.is_super_admin() then
    raise exception 'Insufficient permissions to configure company commercial access';
  end if;

  if p_company_id is null then
    raise exception 'company_id_required';
  end if;

  if v_cycle not in ('monthly', 'yearly') then
    raise exception 'invalid_billing_cycle';
  end if;

  if v_days < 0 or v_days > 365 then
    raise exception 'invalid_trial_days';
  end if;

  select * into v_sub
  from public.company_subscriptions
  where company_id = p_company_id
  for update;

  if not found then
    raise exception 'subscription_not_found';
  end if;

  -- Package assignment during review creates an active subscription.
  -- Starting the agreed trial is allowed only while that company is still pending.
  if v_days > 0 and v_sub.status = 'active' then
    if not exists (
      select 1
      from public.companies
      where id = p_company_id
        and approval_status = 'pending'
    ) then
      raise exception 'review_trial_requires_pending_company';
    end if;
    perform set_config('valueor.review_trial_start', 'on', true);
  end if;

  if v_days > 0 then
    v_status := 'trialing';
    v_trial_ends := v_now + make_interval(days => v_days);
    v_period_end := v_trial_ends;
  else
    v_status := 'active';
    v_trial_ends := null;
    v_period_end := case
      when v_cycle = 'yearly' then v_now + interval '1 year'
      else v_now + interval '1 month'
    end;
  end if;

  update public.company_subscriptions
  set
    billing_cycle = v_cycle,
    status = v_status,
    trial_ends_at = v_trial_ends,
    current_period_start = v_now,
    current_period_end = v_period_end,
    next_renewal_at = case when coalesce(auto_renewal, true) then v_period_end else null end,
    updated_at = v_now
  where id = v_sub.id;

  if v_days > 0 then
    update public.company_feature_overrides
    set expires_at = v_trial_ends,
        updated_at = v_now
    where company_id = p_company_id
      and source = 'trial'
      and is_active = true;
  else
    update public.company_feature_overrides
    set is_active = false,
        expires_at = v_now,
        updated_at = v_now
    where company_id = p_company_id
      and source = 'trial'
      and is_active = true;
  end if;

  perform public.sync_company_subscription_denormalized(p_company_id);

  update public.companies
  set
    billing_cycle = v_cycle,
    updated_at = v_now
  where id = p_company_id;

  perform public.write_billing_audit_log(
    case when v_days > 0 then 'trial_started' else 'subscription_activated' end,
    p_company_id,
    jsonb_build_object(
      'status', v_sub.status,
      'billing_cycle', v_sub.billing_cycle,
      'trial_ends_at', v_sub.trial_ends_at
    ),
    jsonb_build_object(
      'status', v_status,
      'billing_cycle', v_cycle,
      'trial_days', v_days,
      'trial_ends_at', v_trial_ends
    ),
    'manual',
    jsonb_build_object('source', 'apply_company_review_access_v1')
  );

  return jsonb_build_object(
    'company_id', p_company_id,
    'status', v_status,
    'billing_cycle', v_cycle,
    'trial_days', v_days,
    'trial_ends_at', v_trial_ends
  );
end;
$$;

create or replace function public.apply_company_review_access_v1(
  p_company_id uuid,
  p_billing_cycle text,
  p_trial_days integer
)
returns jsonb
language sql
security invoker
set search_path to public, internal
as $$
  select internal.apply_company_review_access_v1(p_company_id, p_billing_cycle, p_trial_days);
$$;

revoke all on function internal.apply_company_review_access_v1(uuid, text, integer) from public;
revoke all on function public.apply_company_review_access_v1(uuid, text, integer) from public;
grant execute on function internal.apply_company_review_access_v1(uuid, text, integer) to authenticated, service_role;
grant execute on function public.apply_company_review_access_v1(uuid, text, integer) to authenticated, service_role;

comment on function public.apply_company_review_access_v1(uuid, text, integer) is
  'Applies the reviewed billing cycle and trial length after package assignment. Price stays on company commercial terms.';

create or replace function public._company_subscriptions_status_transition_guard()
returns trigger
language plpgsql
security definer
set search_path to public
as $$
begin
  if tg_op = 'UPDATE'
     and new.status is distinct from old.status then
    if not (
      old.status = 'active'
      and new.status = 'trialing'
      and current_setting('valueor.review_trial_start', true) = 'on'
      and (auth.role() = 'service_role' or public.is_super_admin())
    ) then
      perform public.assert_subscription_status_transition(old.status, new.status);
    end if;
  end if;
  return new;
end;
$$;
