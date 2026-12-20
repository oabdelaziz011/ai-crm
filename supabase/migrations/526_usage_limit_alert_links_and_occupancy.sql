-- Usage alerts carry a details link, and storage/user occupancy also emit 70/100 alerts.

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
  v_message_key text;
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
      v_message_key := 'notifications.events.usageLimitReached.message';
      v_type := 'error';
    else
      v_title := 'notifications.events.usageLimitNear.title';
      v_message_key := 'notifications.events.usageLimitNear.message';
      v_type := 'warning';
    end if;

    v_message := jsonb_build_object(
      'messageKey', v_message_key,
      'params', jsonb_build_object(
        'companyName', coalesce(v_company_name, ''),
        'metric', p_metric,
        'percent', round(v_ratio)::text,
        'companyId', p_company_id::text,
        'navigationTarget', '/dashboard/workspace'
      )
    )::text;

    insert into public.notifications (company_id, user_id, title, message, type, category)
    values (p_company_id, null, v_title, v_message, v_type, 'subscription');

    v_message := jsonb_build_object(
      'messageKey', v_message_key,
      'params', jsonb_build_object(
        'companyName', coalesce(v_company_name, ''),
        'metric', p_metric,
        'percent', round(v_ratio)::text,
        'companyId', p_company_id::text,
        'navigationTarget', '/dashboard/companies'
      )
    )::text;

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

create or replace function public.trg_storage_objects_usage_alerts()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
  v_company uuid;
begin
  v_name := coalesce(new.name, old.name);
  begin
    v_company := split_part(coalesce(v_name, ''), '/', 1)::uuid;
  exception when others then
    return coalesce(new, old);
  end;
  if v_company is not null then
    perform public.emit_usage_limit_alerts(v_company, 'storage_bytes');
  end if;
  return coalesce(new, old);
end;
$$;

drop trigger if exists trg_storage_objects_usage_alerts on storage.objects;
create trigger trg_storage_objects_usage_alerts
  after insert or update or delete on storage.objects
  for each row
  execute procedure public.trg_storage_objects_usage_alerts();

create or replace function public.trg_profiles_usage_alerts()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if old.company_id is not null then
      perform public.emit_usage_limit_alerts(old.company_id, 'users');
    end if;
    return old;
  end if;

  if new.company_id is not null then
    perform public.emit_usage_limit_alerts(new.company_id, 'users');
  end if;
  if tg_op = 'UPDATE' and old.company_id is distinct from new.company_id and old.company_id is not null then
    perform public.emit_usage_limit_alerts(old.company_id, 'users');
  end if;
  return new;
end;
$$;

drop trigger if exists trg_profiles_usage_alerts on public.profiles;
create trigger trg_profiles_usage_alerts
  after insert or update of company_id, is_active or delete on public.profiles
  for each row
  execute procedure public.trg_profiles_usage_alerts();

revoke all on function public.emit_usage_limit_alerts(uuid, text) from public, anon;
