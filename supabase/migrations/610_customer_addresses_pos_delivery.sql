-- Customer delivery addresses, E.164 phone matching, and branch country for POS.
-- Default address stays mirrored on customers so existing order snapshots keep working.

alter table public.customers
  add column if not exists secondary_phone text,
  add column if not exists secondary_phone_e164 text,
  add column if not exists delivery_address text,
  add column if not exists delivery_governorate text,
  add column if not exists delivery_city_area text,
  add column if not exists delivery_lat double precision,
  add column if not exists delivery_lng double precision,
  add column if not exists delivery_country text,
  add column if not exists delivery_city text,
  add column if not exists delivery_district text;

create table if not exists public.customer_delivery_addresses (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  label text,
  is_default boolean not null default false,
  country text,
  governorate text,
  city text,
  district text,
  street text,
  building_number text,
  floor text,
  apartment text,
  landmark text,
  address_line text,
  notes text,
  latitude double precision,
  longitude double precision,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint customer_delivery_addresses_lat_check
    check (latitude is null or (latitude >= -90 and latitude <= 90)),
  constraint customer_delivery_addresses_lng_check
    check (longitude is null or (longitude >= -180 and longitude <= 180)),
  constraint customer_delivery_addresses_coords_pair
    check ((latitude is null) = (longitude is null))
);

create index if not exists customer_delivery_addresses_customer_idx
  on public.customer_delivery_addresses (company_id, customer_id, is_default desc, created_at);

create unique index if not exists customer_delivery_addresses_one_default
  on public.customer_delivery_addresses (customer_id)
  where is_default;

alter table public.customer_delivery_addresses enable row level security;
revoke all on table public.customer_delivery_addresses from public, anon, authenticated;
grant select, insert, update, delete on table public.customer_delivery_addresses to service_role;

create or replace function internal.customer_normalize_phone(p_raw text, p_country text default null)
returns text
language plpgsql
immutable
as $$
declare
  v_raw text := btrim(coalesce(p_raw, ''));
  v_digits text;
  v_country text := upper(btrim(coalesce(p_country, '')));
begin
  if v_raw = '' then
    return null;
  end if;
  if v_raw ~ '^\+[1-9][0-9]{7,14}$' then
    return v_raw;
  end if;
  v_digits := regexp_replace(v_raw, '[^0-9]', '', 'g');
  if v_digits like '00%' then
    v_digits := substr(v_digits, 3);
    if v_digits ~ '^[1-9][0-9]{7,14}$' then
      return '+' || v_digits;
    end if;
  end if;
  if v_digits ~ '^[1-9][0-9]{7,14}$' and v_raw !~ '^0' and length(v_digits) >= 10 then
    return '+' || v_digits;
  end if;
  if v_country in ('EG', 'EGYPT') then
    if v_digits ~ '^01[0-9]{9}$' then
      return '+20' || substr(v_digits, 2);
    end if;
    if v_digits ~ '^1[0-9]{9}$' then
      return '+20' || v_digits;
    end if;
  end if;
  if v_country in ('SA', 'SAUDI ARABIA') and v_digits ~ '^05[0-9]{8}$' then
    return '+966' || substr(v_digits, 2);
  end if;
  if v_country in ('DE', 'GERMANY') and v_digits ~ '^0[1-9][0-9]{6,12}$' then
    return '+49' || substr(v_digits, 2);
  end if;
  return null;
end;
$$;

revoke all on function internal.customer_normalize_phone(text, text) from public, anon, authenticated;

create or replace function internal.customer_address_company(p_customer_id uuid, p_write boolean)
returns uuid
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
begin
  select c.company_id into v_company_id
  from public.customers c
  where c.id = p_customer_id;
  if v_company_id is null then
    raise exception 'customer_not_found';
  end if;
  if coalesce(auth.role(), '') <> 'service_role'
     and not internal.super_admin_cross_company() then
    if v_company_id is distinct from internal.current_company_id() then
      raise exception 'customer_forbidden';
    end if;
    if p_write then
      if not (
        internal.company_has_permission(v_company_id, 'customers.edit')
        or internal.company_has_permission(v_company_id, 'customers.create')
        or internal.company_has_permission(v_company_id, 'restaurant.pos.manage')
      ) then
        raise exception 'customer_forbidden';
      end if;
    elsif not (
      internal.company_has_permission(v_company_id, 'customers.view')
      or internal.company_has_permission(v_company_id, 'customers.edit')
      or internal.company_has_permission(v_company_id, 'restaurant.pos.manage')
    ) then
      raise exception 'customer_forbidden';
    end if;
  end if;
  return v_company_id;
