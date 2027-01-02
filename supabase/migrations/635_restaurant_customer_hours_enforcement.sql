-- =============================================================================
-- 630 — Customer cart mutations use the same branch-hours policy as order insert.
-- Sources remain restaurant_branch_settings.hours and branches.timezone.
-- POS/internal carts stay unchanged. Prices, fees, and payment settings are unchanged.
-- Missing or invalid schedules fail closed. Cart reads are not blocked.
-- =============================================================================

create or replace function internal.restaurant_customer_order_channel(p_channel text)
returns boolean
language sql
immutable
as $$
  select coalesce(p_channel, '') in ('whatsapp', 'messenger', 'instagram', 'website');
$$;

create or replace function internal.restaurant_period_valid(p_open text, p_close text)
returns boolean
language sql
immutable
as $$
  select internal.restaurant_clock_minutes(p_open) is not null
     and internal.restaurant_clock_minutes(p_close) is not null
     and internal.restaurant_clock_minutes(p_open) <> internal.restaurant_clock_minutes(p_close);
$$;

create or replace function internal.restaurant_day_schedule_valid(p_day jsonb)
returns boolean
language plpgsql
immutable
as $$
declare
  v_period jsonb;
  v_periods jsonb;
begin
  if p_day is null or jsonb_typeof(p_day) <> 'object' then
    return false;
  end if;
  if coalesce((p_day ->> 'closed')::boolean, false) then
    return true;
  end if;
  v_periods := internal.restaurant_day_periods(p_day);
  if jsonb_typeof(v_periods) <> 'array' or jsonb_array_length(v_periods) = 0 then
    return false;
  end if;
  for v_period in select value from jsonb_array_elements(v_periods)
  loop
    if not internal.restaurant_period_valid(v_period ->> 'open', v_period ->> 'close') then
      return false;
    end if;
  end loop;
  return true;
end;
$$;

create or replace function internal.restaurant_hours_status_at(
  p_hours jsonb,
  p_timezone text,
  p_at timestamptz default now()
)
returns text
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
    return 'unavailable';
  end if;

  begin
    v_local := p_at at time zone p_timezone;
  exception when others then
    return 'unavailable';
  end;

  v_weekday := internal.restaurant_weekday_name(v_local);
  v_minutes := (extract(hour from v_local)::integer * 60) + extract(minute from v_local)::integer;
  v_day := p_hours -> v_weekday;
  if v_day is not null then
    if not internal.restaurant_day_schedule_valid(v_day) then
      return 'unavailable';
    end if;
    for v_period in select value from jsonb_array_elements(internal.restaurant_day_periods(v_day))
    loop
      if internal.restaurant_period_open_at(v_period ->> 'open', v_period ->> 'close', v_minutes) then
        return 'open';
      end if;
    end loop;
  end if;

  v_prev := p_hours -> internal.restaurant_weekday_name(v_local - interval '1 day');
  if v_prev is not null and internal.restaurant_day_schedule_valid(v_prev) then
    for v_period in select value from jsonb_array_elements(internal.restaurant_day_periods(v_prev))
    loop
      if internal.restaurant_clock_minutes(v_period ->> 'close') < internal.restaurant_clock_minutes(v_period ->> 'open')
         and v_minutes < internal.restaurant_clock_minutes(v_period ->> 'close') then
        return 'open';
      end if;
    end loop;
  end if;
  return 'closed';
end;
$$;

create or replace function internal.restaurant_hours_open_at(
  p_hours jsonb,
  p_timezone text,
  p_at timestamptz default now()
)
returns boolean
language sql
stable
security definer
set search_path = public, internal
as $$
  select internal.restaurant_hours_status_at(p_hours, p_timezone, p_at) = 'open';
$$;

create or replace function internal.restaurant_branch_schedule_status(
  p_company_id uuid,
  p_branch_id uuid,
  p_at timestamptz default now()
)
returns text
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

  if not found then
    return 'unavailable';
  end if;
  return internal.restaurant_hours_status_at(v_hours, v_timezone, p_at);
end;
$$;

create or replace function internal.restaurant_branch_open_at(
  p_company_id uuid,
  p_branch_id uuid,
  p_at timestamptz default now()
)
returns boolean
language sql
stable
security definer
set search_path = public, internal
as $$
  select internal.restaurant_branch_schedule_status(p_company_id, p_branch_id, p_at) = 'open';
$$;

create or replace function internal.restaurant_assert_customer_ordering_open(
  p_company_id uuid,
  p_branch_id uuid,
  p_source_channel text,
  p_fulfillment_method text default null,
  p_at timestamptz default now()
)
returns void
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_enabled boolean := false;
  v_status text;
  v_accepting boolean := false;
  v_schedule text;
