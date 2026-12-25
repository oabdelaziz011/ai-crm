-- =============================================================================
-- 562 — Restaurant branch workspace, map coverage, and delivery-area checks
-- =============================================================================
-- Reuses public.branches, restaurant_branch_settings, restaurant_delivery_zones,
-- and restaurant_driver_branches. Does not create a parallel branch, driver, or
-- zone store. Existing named zones without a drawn shape keep the current
-- manual zone selection. Once a branch has an active drawn zone, delivery
-- requires a customer location and is refused outside every active shape.
-- Order payment and driver dispatch stay on the existing assignment path.
-- =============================================================================

alter table public.restaurant_branch_settings
  add column if not exists currency char(3),
  add column if not exists distance_unit text;

alter table public.restaurant_branch_settings
  drop constraint if exists restaurant_branch_settings_currency_format,
  drop constraint if exists restaurant_branch_settings_distance_unit_check;

alter table public.restaurant_branch_settings
  add constraint restaurant_branch_settings_currency_format
    check (currency is null or currency ~ '^[A-Z]{3}$'),
  add constraint restaurant_branch_settings_distance_unit_check
    check (distance_unit is null or distance_unit in ('metric', 'imperial'));

comment on column public.restaurant_branch_settings.currency is
  'Optional ISO 4217 currency for this branch. Null inherits the company restaurant currency.';
comment on column public.restaurant_branch_settings.distance_unit is
  'Optional metric or imperial display unit. Null follows the branch country.';

alter table public.restaurant_delivery_zones
  add column if not exists coverage_kind text,
  add column if not exists coverage jsonb;

alter table public.restaurant_delivery_zones
  drop constraint if exists restaurant_delivery_zones_coverage_kind_check,
  drop constraint if exists restaurant_delivery_zones_coverage_shape_check;

alter table public.restaurant_delivery_zones
  add constraint restaurant_delivery_zones_coverage_kind_check
    check (coverage_kind is null or coverage_kind in ('circle', 'polygon')),
  add constraint restaurant_delivery_zones_coverage_shape_check
    check (
      (coverage_kind is null and coverage is null)
      or (coverage_kind is not null and coverage is not null and jsonb_typeof(coverage) = 'object')
    );

comment on column public.restaurant_delivery_zones.coverage_kind is
  'circle or polygon when the zone is drawn on the map. Null keeps the legacy named zone.';
comment on column public.restaurant_delivery_zones.coverage is
  'Circle: lat, lng, radius_m. Polygon: points [{lat, lng}, ...]. Distances are stored in meters.';

create or replace function internal.restaurant_geo_distance_m(
  p_lat1 double precision,
  p_lng1 double precision,
  p_lat2 double precision,
  p_lng2 double precision
)
returns double precision
language sql
immutable
as $$
  select 6371000 * 2 * asin(sqrt(
    power(sin(radians(p_lat2 - p_lat1) / 2), 2)
    + cos(radians(p_lat1)) * cos(radians(p_lat2)) * power(sin(radians(p_lng2 - p_lng1) / 2), 2)
  ));
$$;

create or replace function internal.restaurant_coverage_contains(
  p_kind text,
  p_coverage jsonb,
  p_lat double precision,
  p_lng double precision
)
returns boolean
language plpgsql
immutable
as $$
declare
  v_points jsonb;
  v_count integer;
  v_i integer;
  v_j integer;
  v_lat_i double precision;
  v_lng_i double precision;
  v_lat_j double precision;
  v_lng_j double precision;
  v_inside boolean := false;