end;
$$;

create or replace function internal.customer_sync_default_address(p_customer_id uuid)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_address public.customer_delivery_addresses;
begin
  select * into v_address
  from public.customer_delivery_addresses
  where customer_id = p_customer_id
    and is_default
  order by updated_at desc
  limit 1;

  update public.customers
  set delivery_country = v_address.country,
      delivery_governorate = coalesce(v_address.governorate, v_address.city),
      delivery_city = v_address.city,
      delivery_district = v_address.district,
      delivery_city_area = coalesce(v_address.district, v_address.city, v_address.governorate),
      delivery_address = coalesce(
        nullif(btrim(concat_ws('، ',
          nullif(btrim(coalesce(v_address.street, '')), ''),
          nullif(btrim(coalesce(v_address.building_number, '')), ''),
          nullif(btrim(coalesce(v_address.floor, '')), ''),
          nullif(btrim(coalesce(v_address.apartment, '')), ''),
          nullif(btrim(coalesce(v_address.landmark, '')), ''),
          nullif(btrim(coalesce(v_address.address_line, '')), '')
        )), ''),
        v_address.address_line
      ),
      delivery_lat = v_address.latitude,
      delivery_lng = v_address.longitude,
      updated_at = now()
  where id = p_customer_id;
end;
$$;

insert into public.customer_delivery_addresses (
  company_id, customer_id, label, is_default, country, governorate, city, district,
  address_line, latitude, longitude
)
select
  c.company_id,
  c.id,
  'default',
  true,
  nullif(btrim(coalesce(c.delivery_country, '')), ''),
  nullif(btrim(coalesce(c.delivery_governorate, '')), ''),
  nullif(btrim(coalesce(c.delivery_city, '')), ''),
  nullif(btrim(coalesce(c.delivery_district, c.delivery_city_area, '')), ''),
  nullif(btrim(coalesce(c.delivery_address, '')), ''),
  c.delivery_lat,
  c.delivery_lng
from public.customers c
where c.company_id is not null
  and (
    nullif(btrim(coalesce(c.delivery_address, '')), '') is not null
    or nullif(btrim(coalesce(c.delivery_city_area, '')), '') is not null
    or nullif(btrim(coalesce(c.delivery_governorate, '')), '') is not null
  )
  and not exists (
    select 1 from public.customer_delivery_addresses a where a.customer_id = c.id
  );

create or replace function public.customer_delivery_address_list(p_customer_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_rows jsonb;
begin
  v_company_id := internal.customer_address_company(p_customer_id, false);
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id,
    'label', coalesce(a.label, ''),
    'is_default', a.is_default,
    'country', coalesce(a.country, ''),
    'governorate', coalesce(a.governorate, ''),
    'city', coalesce(a.city, ''),
    'district', coalesce(a.district, ''),
    'street', coalesce(a.street, ''),
    'building_number', coalesce(a.building_number, ''),
    'floor', coalesce(a.floor, ''),
    'apartment', coalesce(a.apartment, ''),
    'landmark', coalesce(a.landmark, ''),
    'address_line', coalesce(a.address_line, ''),
    'notes', coalesce(a.notes, ''),
    'latitude', a.latitude,
    'longitude', a.longitude
  ) order by a.is_default desc, a.created_at), '[]'::jsonb)
    into v_rows
  from public.customer_delivery_addresses a
  where a.customer_id = p_customer_id
    and a.company_id = v_company_id;
  return coalesce(v_rows, '[]'::jsonb);
end;
$$;

