-- =============================================================================
-- 575 — Company-level delivery routing from customer location
-- =============================================================================
-- Reuses branches, restaurant_branch_settings, restaurant_delivery_zones, and
-- the existing coverage geometry. The customer never selects a branch.
-- Coverage is decided only from validated coordinates against active mapped
-- zones. Named zones without a drawn shape stay on the POS path. No nearest
-- branch is assigned. Existing POS coverage resolve stays branch-scoped.
-- =============================================================================

alter table public.restaurant_delivery_zones
  add column if not exists coverage_priority integer not null default 0;

update public.restaurant_delivery_zones
set coverage_priority = sort_order
where coverage_priority = 0
  and sort_order <> 0;

comment on column public.restaurant_delivery_zones.coverage_priority is
  'Lower number wins when more than one active mapped zone covers the same point. Equal winning priorities on different branches are ambiguous.';

alter table public.customers
  add column if not exists delivery_country text,
  add column if not exists delivery_governorate_code text,
  add column if not exists delivery_city text,
  add column if not exists delivery_district text;

comment on column public.customers.delivery_country is
  'ISO 3166-1 alpha-2 country for the saved delivery location.';
comment on column public.customers.delivery_governorate_code is
  'Validated governorate or province code. Never inferred from AI text.';

alter table public.restaurant_orders
  add column if not exists branch_snapshot jsonb,
  add column if not exists delivery_zone_snapshot jsonb;

alter table public.restaurant_orders
  drop constraint if exists restaurant_orders_branch_snapshot_object,
  drop constraint if exists restaurant_orders_zone_snapshot_object;

alter table public.restaurant_orders
  add constraint restaurant_orders_branch_snapshot_object
    check (branch_snapshot is null or jsonb_typeof(branch_snapshot) = 'object'),
  add constraint restaurant_orders_zone_snapshot_object
    check (delivery_zone_snapshot is null or jsonb_typeof(delivery_zone_snapshot) = 'object');

create or replace function internal.restaurant_fold_place(p_value text)
returns text
language sql
immutable
as $$
  select nullif(btrim(regexp_replace(lower(coalesce(p_value, '')), '\s+', ' ', 'g')), '');
$$;

create or replace function internal.restaurant_governorate_lookup(
  p_country text,
  p_value text
)
returns table(code text, name text)
language plpgsql
immutable
as $$
declare
  v_country text := upper(btrim(coalesce(p_country, '')));
  v_value text := internal.restaurant_fold_place(p_value);
  v_code text;