begin
  if not internal.restaurant_customer_order_channel(p_source_channel) then
    return;
  end if;
  if not internal.restaurant_module_enabled(p_company_id) then
    raise exception 'module_disabled';
  end if;
  select coalesce(s.enabled, false), s.status
    into v_enabled, v_status
  from public.restaurant_settings s
  where s.company_id = p_company_id;
  if not coalesce(v_enabled, false) or coalesce(v_status, '') <> 'active' then
    raise exception 'module_disabled';
  end if;
  select coalesce(bs.accepting_orders, false)
    into v_accepting
  from public.restaurant_branch_settings bs
  where bs.company_id = p_company_id
    and bs.branch_id = p_branch_id;
  if not coalesce(v_accepting, false) then
    raise exception 'branch_not_accepting';
  end if;
  v_schedule := internal.restaurant_branch_schedule_status(p_company_id, p_branch_id, p_at);
  if v_schedule = 'unavailable' then
    raise exception 'restaurant_schedule_unavailable';
  end if;
  if v_schedule is distinct from 'open' then
    raise exception 'restaurant_closed';
  end if;
  if p_fulfillment_method = 'pickup' and not exists (
    select 1 from public.restaurant_branch_settings bs
    where bs.company_id = p_company_id and bs.branch_id = p_branch_id and bs.pickup_enabled
  ) then
    raise exception 'pickup_disabled';
  end if;
  if p_fulfillment_method = 'delivery' and not exists (
    select 1 from public.restaurant_branch_settings bs
    where bs.company_id = p_company_id and bs.branch_id = p_branch_id and bs.delivery_enabled
  ) then
    raise exception 'delivery_disabled';
  end if;
end;
$$;

create or replace function internal.restaurant_orders_hours_guard()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  perform internal.restaurant_assert_customer_ordering_open(
    new.company_id,
    new.branch_id,
    new.source_channel,
    new.fulfillment_method,
    coalesce(new.created_at, now())
  );
  return new;
end;
$$;

create or replace function internal.restaurant_carts_hours_guard()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  if tg_op = 'INSERT' then
    perform internal.restaurant_assert_customer_ordering_open(
      new.company_id,
      new.branch_id,
      new.source_channel,
      new.fulfillment_method,
      now()
    );
    return new;
  end if;

  if new.fulfillment_method is distinct from old.fulfillment_method
     or new.delivery_zone_id is distinct from old.delivery_zone_id
     or new.delivery_address is distinct from old.delivery_address
     or new.branch_id is distinct from old.branch_id then
    perform internal.restaurant_assert_customer_ordering_open(
      new.company_id,
      new.branch_id,
      new.source_channel,
      new.fulfillment_method,
      now()
    );
  end if;
  return new;
end;
$$;

create or replace function internal.restaurant_cart_items_hours_guard()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_cart_id uuid := coalesce(new.cart_id, old.cart_id);
begin
  select * into v_cart
  from public.restaurant_carts
  where id = v_cart_id;
  if v_cart.id is null then
    return coalesce(new, old);
  end if;
  perform internal.restaurant_assert_customer_ordering_open(
    v_cart.company_id,
    v_cart.branch_id,
    v_cart.source_channel,
    v_cart.fulfillment_method,
    now()
  );
  return coalesce(new, old);
end;
$$;

drop trigger if exists restaurant_orders_hours_guard on public.restaurant_orders;
create trigger restaurant_orders_hours_guard
before insert on public.restaurant_orders
for each row
execute function internal.restaurant_orders_hours_guard();

drop trigger if exists restaurant_carts_hours_guard on public.restaurant_carts;
create trigger restaurant_carts_hours_guard
before insert or update on public.restaurant_carts
for each row
execute function internal.restaurant_carts_hours_guard();

drop trigger if exists restaurant_cart_items_hours_guard on public.restaurant_cart_items;
create trigger restaurant_cart_items_hours_guard
before insert or update or delete on public.restaurant_cart_items
for each row
execute function internal.restaurant_cart_items_hours_guard();

revoke all on function internal.restaurant_customer_order_channel(text) from public, anon, authenticated;
revoke all on function internal.restaurant_period_valid(text, text) from public, anon, authenticated;
revoke all on function internal.restaurant_day_schedule_valid(jsonb) from public, anon, authenticated;
revoke all on function internal.restaurant_hours_status_at(jsonb, text, timestamptz) from public, anon, authenticated;
revoke all on function internal.restaurant_branch_schedule_status(uuid, uuid, timestamptz) from public, anon, authenticated;
revoke all on function internal.restaurant_assert_customer_ordering_open(uuid, uuid, text, text, timestamptz) from public, anon, authenticated;
revoke all on function internal.restaurant_carts_hours_guard() from public, anon, authenticated;
revoke all on function internal.restaurant_cart_items_hours_guard() from public, anon, authenticated;