create or replace function public.customer_delivery_address_save(
  p_customer_id uuid,
  p_id uuid default null,
  p_label text default null,
  p_is_default boolean default false,
  p_country text default null,
  p_governorate text default null,
  p_city text default null,
  p_district text default null,
  p_street text default null,
  p_building_number text default null,
  p_floor text default null,
  p_apartment text default null,
  p_landmark text default null,
  p_address_line text default null,
  p_notes text default null,
  p_latitude double precision default null,
  p_longitude double precision default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_row public.customer_delivery_addresses;
  v_default boolean := coalesce(p_is_default, false);
begin
  v_company_id := internal.customer_address_company(p_customer_id, true);
  if (p_latitude is null) <> (p_longitude is null) then
    raise exception 'customer_location_incomplete';
  end if;
  if nullif(btrim(coalesce(p_address_line, '')), '') is null
     and nullif(btrim(coalesce(p_street, '')), '') is null
     and nullif(btrim(coalesce(p_district, '')), '') is null
     and nullif(btrim(coalesce(p_city, '')), '') is null then
    raise exception 'customer_address_required';
  end if;
  if not exists (
    select 1 from public.customer_delivery_addresses a
    where a.customer_id = p_customer_id and a.company_id = v_company_id
  ) then
    v_default := true;
  end if;
  if v_default then
    update public.customer_delivery_addresses
    set is_default = false, updated_at = now()
    where customer_id = p_customer_id
      and company_id = v_company_id
      and is_default
      and (p_id is null or id <> p_id);
  end if;

  if p_id is null then
    insert into public.customer_delivery_addresses (
      company_id, customer_id, label, is_default, country, governorate, city, district,
      street, building_number, floor, apartment, landmark, address_line, notes, latitude, longitude
    ) values (
      v_company_id, p_customer_id, nullif(btrim(coalesce(p_label, '')), ''), v_default,
      nullif(btrim(coalesce(p_country, '')), ''),
      nullif(btrim(coalesce(p_governorate, '')), ''),
      nullif(btrim(coalesce(p_city, '')), ''),
      nullif(btrim(coalesce(p_district, '')), ''),
      nullif(btrim(coalesce(p_street, '')), ''),
      nullif(btrim(coalesce(p_building_number, '')), ''),
      nullif(btrim(coalesce(p_floor, '')), ''),
      nullif(btrim(coalesce(p_apartment, '')), ''),
      nullif(btrim(coalesce(p_landmark, '')), ''),
      nullif(btrim(coalesce(p_address_line, '')), ''),
      nullif(btrim(coalesce(p_notes, '')), ''),
      p_latitude, p_longitude
    )
    returning * into v_row;
  else
    update public.customer_delivery_addresses
    set label = nullif(btrim(coalesce(p_label, '')), ''),
        is_default = v_default or is_default,
        country = nullif(btrim(coalesce(p_country, '')), ''),
        governorate = nullif(btrim(coalesce(p_governorate, '')), ''),
        city = nullif(btrim(coalesce(p_city, '')), ''),
        district = nullif(btrim(coalesce(p_district, '')), ''),
        street = nullif(btrim(coalesce(p_street, '')), ''),
        building_number = nullif(btrim(coalesce(p_building_number, '')), ''),
        floor = nullif(btrim(coalesce(p_floor, '')), ''),
        apartment = nullif(btrim(coalesce(p_apartment, '')), ''),
        landmark = nullif(btrim(coalesce(p_landmark, '')), ''),
        address_line = nullif(btrim(coalesce(p_address_line, '')), ''),
        notes = nullif(btrim(coalesce(p_notes, '')), ''),
        latitude = p_latitude,
        longitude = p_longitude,
        updated_at = now()
    where id = p_id
      and customer_id = p_customer_id
      and company_id = v_company_id
    returning * into v_row;
    if v_row.id is null then
      raise exception 'customer_address_not_found';
    end if;
  end if;

  if v_row.is_default then
    perform internal.customer_sync_default_address(p_customer_id);
  end if;

  return jsonb_build_object(
    'id', v_row.id,
    'label', coalesce(v_row.label, ''),
    'is_default', v_row.is_default,
    'country', coalesce(v_row.country, ''),
    'governorate', coalesce(v_row.governorate, ''),
    'city', coalesce(v_row.city, ''),
    'district', coalesce(v_row.district, ''),
    'street', coalesce(v_row.street, ''),
    'building_number', coalesce(v_row.building_number, ''),
    'floor', coalesce(v_row.floor, ''),
    'apartment', coalesce(v_row.apartment, ''),
    'landmark', coalesce(v_row.landmark, ''),
    'address_line', coalesce(v_row.address_line, ''),
    'notes', coalesce(v_row.notes, ''),
    'latitude', v_row.latitude,
    'longitude', v_row.longitude
  );
end;
$$;

drop function if exists public.restaurant_pos_customer_search(uuid, text);

create or replace function public.restaurant_pos_customer_search(
  p_company_id uuid,
  p_query text,
  p_country_iso text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_e164 text;
  v_rows jsonb;
begin
  if p_company_id is null then
    raise exception 'company_required';
  end if;
  if coalesce(auth.role(), '') <> 'service_role'
     and not internal.super_admin_cross_company() then
    if p_company_id is distinct from internal.current_company_id()
       or not internal.company_has_permission(p_company_id, 'restaurant.pos.manage') then
      raise exception 'restaurant_pos_forbidden';
    end if;
  end if;
  if not public.is_feature_enabled(p_company_id, 'restaurants') then
    return '[]'::jsonb;
  end if;
  if v_query is null or char_length(v_query) < 2 then
    return '[]'::jsonb;
  end if;

  v_e164 := internal.customer_normalize_phone(v_query, p_country_iso);

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', matched.id,
    'name', matched.name,
    'phone', matched.phone,
    'phone_e164', matched.phone_e164,
    'phone_country_iso', matched.phone_country_iso,
    'secondary_phone', matched.secondary_phone,
    'secondary_phone_e164', matched.secondary_phone_e164,
    'governorate', matched.governorate,
    'city_area', matched.city_area,
    'address', matched.address,
    'notes', matched.notes,
    'latitude', matched.latitude,
    'longitude', matched.longitude,
    'addresses', matched.addresses
  ) order by matched.name), '[]'::jsonb)
    into v_rows
  from (
    select
      c.id,
      c.name,
      coalesce(nullif(btrim(c.phone_e164), ''), nullif(btrim(c.phone), ''), nullif(btrim(c.phone_national), '')) as phone,
      coalesce(c.phone_e164, '') as phone_e164,
      coalesce(c.phone_country_iso, '') as phone_country_iso,
      coalesce(nullif(btrim(c.secondary_phone_e164), ''), nullif(btrim(c.secondary_phone), ''), '') as secondary_phone,
      coalesce(c.secondary_phone_e164, '') as secondary_phone_e164,
      coalesce(nullif(btrim(c.delivery_governorate), ''), '') as governorate,
      coalesce(nullif(btrim(c.delivery_city_area), ''), '') as city_area,
      coalesce(nullif(btrim(c.delivery_address), ''), '') as address,
      coalesce(nullif(btrim(c.notes), ''), '') as notes,
      c.delivery_lat as latitude,
      c.delivery_lng as longitude,
      coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', a.id,
          'label', coalesce(a.label, ''),
          'is_default', a.is_default,
          'country', coalesce(a.country, ''),
          'governorate', coalesce(a.governorate, ''),
          'city', coalesce(a.city, ''),
          'district', coalesce(a.district, ''),
          'street', coalesce(a.street, ''),
          'building_number', coalesce(a.building_number, ''),
          'floor', coalesce(a.floor, ''),
          'apartment', coalesce(a.apartment, ''),
          'landmark', coalesce(a.landmark, ''),
          'address_line', coalesce(a.address_line, ''),
          'notes', coalesce(a.notes, ''),
          'latitude', a.latitude,
          'longitude', a.longitude
        ) order by a.is_default desc, a.created_at)
        from public.customer_delivery_addresses a
        where a.customer_id = c.id and a.company_id = c.company_id
      ), '[]'::jsonb) as addresses
    from public.customers c
    where c.company_id = p_company_id
      and (
        (
          v_e164 is not null
          and (
            c.phone_e164 = v_e164
            or c.secondary_phone_e164 = v_e164
            or internal.customer_normalize_phone(c.phone, coalesce(c.phone_country_iso, p_country_iso)) = v_e164
            or internal.customer_normalize_phone(c.secondary_phone, p_country_iso) = v_e164
          )
        )
        or (
          v_e164 is null
          and (
            c.name ilike '%' || replace(replace(v_query, '%', ''), '_', '') || '%'
            or coalesce(c.phone, '') ilike '%' || replace(replace(v_query, '%', ''), '_', '') || '%'
            or coalesce(c.phone_e164, '') ilike '%' || replace(replace(v_query, '%', ''), '_', '') || '%'
            or coalesce(c.phone_national, '') ilike '%' || replace(replace(v_query, '%', ''), '_', '') || '%'
            or coalesce(c.secondary_phone, '') ilike '%' || replace(replace(v_query, '%', ''), '_', '') || '%'
            or coalesce(c.secondary_phone_e164, '') ilike '%' || replace(replace(v_query, '%', ''), '_', '') || '%'
          )
        )
      )
    order by c.name
    limit 8
  ) matched;

  return coalesce(v_rows, '[]'::jsonb);
