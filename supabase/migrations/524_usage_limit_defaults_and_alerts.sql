-- Package usage defaults, live usage status, and 70/100 percent alerts.
-- Does not change catalog prices. Overage remains unbilled.

create table if not exists public.usage_limit_alert_log (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  metric_code text not null,
  threshold integer not null check (threshold in (70, 100)),
  billing_period text not null,
  created_at timestamptz not null default now(),
  unique (company_id, metric_code, threshold, billing_period)
);

alter table public.usage_limit_alert_log enable row level security;
revoke all on table public.usage_limit_alert_log from anon, public;
grant select on table public.usage_limit_alert_log to authenticated, service_role;

create or replace function public.package_usage_default_quantity(
  p_plan_code text,
  p_trial boolean,
  p_metric text
)
returns numeric
language plpgsql
immutable
as $$
declare
  v_code text := lower(coalesce(p_plan_code, ''));
  v_package text;
begin
  if p_trial then
    v_package := 'trial';
  elsif v_code in ('basic', 'starter') or v_code like 'basic%' or v_code like 'starter%' then
    v_package := 'basic';
  elsif v_code in ('pro', 'growth') or v_code like 'pro%' or v_code like 'growth%' then
    v_package := 'pro';
  elsif v_code = 'enterprise' or v_code like 'enterprise%' then
    v_package := 'enterprise';
  else
    return null;
  end if;

  return case v_package
    when 'trial' then case p_metric
      when 'ai_tokens' then 25000
      when 'storage_bytes' then 1073741824
      when 'api_calls' then 1000
      when 'users' then 5
      when 'emails_sent' then 50
      when 'ai_email_routing' then 40
      when 'ai_employee_email' then 10
      when 'whatsapp_messages' then 100
      when 'sms_sent' then 0
      else null end
    when 'basic' then case p_metric
      when 'ai_tokens' then 50000
      when 'storage_bytes' then 5368709120
      when 'api_calls' then 5000
      when 'users' then 5
      when 'emails_sent' then 500
      when 'ai_email_routing' then 150
      when 'ai_employee_email' then 50
      when 'whatsapp_messages' then 1000
      when 'sms_sent' then 0
      else null end
    when 'pro' then case p_metric
      when 'ai_tokens' then 250000
      when 'storage_bytes' then 16106127360
      when 'api_calls' then 25000
      when 'users' then 25
      when 'emails_sent' then 3000
      when 'ai_email_routing' then 800
      when 'ai_employee_email' then 300
      when 'whatsapp_messages' then 5000
      when 'sms_sent' then 0
      else null end
    when 'enterprise' then case p_metric
      when 'ai_tokens' then 750000
      when 'storage_bytes' then 26843545600
      when 'api_calls' then 100000
      when 'users' then 50
      when 'emails_sent' then 10000
      when 'ai_email_routing' then 3000
      when 'ai_employee_email' then 1000
      when 'whatsapp_messages' then 15000
      when 'sms_sent' then 0
      else null end
    else null
  end;
end;
$$;

create or replace function public.company_effective_usage_limit(
  p_company_id uuid,
  p_metric text
)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_override public.company_usage_limit_overrides%rowtype;
  v_plan_code text;
  v_trial boolean := false;
begin
  select * into v_override
  from public.company_usage_limit_overrides
  where company_id = p_company_id
    and metric_code = p_metric
    and is_active = true;

  if found then
    if v_override.is_unlimited then
      return null;
    end if;
    if v_override.included_quantity is not null then
      return v_override.included_quantity;
    end if;
  end if;

  select lower(coalesce(p.code, c.subscription_plan, '')),
         coalesce(s.status = 'trialing', c.subscription_status = 'trialing', c.status = 'Trial', false)
    into v_plan_code, v_trial
  from public.companies c
  left join public.company_subscriptions s on s.company_id = c.id
  left join public.plans p on p.id = coalesce(s.plan_id, c.plan_id)
  where c.id = p_company_id;

  return public.package_usage_default_quantity(v_plan_code, v_trial, p_metric);
end;
$$;

create or replace function public.company_metric_usage_quantity(
  p_company_id uuid,
  p_metric text
)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_usage numeric := 0;
  v_period text := to_char(now() at time zone 'utc', 'YYYY-MM');