begin
  if p_kind is null or p_coverage is null or p_lat is null or p_lng is null then
    return false;
  end if;
  if p_lat < -90 or p_lat > 90 or p_lng < -180 or p_lng > 180 then
    return false;
  end if;

  if p_kind = 'circle' then
    if (p_coverage->>'lat') is null or (p_coverage->>'lng') is null or (p_coverage->>'radius_m') is null then
      return false;
    end if;
    return internal.restaurant_geo_distance_m(
      p_lat, p_lng,
      (p_coverage->>'lat')::double precision,
      (p_coverage->>'lng')::double precision
    ) <= (p_coverage->>'radius_m')::double precision;
  end if;

  if p_kind <> 'polygon' then
    return false;
  end if;
  v_points := p_coverage->'points';
  if v_points is null or jsonb_typeof(v_points) <> 'array' then
    return false;
  end if;
  v_count := jsonb_array_length(v_points);
  if v_count < 3 then
    return false;
  end if;

  v_j := v_count - 1;
  for v_i in 0 .. v_count - 1 loop
    v_lat_i := (v_points->v_i->>'lat')::double precision;
    v_lng_i := (v_points->v_i->>'lng')::double precision;
    v_lat_j := (v_points->v_j->>'lat')::double precision;
    v_lng_j := (v_points->v_j->>'lng')::double precision;
    if ((v_lat_i > p_lat) <> (v_lat_j > p_lat))
       and (p_lng < (v_lng_j - v_lng_i) * (p_lat - v_lat_i) / nullif(v_lat_j - v_lat_i, 0) + v_lng_i) then
      v_inside := not v_inside;
    end if;
    v_j := v_i;
  end loop;
  return v_inside;
end;
$$;

create or replace function internal.restaurant_coverage_is_valid(p_kind text, p_coverage jsonb)
returns boolean
language plpgsql
immutable
as $$
declare
  v_points jsonb;
  v_count integer;
  v_i integer;
  v_lat double precision;
  v_lng double precision;
  v_radius double precision;
begin
  if p_kind is null and p_coverage is null then
    return true;
  end if;
  if p_kind is null or p_coverage is null or jsonb_typeof(p_coverage) <> 'object' then
    return false;
  end if;
  if p_kind = 'circle' then
    v_lat := (p_coverage->>'lat')::double precision;
    v_lng := (p_coverage->>'lng')::double precision;
    v_radius := (p_coverage->>'radius_m')::double precision;
    return v_lat between -90 and 90
      and v_lng between -180 and 180
      and v_radius between 50 and 200000;
  end if;
  if p_kind <> 'polygon' then
    return false;
  end if;
  v_points := p_coverage->'points';
  if v_points is null or jsonb_typeof(v_points) <> 'array' then
    return false;
  end if;
  v_count := jsonb_array_length(v_points);
  if v_count < 3 or v_count > 80 then
    return false;
  end if;
  for v_i in 0 .. v_count - 1 loop
    v_lat := (v_points->v_i->>'lat')::double precision;
    v_lng := (v_points->v_i->>'lng')::double precision;
    if v_lat is null or v_lng is null or v_lat < -90 or v_lat > 90 or v_lng < -180 or v_lng > 180 then
      return false;
    end if;
  end loop;
  return true;
end;
$$;

create or replace function internal.restaurant_branch_has_mapped_coverage(p_branch_id uuid)
returns boolean
language sql
stable
as $$
  select exists (
    select 1
    from public.restaurant_delivery_zones z
    where z.branch_id = p_branch_id
      and z.is_active
      and z.coverage_kind is not null
  );
$$;

create or replace function internal.restaurant_resolve_delivery_zone(
  p_branch_id uuid,
  p_lat double precision,
  p_lng double precision
)
returns public.restaurant_delivery_zones
language plpgsql
stable
as $$
declare
  v_zone public.restaurant_delivery_zones;
begin
  select z.* into v_zone
  from public.restaurant_delivery_zones z
  where z.branch_id = p_branch_id
    and z.is_active
    and z.coverage_kind is not null
    and internal.restaurant_coverage_contains(z.coverage_kind, z.coverage, p_lat, p_lng)
  order by z.sort_order, z.name, z.id
  limit 1;
  return v_zone;
end;
$$;

create or replace function public.restaurant_branch_profile_list()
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
  if not internal.company_has_permission(v_company_id, 'restaurant.settings.view')
     and not internal.company_has_permission(v_company_id, 'restaurant.settings.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_settings_forbidden';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', b.id,
      'name', b.name,
      'code', b.code,
      'timezone', b.timezone,
      'address_line1', b.address_line1,
      'city', b.city,
      'country', b.country,
      'phone', b.phone,
      'latitude', b.latitude,
      'longitude', b.longitude,
      'currency', bs.currency,
      'distance_unit', bs.distance_unit
    ) order by b.name)
    from public.branches b
    left join public.restaurant_branch_settings bs
      on bs.branch_id = b.id and bs.company_id = b.company_id
    where b.company_id = v_company_id
      and b.deleted_at is null
      and internal.restaurant_can_access_branch(b.id)
  ), '[]'::jsonb);