end;
$$;

drop function if exists public.restaurant_pos_customer_create(uuid, text, text, text, text, text, text);

create or replace function public.restaurant_pos_customer_create(
  p_company_id uuid,
  p_name text,
  p_phone text,
  p_governorate text default null,
  p_city_area text default null,
  p_address text default null,
  p_notes text default null,
  p_country_iso text default null,
  p_secondary_phone text default null,
  p_country text default null,
  p_city text default null,
  p_district text default null,
  p_street text default null,
  p_building_number text default null,
  p_floor text default null,
  p_apartment text default null,
  p_landmark text default null,
  p_latitude double precision default null,
  p_longitude double precision default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_phone_e164 text;
  v_secondary_e164 text;
  v_governorate text := nullif(btrim(coalesce(p_governorate, '')), '');
  v_city_area text := nullif(btrim(coalesce(p_city_area, p_district, p_city, '')), '');
  v_address text := nullif(btrim(coalesce(p_address, p_street, '')), '');
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_user_id uuid := auth.uid();
  v_customer public.customers;
begin
  if p_company_id is null then
    raise exception 'company_required';
  end if;
  if v_user_id is null and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'not_authenticated';
  end if;
  if coalesce(auth.role(), '') <> 'service_role'
     and not internal.super_admin_cross_company() then
    if p_company_id is distinct from internal.current_company_id()
       or not internal.company_has_permission(p_company_id, 'restaurant.pos.manage') then
      raise exception 'restaurant_pos_forbidden';
    end if;
  end if;
  if not public.is_feature_enabled(p_company_id, 'restaurants') then
    raise exception 'module_disabled';
  end if;
  if v_name is null then
    raise exception 'customer_name_required';
  end if;
  v_phone_e164 := internal.customer_normalize_phone(p_phone, p_country_iso);
  if v_phone_e164 is null then
    raise exception 'customer_phone_invalid';
  end if;
  if v_address is null and v_city_area is null and v_governorate is null then
    raise exception 'customer_address_required';
  end if;
  if (p_latitude is null) <> (p_longitude is null) then
    raise exception 'customer_location_incomplete';
  end if;
  if nullif(btrim(coalesce(p_secondary_phone, '')), '') is not null then
    v_secondary_e164 := internal.customer_normalize_phone(p_secondary_phone, p_country_iso);
    if v_secondary_e164 is null then
      raise exception 'customer_phone_invalid';
    end if;
    if v_secondary_e164 = v_phone_e164 then
      raise exception 'customer_phone_taken';
    end if;
  end if;
  if exists (
    select 1
    from public.customers c
    where c.company_id = p_company_id
      and (
        c.phone_e164 = v_phone_e164
        or c.secondary_phone_e164 = v_phone_e164
        or internal.customer_normalize_phone(c.phone, coalesce(c.phone_country_iso, p_country_iso)) = v_phone_e164
        or (v_secondary_e164 is not null and (
          c.phone_e164 = v_secondary_e164
          or c.secondary_phone_e164 = v_secondary_e164
          or internal.customer_normalize_phone(c.phone, coalesce(c.phone_country_iso, p_country_iso)) = v_secondary_e164
        ))
      )
  ) then
    raise exception 'customer_phone_taken';
  end if;

  insert into public.customers (
    user_id, company_id, name, phone, phone_e164, phone_country_iso, phone_national,
    secondary_phone, secondary_phone_e164, notes, source, status,
    delivery_governorate, delivery_city_area, delivery_address, delivery_country,
    delivery_city, delivery_district, delivery_lat, delivery_lng
  ) values (
    v_user_id, p_company_id, v_name, v_phone_e164, v_phone_e164, nullif(upper(btrim(coalesce(p_country_iso, ''))), ''),
    v_phone_e164,
    v_secondary_e164, v_secondary_e164, v_notes, 'manual', 'active',
    v_governorate, v_city_area, coalesce(v_address, v_city_area),
    nullif(btrim(coalesce(p_country, '')), ''),
    nullif(btrim(coalesce(p_city, '')), ''),
    nullif(btrim(coalesce(p_district, '')), ''),
    p_latitude, p_longitude
  )
  returning * into v_customer;

  insert into public.customer_delivery_addresses (
    company_id, customer_id, label, is_default, country, governorate, city, district,
    street, building_number, floor, apartment, landmark, address_line, notes, latitude, longitude
  ) values (
    p_company_id, v_customer.id, 'default', true,
    nullif(btrim(coalesce(p_country, '')), ''),
    v_governorate,
    nullif(btrim(coalesce(p_city, '')), ''),
    nullif(btrim(coalesce(p_district, p_city_area, '')), ''),
    nullif(btrim(coalesce(p_street, '')), ''),
    nullif(btrim(coalesce(p_building_number, '')), ''),
    nullif(btrim(coalesce(p_floor, '')), ''),
    nullif(btrim(coalesce(p_apartment, '')), ''),
    nullif(btrim(coalesce(p_landmark, '')), ''),
    coalesce(v_address, v_city_area),
    v_notes, p_latitude, p_longitude
  );

  return public.restaurant_pos_customer_search(p_company_id, v_phone_e164, p_country_iso) -> 0;
end;
$$;

drop function if exists public.restaurant_accessible_branches();

create function public.restaurant_accessible_branches()
returns table (
  id uuid,
  name text,
  timezone text,
  latitude numeric,
  longitude numeric,
  country text,
  city text
)
language sql
stable
security definer
set search_path = public, internal
as $$
  select b.id, b.name, b.timezone, b.latitude, b.longitude, b.country, b.city
  from public.branches b
  where b.deleted_at is null
    and b.company_id = internal.current_company_id()
    and (
      internal.restaurant_can_access_branch(b.id)
      or (
        internal.restaurant_branch_in_scope(b.id)
        and (
          internal.company_has_permission(b.company_id, 'restaurant.pos.manage')
          or internal.company_has_permission(b.company_id, 'restaurant.tables.view')
          or internal.company_has_permission(b.company_id, 'restaurant.tables.manage')
          or internal.company_has_permission(b.company_id, 'restaurant.kitchen.view')
          or internal.company_has_permission(b.company_id, 'restaurant.kitchen.manage')
          or internal.company_has_permission(b.company_id, 'restaurant.orders.view')
          or internal.company_has_permission(b.company_id, 'restaurant.orders.manage')
          or internal.company_has_permission(b.company_id, 'restaurant.delivery.assign')
          or internal.company_has_permission(b.company_id, 'restaurant.drivers.view')
          or internal.company_has_permission(b.company_id, 'restaurant.reports.view')
        )
      )
    )
  order by b.name;
$$;

revoke all on function public.customer_delivery_address_list(uuid) from public, anon;
grant execute on function public.customer_delivery_address_list(uuid) to authenticated, service_role;
revoke all on function public.customer_delivery_address_save(uuid, uuid, text, boolean, text, text, text, text, text, text, text, text, text, text, text, double precision, double precision) from public, anon;
grant execute on function public.customer_delivery_address_save(uuid, uuid, text, boolean, text, text, text, text, text, text, text, text, text, text, text, double precision, double precision) to authenticated, service_role;
revoke all on function public.restaurant_pos_customer_search(uuid, text, text) from public, anon;
grant execute on function public.restaurant_pos_customer_search(uuid, text, text) to authenticated, service_role;
revoke all on function public.restaurant_pos_customer_create(uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, text, text, double precision, double precision) from public, anon;
grant execute on function public.restaurant_pos_customer_create(uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, text, text, double precision, double precision) to authenticated, service_role;
revoke all on function public.restaurant_accessible_branches() from public, anon;
grant execute on function public.restaurant_accessible_branches() to authenticated, service_role;

do $$
begin
  if has_function_privilege('anon', 'public.restaurant_pos_customer_search(uuid, text, text)', 'execute') then
    raise exception '610 fail-closed: POS customer search is granted to anon';
  end if;
  if has_function_privilege('anon', 'public.customer_delivery_address_save(uuid, uuid, text, boolean, text, text, text, text, text, text, text, text, text, text, text, double precision, double precision)', 'execute') then
    raise exception '610 fail-closed: customer address save is granted to anon';
  end if;
end $$;