begin
  if p_metric = 'users' then
    return public._count_occupying_users(p_company_id);
  end if;

  if p_metric = 'storage_bytes' then
    select coalesce(sum((metadata->>'size')::bigint), 0)
      into v_usage
    from storage.objects
    where split_part(name, '/', 1) = p_company_id::text;
    return coalesce(v_usage, 0);
  end if;

  select coalesce(sum(quantity), 0)
    into v_usage
  from public.usage_records
  where company_id = p_company_id
    and metric_code = p_metric
    and billing_period = v_period;

  return coalesce(v_usage, 0);
end;
$$;

create or replace function public.emit_usage_limit_alerts(
  p_company_id uuid,
  p_metric text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limit numeric;
  v_usage numeric;
  v_ratio numeric;
  v_threshold integer;
  v_period text := to_char(now() at time zone 'utc', 'YYYY-MM');
  v_company_name text;
  v_admin record;
  v_inserted integer;
  v_title text;
  v_message text;
  v_type text;
begin
  if p_company_id is null or p_metric is null then
    return;
  end if;

  v_limit := public.company_effective_usage_limit(p_company_id, p_metric);
  if v_limit is null then
    return;
  end if;

  v_usage := public.company_metric_usage_quantity(p_company_id, p_metric);
  if v_limit <= 0 then
    v_ratio := case when v_usage > 0 then 100 else 0 end;
  else
    v_ratio := (v_usage / v_limit) * 100;
  end if;

  select name into v_company_name from public.companies where id = p_company_id;

  foreach v_threshold in array array[70, 100]
  loop
    if v_ratio < v_threshold then
      continue;
    end if;

    insert into public.usage_limit_alert_log (company_id, metric_code, threshold, billing_period)
    values (p_company_id, p_metric, v_threshold, v_period)
    on conflict (company_id, metric_code, threshold, billing_period) do nothing;

    get diagnostics v_inserted = row_count;
    if v_inserted = 0 then
      continue;
    end if;

    if v_threshold >= 100 then
      v_title := 'notifications.events.usageLimitReached.title';
      v_type := 'error';
    else
      v_title := 'notifications.events.usageLimitNear.title';
      v_type := 'warning';
    end if;

    v_message := jsonb_build_object(
      'messageKey', case when v_threshold >= 100
        then 'notifications.events.usageLimitReached.message'
        else 'notifications.events.usageLimitNear.message' end,
      'params', jsonb_build_object(
        'companyName', coalesce(v_company_name, ''),
        'metric', p_metric,
        'percent', round(v_ratio)::text,
        'href', '/dashboard/companies'
      )
    )::text;

    insert into public.notifications (company_id, user_id, title, message, type, category)
    values (p_company_id, null, v_title, v_message, v_type, 'subscription');

    for v_admin in
      select id, company_id
      from public.profiles
      where is_super_admin = true
        and company_id is not null
    loop
      insert into public.notifications (company_id, user_id, title, message, type, category)
      values (v_admin.company_id, v_admin.id, v_title, v_message, v_type, 'system');
    end loop;
  end loop;
end;
$$;

create or replace function public.trg_usage_records_limit_alerts()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.emit_usage_limit_alerts(new.company_id, new.metric_code);
  return new;
end;
$$;

drop trigger if exists trg_usage_records_limit_alerts on public.usage_records;
create trigger trg_usage_records_limit_alerts
  after insert on public.usage_records
  for each row
  execute procedure public.trg_usage_records_limit_alerts();

create or replace function public.get_company_usage_status_v1(p_company_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_metric text;
  v_limit numeric;
  v_usage numeric;
  v_rows jsonb := '[]'::jsonb;
  v_model text;
begin
  if p_company_id is null then
    raise exception 'company_id_required';
  end if;

  if auth.role() <> 'service_role'
     and not public.is_super_admin()
     and public.current_company_id() is distinct from p_company_id then
    raise exception 'Insufficient permissions';
  end if;

  foreach v_metric in array array[
    'ai_tokens','storage_bytes','api_calls','users','emails_sent',
    'ai_email_routing','ai_employee_email','whatsapp_messages','sms_sent'
  ]
  loop
    perform public.emit_usage_limit_alerts(p_company_id, v_metric);
  end loop;

  select configuration->>'model'
    into v_model
  from public.ai_provider_connections
  where company_id = p_company_id
    and deleted_at is null
    and is_enabled = true
  order by is_default desc, updated_at desc
  limit 1;

  foreach v_metric in array array[
    'ai_tokens','storage_bytes','api_calls','users','emails_sent',
    'ai_email_routing','ai_employee_email','whatsapp_messages','sms_sent'
  ]
  loop
    v_limit := public.company_effective_usage_limit(p_company_id, v_metric);
    v_usage := public.company_metric_usage_quantity(p_company_id, v_metric);
    v_rows := v_rows || jsonb_build_array(jsonb_build_object(
      'metric_code', v_metric,
      'used', v_usage,
      'limit', v_limit,
      'unlimited', v_limit is null,
      'percent', case
        when v_limit is null then null
        when v_limit <= 0 then case when v_usage > 0 then 100 else 0 end
        else round((v_usage / v_limit) * 100, 1)
      end
    ));
  end loop;

  return jsonb_build_object(
    'company_id', p_company_id,
    'model', v_model,
    'metrics', v_rows
  );
end;
$$;

create or replace function public.list_company_usage_alerts_v1()
returns table(company_id uuid, alert_level text, max_percent numeric)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.role() <> 'service_role' and not public.is_super_admin() then
    raise exception 'Insufficient permissions';
  end if;

  return query
  with metrics as (
    select c.id as company_id, m.metric_code,
      public.company_effective_usage_limit(c.id, m.metric_code) as limit_qty,
      public.company_metric_usage_quantity(c.id, m.metric_code) as used_qty
    from public.companies c
    cross join unnest(array[
      'ai_tokens','storage_bytes','api_calls','users','emails_sent',
      'ai_email_routing','ai_employee_email','whatsapp_messages','sms_sent'
    ]) as m(metric_code)
    where c.company_type is distinct from 'platform'
  ),
  scored as (
    select
      metrics.company_id,
      bool_or(limit_qty is null) as missing_limit,
      max(
        case
          when limit_qty is null then 100
          when limit_qty <= 0 then case when used_qty > 0 then 100 else 0 end
          else (used_qty / limit_qty) * 100
        end
      ) as max_percent
    from metrics
    group by metrics.company_id
  )
  select
    scored.company_id,
    case
      when scored.missing_limit then 'unlimited'
      when scored.max_percent >= 100 then 'reached'
      when scored.max_percent >= 70 then 'near'
      else 'ok'
    end,
    scored.max_percent
  from scored
  where scored.missing_limit or scored.max_percent >= 70;
end;
$$;

create or replace function public.assert_company_storage_quota_v1(
  p_company_id uuid,
  p_additional_bytes bigint
)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_limit numeric;
  v_used numeric;
begin
  if p_company_id is null then
    raise exception 'company_id_required';
  end if;
  if auth.role() <> 'service_role'
     and not public.is_super_admin()
     and public.current_company_id() is distinct from p_company_id then
    raise exception 'Insufficient permissions';
  end if;

  v_limit := public.company_effective_usage_limit(p_company_id, 'storage_bytes');
  if v_limit is null then
    return;
  end if;
  v_used := public.company_metric_usage_quantity(p_company_id, 'storage_bytes');
  if v_used + greatest(coalesce(p_additional_bytes, 0), 0) > v_limit then
    raise exception 'storage_quota_exceeded';
  end if;
end;
$$;

revoke all on function public.package_usage_default_quantity(text, boolean, text) from public, anon;
revoke all on function public.company_effective_usage_limit(uuid, text) from public, anon;
revoke all on function public.company_metric_usage_quantity(uuid, text) from public, anon;
revoke all on function public.emit_usage_limit_alerts(uuid, text) from public, anon;
revoke all on function public.get_company_usage_status_v1(uuid) from public, anon;
revoke all on function public.list_company_usage_alerts_v1() from public, anon;
revoke all on function public.assert_company_storage_quota_v1(uuid, bigint) from public, anon;

grant execute on function public.get_company_usage_status_v1(uuid) to authenticated, service_role;
grant execute on function public.list_company_usage_alerts_v1() to authenticated, service_role;
grant execute on function public.assert_company_storage_quota_v1(uuid, bigint) to authenticated, service_role;
grant execute on function public.company_effective_usage_limit(uuid, text) to service_role;
grant execute on function public.company_metric_usage_quantity(uuid, text) to service_role;
