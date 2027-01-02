-- =============================================================================
-- 629 — Customer restaurant orders must fall inside the branch schedule.
-- Uses restaurant_branch_settings.hours and branches.timezone.
-- POS orders are unchanged. Prices, fees, and payment settings are unchanged.
-- =============================================================================

create or replace function internal.restaurant_clock_minutes(p_value text)
returns integer
language sql
immutable
as $$
  select case
    when p_value ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      then (substr(p_value, 1, 2)::integer * 60) + substr(p_value, 4, 2)::integer
    else null
  end;
$$;

create or replace function internal.restaurant_weekday_name(p_local timestamp)
returns text
language sql
immutable
as $$
  select (array['sunday','monday','tuesday','wednesday','thursday','friday','saturday'])
    [extract(dow from p_local)::integer + 1];
$$;

create or replace function internal.restaurant_period_open_at(
  p_open text,
  p_close text,
  p_minutes integer
)
returns boolean
language sql
immutable
as $$
  select case
    when internal.restaurant_clock_minutes(p_open) is null
      or internal.restaurant_clock_minutes(p_close) is null
      or internal.restaurant_clock_minutes(p_open) = internal.restaurant_clock_minutes(p_close)
      then false
    when internal.restaurant_clock_minutes(p_close) > internal.restaurant_clock_minutes(p_open) then
      case
        when p_close = '23:59' then
          p_minutes >= internal.restaurant_clock_minutes(p_open)
          and p_minutes <= internal.restaurant_clock_minutes(p_close)
        else
          p_minutes >= internal.restaurant_clock_minutes(p_open)
          and p_minutes < internal.restaurant_clock_minutes(p_close)
      end
    else
      p_minutes >= internal.restaurant_clock_minutes(p_open)
      or p_minutes < internal.restaurant_clock_minutes(p_close)
  end;
$$;

create or replace function internal.restaurant_day_periods(p_day jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when p_day is null or jsonb_typeof(p_day) <> 'object' then '[]'::jsonb
    when coalesce((p_day ->> 'closed')::boolean, false) then '[]'::jsonb
    when jsonb_typeof(p_day -> 'periods') = 'array' and jsonb_array_length(p_day -> 'periods') > 0
      then p_day -> 'periods'
    else jsonb_build_array(jsonb_build_object('open', p_day ->> 'open', 'close', p_day ->> 'close'))
  end;
$$;

create or replace function internal.restaurant_hours_open_at(
  p_hours jsonb,
  p_timezone text,
  p_at timestamptz default now()
)
returns boolean
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_local timestamp;
  v_weekday text;
  v_minutes integer;
  v_day jsonb;
  v_prev jsonb;
  v_period jsonb;
begin
  if nullif(btrim(coalesce(p_timezone, '')), '') is null
     or p_hours is null
     or p_hours = '{}'::jsonb then
    return false;
  end if;

  begin
    v_local := p_at at time zone p_timezone;
  exception when others then
    return false;
  end;

  v_weekday := internal.restaurant_weekday_name(v_local);
  v_minutes := (extract(hour from v_local)::integer * 60) + extract(minute from v_local)::integer;
  v_day := p_hours -> v_weekday;
  if v_day is not null and jsonb_typeof(v_day) = 'object' then
    for v_period in select value from jsonb_array_elements(internal.restaurant_day_periods(v_day))
    loop
      if internal.restaurant_period_open_at(v_period ->> 'open', v_period ->> 'close', v_minutes) then
        return true;
      end if;
    end loop;
  end if;

  v_prev := p_hours -> internal.restaurant_weekday_name(v_local - interval '1 day');
  if v_prev is null or jsonb_typeof(v_prev) <> 'object' then
    return false;
  end if;
  for v_period in select value from jsonb_array_elements(internal.restaurant_day_periods(v_prev))
  loop
    if internal.restaurant_clock_minutes(v_period ->> 'open') is not null
       and internal.restaurant_clock_minutes(v_period ->> 'close') is not null
       and internal.restaurant_clock_minutes(v_period ->> 'close') < internal.restaurant_clock_minutes(v_period ->> 'open')
       and v_minutes < internal.restaurant_clock_minutes(v_period ->> 'close') then
      return true;
    end if;
  end loop;
  return false;
end;
$$;

create or replace function internal.restaurant_branch_open_at(
  p_company_id uuid,
  p_branch_id uuid,
  p_at timestamptz default now()
)
returns boolean
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_timezone text;
  v_hours jsonb;
begin
  select nullif(btrim(coalesce(b.timezone, '')), ''), bs.hours
    into v_timezone, v_hours
  from public.branches b
  join public.restaurant_branch_settings bs
    on bs.branch_id = b.id
   and bs.company_id = b.company_id
  where b.id = p_branch_id
    and b.company_id = p_company_id
    and b.deleted_at is null
    and b.status = 'active';

  return internal.restaurant_hours_open_at(v_hours, v_timezone, p_at);
end;
$$;

create or replace function internal.restaurant_orders_hours_guard()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_enabled boolean := false;
  v_status text;
  v_accepting boolean := false;
begin
  if new.source_channel in ('whatsapp', 'messenger', 'instagram', 'website') then
    if not internal.restaurant_module_enabled(new.company_id) then
      raise exception 'module_disabled';
    end if;
    select coalesce(s.enabled, false), s.status
      into v_enabled, v_status
    from public.restaurant_settings s
    where s.company_id = new.company_id;
    if not coalesce(v_enabled, false) or coalesce(v_status, '') <> 'active' then
      raise exception 'module_disabled';
    end if;
    select coalesce(bs.accepting_orders, false)
      into v_accepting
    from public.restaurant_branch_settings bs
    where bs.company_id = new.company_id
      and bs.branch_id = new.branch_id;
    if not coalesce(v_accepting, false) then
      raise exception 'branch_not_accepting';
    end if;
    if not internal.restaurant_branch_open_at(new.company_id, new.branch_id, coalesce(new.created_at, now())) then
      raise exception 'restaurant_closed';
    end if;
    if new.fulfillment_method = 'pickup' and not exists (
      select 1 from public.restaurant_branch_settings bs
      where bs.company_id = new.company_id and bs.branch_id = new.branch_id and bs.pickup_enabled
    ) then
      raise exception 'pickup_disabled';
    end if;
    if new.fulfillment_method = 'delivery' and not exists (
      select 1 from public.restaurant_branch_settings bs
      where bs.company_id = new.company_id and bs.branch_id = new.branch_id and bs.delivery_enabled
    ) then
      raise exception 'delivery_disabled';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists restaurant_orders_hours_guard on public.restaurant_orders;
create trigger restaurant_orders_hours_guard
before insert on public.restaurant_orders
for each row
execute function internal.restaurant_orders_hours_guard();

revoke all on function internal.restaurant_clock_minutes(text) from public, anon, authenticated;
revoke all on function internal.restaurant_weekday_name(timestamp) from public, anon, authenticated;
revoke all on function internal.restaurant_period_open_at(text, text, integer) from public, anon, authenticated;
revoke all on function internal.restaurant_day_periods(jsonb) from public, anon, authenticated;
revoke all on function internal.restaurant_hours_open_at(jsonb, text, timestamptz) from public, anon, authenticated;
revoke all on function internal.restaurant_branch_open_at(uuid, uuid, timestamptz) from public, anon, authenticated;