end;
$$;

create or replace function public.restaurant_branch_profile_save(
  p_branch_id uuid,
  p_name text,
  p_address text,
  p_city text,
  p_country text,
  p_timezone text,
  p_latitude numeric,
  p_longitude numeric,
  p_currency text default null,
  p_distance_unit text default null,
  p_phone text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_timezone text := nullif(btrim(coalesce(p_timezone, '')), '');
  v_country text := nullif(upper(btrim(coalesce(p_country, ''))), '');
  v_currency text := nullif(upper(btrim(coalesce(p_currency, ''))), '');
  v_unit text := nullif(lower(btrim(coalesce(p_distance_unit, ''))), '');
  v_row public.branches;
begin
  if v_company_id is null or p_branch_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.settings.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_settings_forbidden';
  end if;
  if not internal.restaurant_can_access_branch(p_branch_id) then
    raise exception 'branch_forbidden';
  end if;
  if v_name is null or char_length(v_name) > 120 then
    raise exception 'invalid_name';
  end if;
  if v_timezone is null or not exists (select 1 from pg_timezone_names where name = v_timezone) then
    raise exception 'invalid_timezone';
  end if;
  if v_country is not null and v_country !~ '^[A-Z]{2}$' and char_length(v_country) > 80 then
    raise exception 'invalid_country';
  end if;
  if v_currency is not null and v_currency !~ '^[A-Z]{3}$' then
    raise exception 'invalid_currency';
  end if;
  if v_unit is not null and v_unit not in ('metric', 'imperial') then
    raise exception 'invalid_distance_unit';
  end if;
  if (p_latitude is null) <> (p_longitude is null) then
    raise exception 'invalid_coordinates';
  end if;
  if p_latitude is not null and (p_latitude < -90 or p_latitude > 90 or p_longitude < -180 or p_longitude > 180) then
    raise exception 'invalid_coordinates';
  end if;

  update public.branches
  set name = v_name,
      address_line1 = nullif(btrim(coalesce(p_address, '')), ''),
      city = nullif(btrim(coalesce(p_city, '')), ''),
      country = coalesce(v_country, country),
      timezone = v_timezone,
      latitude = p_latitude,
      longitude = p_longitude,
      phone = coalesce(nullif(btrim(coalesce(p_phone, '')), ''), phone),
      updated_at = now()
  where id = p_branch_id
    and company_id = v_company_id
    and deleted_at is null
  returning * into v_row;

  if v_row.id is null then
    raise exception 'branch_forbidden';
  end if;

  insert into public.restaurant_branch_settings (branch_id, company_id, currency, distance_unit)
  values (p_branch_id, v_company_id, v_currency, v_unit)
  on conflict (branch_id) do update
  set currency = excluded.currency,
      distance_unit = excluded.distance_unit,
      updated_at = now();

  return jsonb_build_object(
    'id', v_row.id,
    'name', v_row.name,
    'timezone', v_row.timezone,
    'latitude', v_row.latitude,
    'longitude', v_row.longitude,
    'country', v_row.country,
    'city', v_row.city,
    'currency', v_currency,
    'distance_unit', v_unit
  );
end;
$$;

drop function if exists public.restaurant_delivery_zone_save(uuid, uuid, text, numeric, boolean, integer);

create or replace function public.restaurant_delivery_zone_save(
  p_id uuid,
  p_branch_id uuid,
  p_name text,
  p_delivery_fee numeric,
  p_is_active boolean,
  p_sort_order integer,
  p_coverage_kind text default null,
  p_coverage jsonb default null
)
returns public.restaurant_delivery_zones
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_kind text := nullif(btrim(coalesce(p_coverage_kind, '')), '');
  v_row public.restaurant_delivery_zones;
begin
  v_company_id := internal.restaurant_ordering_assert_branch(p_branch_id, 'manage');
  if not internal.restaurant_module_enabled(v_company_id)
     and not internal.super_admin_cross_company() then
    raise exception 'module_disabled';
  end if;
  if v_name is null then
    raise exception 'invalid_name';
  end if;
  if p_delivery_fee is null or p_delivery_fee < 0 then
    raise exception 'invalid_fee';
  end if;
  if v_kind is not null and not internal.restaurant_coverage_is_valid(v_kind, p_coverage) then
    raise exception 'invalid_coverage';
  end if;

  begin
    if p_id is null then
      insert into public.restaurant_delivery_zones (
        company_id, branch_id, name, delivery_fee, is_active, sort_order, coverage_kind, coverage
      ) values (
        v_company_id, p_branch_id, v_name, round(p_delivery_fee, 2),
        coalesce(p_is_active, true), coalesce(p_sort_order, 0),
        v_kind, case when v_kind is null then null else p_coverage end
      )
      returning * into v_row;
    else
      update public.restaurant_delivery_zones
      set name = v_name,
          delivery_fee = round(p_delivery_fee, 2),
          is_active = coalesce(p_is_active, is_active),
          sort_order = coalesce(p_sort_order, sort_order),
          coverage_kind = case when p_coverage_kind is null and p_coverage is null then coverage_kind else v_kind end,
          coverage = case when p_coverage_kind is null and p_coverage is null then coverage else p_coverage end,
          updated_at = now()
      where id = p_id
        and company_id = v_company_id
        and branch_id = p_branch_id
      returning * into v_row;
      if v_row.id is null then
        raise exception 'zone_forbidden';
      end if;
    end if;
  exception
    when unique_violation then
      raise exception 'duplicate_zone_name';
  end;

  return v_row;
end;
$$;

create or replace function public.restaurant_delivery_coverage_resolve(
  p_branch_id uuid,
  p_latitude numeric,
  p_longitude numeric
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_zone public.restaurant_delivery_zones;
begin
  v_company_id := internal.restaurant_ordering_assert_branch(p_branch_id, 'view');
  if not internal.restaurant_branch_has_mapped_coverage(p_branch_id) then
    return jsonb_build_object('mapped', false, 'covered', false);
  end if;
  if p_latitude is null or p_longitude is null then
    return jsonb_build_object('mapped', true, 'covered', false);
  end if;
  v_zone := internal.restaurant_resolve_delivery_zone(p_branch_id, p_latitude::double precision, p_longitude::double precision);
  if v_zone.id is null then
    return jsonb_build_object('mapped', true, 'covered', false);
  end if;
  return jsonb_build_object(
    'mapped', true,
    'covered', true,
    'zone_id', v_zone.id,
    'zone_name', v_zone.name,
    'delivery_fee', v_zone.delivery_fee
  );
end;
$$;

create or replace function public.restaurant_cart_set_fulfillment(
  p_cart_id uuid,
  p_method text,
  p_delivery_zone_id uuid,
  p_delivery_address jsonb,
  p_session_key text
)
returns public.restaurant_carts
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_method text := nullif(btrim(coalesce(p_method, '')), '');
  v_pickup boolean := false;
  v_delivery boolean := false;
  v_lat double precision;
  v_lng double precision;
  v_zone public.restaurant_delivery_zones;
  v_zone_id uuid := p_delivery_zone_id;
begin
  v_cart := internal.restaurant_cart_assert_open(
    internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate')
  );
  if v_method is null or v_method not in ('pickup', 'delivery', 'dine_in') then
    raise exception 'invalid_fulfillment_method';
  end if;

  select coalesce(bs.pickup_enabled, false), coalesce(bs.delivery_enabled, false)
    into v_pickup, v_delivery
  from public.restaurant_branch_settings bs
  where bs.branch_id = v_cart.branch_id
    and bs.company_id = v_cart.company_id;

  if v_method = 'dine_in' then
    if v_cart.table_id is null then
      raise exception 'table_required';
    end if;
    update public.restaurant_carts
    set fulfillment_method = 'dine_in',
        delivery_zone_id = null,
        delivery_address = null,
        last_priced_at = null,
        last_pricing_breakdown = null
    where id = v_cart.id
    returning * into v_cart;
    return v_cart;
  end if;

  if v_method = 'pickup' then
    if not coalesce(v_pickup, false) then
      raise exception 'pickup_disabled';
    end if;
    update public.restaurant_carts
    set fulfillment_method = 'pickup',
        table_id = null,
        delivery_zone_id = null,
        delivery_address = null,
        last_priced_at = null,
        last_pricing_breakdown = null
    where id = v_cart.id
    returning * into v_cart;
    return v_cart;
  end if;

  if not coalesce(v_delivery, false) then
    raise exception 'delivery_disabled';
  end if;
  if p_delivery_address is not null and jsonb_typeof(p_delivery_address) <> 'object' then
    raise exception 'invalid_delivery_address';
  end if;

  if internal.restaurant_branch_has_mapped_coverage(v_cart.branch_id) then
    begin
      v_lat := nullif(p_delivery_address->>'latitude', '')::double precision;
      v_lng := nullif(p_delivery_address->>'longitude', '')::double precision;
    exception when others then
      raise exception 'invalid_coordinates';
    end;
    if v_lat is null or v_lng is null then
      raise exception 'delivery_location_required';
    end if;
    v_zone := internal.restaurant_resolve_delivery_zone(v_cart.branch_id, v_lat, v_lng);
    if v_zone.id is null then
      raise exception 'delivery_area_uncovered';
    end if;
    v_zone_id := v_zone.id;
  end if;

  if v_zone_id is null then
    raise exception 'delivery_zone_required';
  end if;
  if not exists (
    select 1
    from public.restaurant_delivery_zones z
    where z.id = v_zone_id
      and z.company_id = v_cart.company_id
      and z.branch_id = v_cart.branch_id
      and z.is_active = true
  ) then
    raise exception 'delivery_zone_inactive';
  end if;

  update public.restaurant_carts
  set fulfillment_method = 'delivery',
      table_id = null,
      delivery_zone_id = v_zone_id,
      delivery_address = p_delivery_address,
      last_priced_at = null,
      last_pricing_breakdown = null
  where id = v_cart.id
  returning * into v_cart;
  return v_cart;
end;
$$;

revoke all on function public.restaurant_branch_profile_list() from public, anon;
revoke all on function public.restaurant_branch_profile_save(uuid, text, text, text, text, text, numeric, numeric, text, text, text) from public, anon;
revoke all on function public.restaurant_delivery_zone_save(uuid, uuid, text, numeric, boolean, integer, text, jsonb) from public, anon;
revoke all on function public.restaurant_delivery_coverage_resolve(uuid, numeric, numeric) from public, anon;
revoke all on function internal.restaurant_geo_distance_m(double precision, double precision, double precision, double precision) from public, anon, authenticated;
revoke all on function internal.restaurant_coverage_contains(text, jsonb, double precision, double precision) from public, anon, authenticated;
revoke all on function internal.restaurant_coverage_is_valid(text, jsonb) from public, anon, authenticated;
revoke all on function internal.restaurant_branch_has_mapped_coverage(uuid) from public, anon, authenticated;
revoke all on function internal.restaurant_resolve_delivery_zone(uuid, double precision, double precision) from public, anon, authenticated;

grant execute on function public.restaurant_branch_profile_list() to authenticated, service_role;
grant execute on function public.restaurant_branch_profile_save(uuid, text, text, text, text, text, numeric, numeric, text, text, text) to authenticated, service_role;
grant execute on function public.restaurant_delivery_zone_save(uuid, uuid, text, numeric, boolean, integer, text, jsonb) to authenticated, service_role;
grant execute on function public.restaurant_delivery_coverage_resolve(uuid, numeric, numeric) to authenticated, service_role;
grant execute on function public.restaurant_cart_set_fulfillment(uuid, text, uuid, jsonb, text) to authenticated, service_role;

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'restaurant_delivery_zones' and column_name = 'coverage_kind'
  ) then
    raise exception '562 fail-closed: coverage_kind missing';
  end if;
  if has_function_privilege('anon', 'public.restaurant_delivery_coverage_resolve(uuid, numeric, numeric)', 'execute') then
    raise exception '562 fail-closed: coverage resolve is granted to anon';
  end if;
end;
$$;