begin
  if v_value is null then
    return;
  end if;
  v_code := upper(regexp_replace(btrim(p_value), '^(EG|SA)-', '', 'i'));

  return query
  select g.code, g.name
  from (
    values
      ('EG', 'C', 'Cairo'),
      ('EG', 'GZ', 'Giza'),
      ('EG', 'ALX', 'Alexandria'),
      ('EG', 'SHR', 'Sharqia'),
      ('EG', 'DK', 'Dakahlia'),
      ('EG', 'BH', 'Beheira'),
      ('EG', 'FYM', 'Faiyum'),
      ('EG', 'GH', 'Gharbia'),
      ('EG', 'IS', 'Ismailia'),
      ('EG', 'MNF', 'Monufia'),
      ('EG', 'KB', 'Qalyubia'),
      ('EG', 'WAD', 'New Valley'),
      ('EG', 'SUZ', 'Suez'),
      ('EG', 'ASN', 'Aswan'),
      ('EG', 'AST', 'Asyut'),
      ('EG', 'BNS', 'Beni Suef'),
      ('EG', 'PTS', 'Port Said'),
      ('EG', 'DT', 'Damietta'),
      ('EG', 'JS', 'South Sinai'),
      ('EG', 'KFS', 'Kafr El Sheikh'),
      ('EG', 'MT', 'Matrouh'),
      ('EG', 'LX', 'Luxor'),
      ('EG', 'KN', 'Qena'),
      ('EG', 'SIN', 'North Sinai'),
      ('EG', 'SHG', 'Sohag'),
      ('SA', '01', 'Riyadh'),
      ('SA', '02', 'Makkah'),
      ('SA', '03', 'Madinah'),
      ('SA', '04', 'Eastern Province'),
      ('SA', '05', 'Qassim'),
      ('SA', '06', 'Hail'),
      ('SA', '07', 'Tabuk'),
      ('SA', '08', 'Northern Borders'),
      ('SA', '09', 'Jazan'),
      ('SA', '10', 'Najran'),
      ('SA', '11', 'Bahah'),
      ('SA', '12', 'Jawf'),
      ('SA', '14', 'Asir')
  ) as g(country, code, name)
  where g.country = v_country
    and (
      g.code = v_code
      or internal.restaurant_fold_place(g.name) = v_value
      or (g.country = 'EG' and g.code = 'C' and v_value in ('cairo', 'القاهره', 'القاهرة', 'محافظة القاهرة', 'محافظة القاهره'))
      or (g.country = 'EG' and g.code = 'GZ' and v_value in ('giza', 'الجيزه', 'الجيزة', 'محافظة الجيزة', 'محافظة الجيزه'))
      or (g.country = 'EG' and g.code = 'ALX' and v_value in ('alexandria', 'الاسكندريه', 'الإسكندرية', 'اسكندريه'))
      or (g.country = 'SA' and g.code = '01' and v_value in ('riyadh', 'الرياض'))
      or (g.country = 'SA' and g.code = '02' and v_value in ('makkah', 'mecca', 'مكة', 'مكه'))
    );
end;
$$;

create or replace function internal.restaurant_normalize_delivery_location(p_location jsonb)
returns jsonb
language plpgsql
stable
as $$
declare
  v_location jsonb := coalesce(p_location, '{}'::jsonb);
  v_country text;
  v_governorate text;
  v_governorate_code text;
  v_city text;
  v_district text;
  v_address text;
  v_lat double precision;
  v_lng double precision;
  v_lookup record;
begin
  if jsonb_typeof(v_location) <> 'object' then
    raise exception 'invalid_delivery_location';
  end if;

  v_country := nullif(upper(btrim(coalesce(v_location->>'country', v_location->>'countryCode', ''))), '');
  if v_country is not null and v_country !~ '^[A-Z]{2}$' then
    raise exception 'invalid_country';
  end if;

  v_governorate := nullif(btrim(coalesce(v_location->>'governorate', v_location->>'governorateName', '')), '');
  v_governorate_code := nullif(upper(btrim(coalesce(v_location->>'governorateCode', v_location->>'governorate_code', ''))), '');
  v_city := nullif(btrim(coalesce(v_location->>'city', '')), '');
  v_district := nullif(btrim(coalesce(v_location->>'district', v_location->>'area', '')), '');
  v_address := nullif(btrim(coalesce(v_location->>'address', v_location->>'fullAddress', v_location->>'line1', '')), '');

  begin
    v_lat := nullif(btrim(coalesce(v_location->>'latitude', v_location->>'lat', '')), '')::double precision;
    v_lng := nullif(btrim(coalesce(v_location->>'longitude', v_location->>'lng', '')), '')::double precision;
  exception when others then
    raise exception 'invalid_coordinates';
  end;

  if (v_lat is null) <> (v_lng is null) then
    raise exception 'invalid_coordinates';
  end if;
  if v_lat is not null and (v_lat < -90 or v_lat > 90 or v_lng < -180 or v_lng > 180) then
    raise exception 'invalid_coordinates';
  end if;

  if v_governorate_code is not null then
    v_governorate_code := regexp_replace(v_governorate_code, '^(EG|SA)-', '');
    if v_country in ('EG', 'SA') then
      select * into v_lookup
      from internal.restaurant_governorate_lookup(v_country, v_governorate_code)
      limit 1;
      if v_lookup.code is null then
        raise exception 'invalid_governorate_code';
      end if;
      v_governorate_code := v_lookup.code;
      v_governorate := coalesce(v_governorate, v_lookup.name);
    elsif v_governorate_code !~ '^[A-Z0-9-]{1,16}$' then
      raise exception 'invalid_governorate_code';
    end if;
  elsif v_country in ('EG', 'SA') and v_governorate is not null then
    select * into v_lookup
    from internal.restaurant_governorate_lookup(v_country, v_governorate)
    limit 1;
    if v_lookup.code is not null then
      v_governorate_code := v_lookup.code;
      v_governorate := v_lookup.name;
    end if;
  end if;

  return jsonb_strip_nulls(jsonb_build_object(
    'country', v_country,
    'governorate', v_governorate,
    'governorateCode', v_governorate_code,
    'city', v_city,
    'district', v_district,
    'address', v_address,
    'latitude', v_lat,
    'longitude', v_lng
  ));
end;
$$;

create or replace function internal.restaurant_route_delivery(
  p_company_id uuid,
  p_location jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_location jsonb;
  v_lat double precision;
  v_lng double precision;
  v_match_count integer := 0;
  v_branch_count integer := 0;
  v_best_priority integer;
  v_winner record;
  v_currency text;
begin
  if p_company_id is null then
    raise exception 'company_required';
  end if;
  if not exists (select 1 from public.companies c where c.id = p_company_id) then
    raise exception 'company_not_found';
  end if;

  begin
    v_location := internal.restaurant_normalize_delivery_location(p_location);
  exception
    when others then
      return jsonb_build_object(
        'status', 'NEEDS_PRECISE_LOCATION',
        'covered', false,
        'branchAssigned', false,
        'reason', SQLERRM,
        'message', 'Please share a more precise delivery location, including the map pin or full address.'
      );
  end;

  v_lat := nullif(v_location->>'latitude', '')::double precision;
  v_lng := nullif(v_location->>'longitude', '')::double precision;
  if v_lat is null or v_lng is null then
    return jsonb_build_object(
      'status', 'NEEDS_PRECISE_LOCATION',
      'covered', false,
      'branchAssigned', false,
      'reason', 'coordinates_required',
      'location', v_location,
      'message', 'Please share a more precise delivery location, including the map pin or full address.'
    );
  end if;

  select count(*)::integer into v_match_count
  from public.restaurant_delivery_zones z
  join public.branches b on b.id = z.branch_id
  join public.restaurant_branch_settings bs
    on bs.branch_id = b.id
   and bs.company_id = z.company_id
  where z.company_id = p_company_id
    and z.is_active
    and z.coverage_kind is not null
    and b.company_id = p_company_id
    and b.deleted_at is null
    and b.status = 'active'
    and coalesce(bs.delivery_enabled, false)
    and internal.restaurant_coverage_contains(z.coverage_kind, z.coverage, v_lat, v_lng);

  if v_match_count = 0 then
    return jsonb_build_object(
      'status', 'OUT_OF_COVERAGE',
      'covered', false,
      'branchAssigned', false,
      'reason', 'out_of_coverage',
      'location', v_location,
      'message', 'Sorry, your area is currently outside our delivery coverage.'
    );
  end if;

  select min(z.coverage_priority) into v_best_priority
  from public.restaurant_delivery_zones z
  join public.branches b on b.id = z.branch_id
  join public.restaurant_branch_settings bs
    on bs.branch_id = b.id
   and bs.company_id = z.company_id
  where z.company_id = p_company_id
    and z.is_active
    and z.coverage_kind is not null
    and b.company_id = p_company_id
    and b.deleted_at is null
    and b.status = 'active'
    and coalesce(bs.delivery_enabled, false)
    and internal.restaurant_coverage_contains(z.coverage_kind, z.coverage, v_lat, v_lng);

  select count(distinct z.branch_id)::integer into v_branch_count
  from public.restaurant_delivery_zones z
  join public.branches b on b.id = z.branch_id
  join public.restaurant_branch_settings bs
    on bs.branch_id = b.id
   and bs.company_id = z.company_id
  where z.company_id = p_company_id
    and z.is_active
    and z.coverage_kind is not null
    and z.coverage_priority = v_best_priority
    and b.company_id = p_company_id
    and b.deleted_at is null
    and b.status = 'active'
    and coalesce(bs.delivery_enabled, false)
    and internal.restaurant_coverage_contains(z.coverage_kind, z.coverage, v_lat, v_lng);

  if v_branch_count <> 1 then
    return jsonb_build_object(
      'status', 'NEEDS_PRECISE_LOCATION',
      'covered', false,
      'branchAssigned', false,
      'reason', 'ambiguous_coverage',
      'location', v_location,
      'message', 'Please share a more precise delivery location, including the map pin or full address.'
    );
  end if;

  select
    z.id as zone_id,
    z.name as zone_name,
    z.delivery_fee,
    z.coverage_priority,
    z.coverage_kind,
    z.branch_id,
    b.name as branch_name,
    b.code as branch_code,
    b.address_line1,
    b.city as branch_city,
    b.country as branch_country,
    b.latitude as branch_latitude,
    b.longitude as branch_longitude
  into v_winner
  from public.restaurant_delivery_zones z
  join public.branches b on b.id = z.branch_id
  join public.restaurant_branch_settings bs
    on bs.branch_id = b.id
   and bs.company_id = z.company_id
  where z.company_id = p_company_id
    and z.is_active
    and z.coverage_kind is not null
    and z.coverage_priority = v_best_priority
    and b.company_id = p_company_id
    and b.deleted_at is null
    and b.status = 'active'
    and coalesce(bs.delivery_enabled, false)
    and internal.restaurant_coverage_contains(z.coverage_kind, z.coverage, v_lat, v_lng)
  order by z.sort_order, z.name, z.id
  limit 1;

  v_currency := internal.restaurant_operational_currency(v_winner.branch_id);

  return jsonb_build_object(
    'status', 'COVERED',
    'covered', true,
    'branchAssigned', true,
    'branchId', v_winner.branch_id,
    'branchName', v_winner.branch_name,
    'zoneId', v_winner.zone_id,
    'zoneName', v_winner.zone_name,
    'deliveryFee', v_winner.delivery_fee,
    'currency', v_currency,
    'coveragePriority', v_winner.coverage_priority,
    'location', v_location,
    'branchSnapshot', jsonb_build_object(
      'id', v_winner.branch_id,
      'name', v_winner.branch_name,
      'code', v_winner.branch_code,
      'addressLine1', v_winner.address_line1,
      'city', v_winner.branch_city,
      'country', v_winner.branch_country,
      'latitude', v_winner.branch_latitude,
      'longitude', v_winner.branch_longitude
    ),
    'zoneSnapshot', jsonb_build_object(
      'id', v_winner.zone_id,
      'name', v_winner.zone_name,
      'branchId', v_winner.branch_id,
      'deliveryFee', v_winner.delivery_fee,
      'coveragePriority', v_winner.coverage_priority,
      'coverageKind', v_winner.coverage_kind
    )
  );
end;
$$;

create or replace function public.restaurant_delivery_route_resolve(p_location jsonb)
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
  if auth.role() is distinct from 'service_role'
     and not internal.super_admin_cross_company()
     and not (
       internal.company_has_permission(v_company_id, 'restaurant.orders.view')
       or internal.company_has_permission(v_company_id, 'restaurant.orders.manage')
       or internal.company_has_permission(v_company_id, 'restaurant.pos.manage')
       or internal.company_has_permission(v_company_id, 'restaurant.settings.view')
       or internal.company_has_permission(v_company_id, 'restaurant.settings.manage')
     ) then
    raise exception 'restaurant_orders_forbidden';
  end if;
  return internal.restaurant_route_delivery(v_company_id, p_location);
end;
$$;

create or replace function public.restaurant_delivery_route_resolve_for_company(
  p_company_id uuid,
  p_location jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role'
     and current_user not in ('postgres', 'supabase_admin') then
    raise exception 'restaurant_orders_forbidden';
  end if;
  return internal.restaurant_route_delivery(p_company_id, p_location);
end;
$$;

create or replace function public.restaurant_customer_delivery_location_save(
  p_customer_id uuid,
  p_location jsonb,
  p_channel text default null,
  p_channel_identity text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_customer public.customers;
  v_location jsonb;
  v_channel text := nullif(lower(btrim(coalesce(p_channel, ''))), '');
  v_identity text := nullif(btrim(coalesce(p_channel_identity, '')), '');
  v_owner uuid;
begin
  if auth.role() = 'service_role' or current_user in ('postgres', 'supabase_admin') then
    select c.company_id into v_company_id
    from public.customers c
    where c.id = p_customer_id;
  end if;
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if auth.role() is distinct from 'service_role'
     and current_user not in ('postgres', 'supabase_admin')
     and not internal.super_admin_cross_company()
     and not (
       internal.company_has_permission(v_company_id, 'restaurant.orders.manage')
       or internal.company_has_permission(v_company_id, 'restaurant.pos.manage')
     ) then
    raise exception 'restaurant_orders_forbidden';
  end if;

  select * into v_customer
  from public.customers c
  where c.id = p_customer_id
    and c.company_id = v_company_id;
  if v_customer.id is null then
    raise exception 'customer_not_found';
  end if;

  v_location := internal.restaurant_normalize_delivery_location(p_location);

  update public.customers
  set delivery_country = v_location->>'country',
      delivery_governorate = v_location->>'governorate',
      delivery_governorate_code = v_location->>'governorateCode',
      delivery_city = v_location->>'city',
      delivery_district = v_location->>'district',
      delivery_city_area = coalesce(v_location->>'district', v_location->>'city', delivery_city_area),
      delivery_address = v_location->>'address',
      delivery_lat = nullif(v_location->>'latitude', '')::double precision,
      delivery_lng = nullif(v_location->>'longitude', '')::double precision,
      updated_at = now()
  where id = v_customer.id
    and company_id = v_company_id
  returning * into v_customer;

  if v_channel in ('messenger', 'instagram') and v_identity is not null then
    select i.customer_id into v_owner
    from public.customer_channel_identities i
    where i.company_id = v_company_id
      and i.channel_key = v_channel
      and i.external_id = v_identity;
    if v_owner is not null and v_owner is distinct from v_customer.id then
      raise exception 'channel_identity_conflict';
    end if;
    insert into public.customer_channel_identities (company_id, customer_id, channel_key, external_id)
    values (v_company_id, v_customer.id, v_channel, v_identity)
    on conflict (company_id, channel_key, external_id) do nothing;
  end if;

  if v_channel is not null and nullif(btrim(coalesce(v_customer.source, '')), '') is null then
    update public.customers
    set source = v_channel
    where id = v_customer.id
      and company_id = v_company_id
    returning * into v_customer;
  end if;

  return jsonb_build_object(
    'customerId', v_customer.id,
    'name', v_customer.name,
    'phone', coalesce(v_customer.phone_e164, v_customer.phone),
    'source', v_customer.source,
    'location', jsonb_strip_nulls(jsonb_build_object(
      'country', v_customer.delivery_country,
      'governorate', v_customer.delivery_governorate,
      'governorateCode', v_customer.delivery_governorate_code,
      'city', v_customer.delivery_city,
      'district', v_customer.delivery_district,
      'address', v_customer.delivery_address,
      'latitude', v_customer.delivery_lat,
      'longitude', v_customer.delivery_lng
    ))
  );
end;
$$;

create or replace function internal.restaurant_order_snapshot_fill()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_branch public.branches;
  v_zone public.restaurant_delivery_zones;
begin
  select * into v_branch
  from public.branches b
  where b.id = new.branch_id;

  if new.branch_snapshot is null and v_branch.id is not null then
    new.branch_snapshot := jsonb_strip_nulls(jsonb_build_object(
      'id', v_branch.id,
      'name', v_branch.name,
      'code', v_branch.code,
      'addressLine1', v_branch.address_line1,
      'city', v_branch.city,
      'country', v_branch.country,
      'latitude', v_branch.latitude,
      'longitude', v_branch.longitude
    ));
  end if;

  if new.fulfillment_method = 'delivery' and new.delivery_zone_id is not null and new.delivery_zone_snapshot is null then
    select * into v_zone
    from public.restaurant_delivery_zones z
    where z.id = new.delivery_zone_id
      and z.company_id = new.company_id
      and z.branch_id = new.branch_id;
    if v_zone.id is not null then
      new.delivery_zone_snapshot := jsonb_build_object(
        'id', v_zone.id,
        'name', v_zone.name,
        'branchId', v_zone.branch_id,
        'deliveryFee', v_zone.delivery_fee,
        'coveragePriority', v_zone.coverage_priority,
        'coverageKind', v_zone.coverage_kind
      );
    end if;
  end if;

  return new;
end;
$$;

create or replace function internal.restaurant_order_snapshot_guard()
returns trigger
language plpgsql
as $$
begin
  if new.branch_snapshot is distinct from old.branch_snapshot
     or new.delivery_zone_snapshot is distinct from old.delivery_zone_snapshot
     or new.delivery_address_snapshot is distinct from old.delivery_address_snapshot
     or new.delivery_zone_id is distinct from old.delivery_zone_id then
    raise exception 'order_snapshot_immutable';
  end if;
  return new;
end;
$$;

drop trigger if exists restaurant_order_zz_snapshot on public.restaurant_orders;
create trigger restaurant_order_zz_snapshot
  before insert on public.restaurant_orders
  for each row execute function internal.restaurant_order_snapshot_fill();

drop trigger if exists restaurant_order_snapshot_guard on public.restaurant_orders;
create trigger restaurant_order_snapshot_guard
  before update on public.restaurant_orders
  for each row execute function internal.restaurant_order_snapshot_guard();

revoke all on function internal.restaurant_fold_place(text) from public, anon, authenticated;
revoke all on function internal.restaurant_governorate_lookup(text, text) from public, anon, authenticated;
revoke all on function internal.restaurant_normalize_delivery_location(jsonb) from public, anon, authenticated;
revoke all on function internal.restaurant_route_delivery(uuid, jsonb) from public, anon, authenticated;
revoke all on function internal.restaurant_order_snapshot_fill() from public, anon, authenticated;
revoke all on function internal.restaurant_order_snapshot_guard() from public, anon, authenticated;
revoke all on function public.restaurant_delivery_route_resolve(jsonb) from public, anon;
revoke all on function public.restaurant_delivery_route_resolve_for_company(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.restaurant_customer_delivery_location_save(uuid, jsonb, text, text) from public, anon;

grant execute on function public.restaurant_delivery_route_resolve(jsonb) to authenticated, service_role;
grant execute on function public.restaurant_delivery_route_resolve_for_company(uuid, jsonb) to service_role;
grant execute on function public.restaurant_customer_delivery_location_save(uuid, jsonb, text, text) to authenticated, service_role;

do $$
begin
  if has_function_privilege('anon', 'public.restaurant_delivery_route_resolve(jsonb)', 'execute') then
    raise exception '575 fail-closed: route resolve is granted to anon';
  end if;
end $$;
