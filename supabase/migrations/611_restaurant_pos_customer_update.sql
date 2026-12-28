-- POS cashiers can edit a saved customer and the address used on the order.
-- Delivery coverage still comes from the customer area, not a separate zone pick.

create or replace function public.restaurant_pos_customer_update(
  p_company_id uuid,
  p_customer_id uuid,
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
  p_longitude double precision default null,
  p_address_id uuid default null,
  p_create_address boolean default false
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
  v_customer public.customers;
  v_address_id uuid := p_address_id;
  v_default boolean := false;
  v_row jsonb;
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
    raise exception 'module_disabled';
  end if;

  select * into v_customer
  from public.customers c
  where c.id = p_customer_id
    and c.company_id = p_company_id;
  if v_customer.id is null then
    raise exception 'customer_not_found';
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
      and c.id <> p_customer_id
      and (
        c.phone_e164 = v_phone_e164
        or c.secondary_phone_e164 = v_phone_e164
        or c.phone = v_phone_e164
        or internal.customer_normalize_phone(c.phone, coalesce(c.phone_country_iso, p_country_iso)) = v_phone_e164
        or (v_secondary_e164 is not null and (
          c.phone_e164 = v_secondary_e164
          or c.secondary_phone_e164 = v_secondary_e164
          or c.phone = v_secondary_e164
          or internal.customer_normalize_phone(c.phone, coalesce(c.phone_country_iso, p_country_iso)) = v_secondary_e164
        ))
      )
  ) then
    raise exception 'customer_phone_taken';
  end if;

  update public.customers
  set name = v_name,
      phone = v_phone_e164,
      phone_e164 = v_phone_e164,
      phone_national = v_phone_e164,
      phone_country_iso = nullif(upper(btrim(coalesce(p_country_iso, ''))), ''),
      secondary_phone = v_secondary_e164,
      secondary_phone_e164 = v_secondary_e164,
      notes = v_notes,
      updated_at = now()
  where id = p_customer_id
    and company_id = p_company_id;

  if coalesce(p_create_address, false) or v_address_id is null then
    if not exists (
      select 1 from public.customer_delivery_addresses a
      where a.customer_id = p_customer_id and a.company_id = p_company_id
    ) then
      v_default := true;
    end if;
    if v_default then
      update public.customer_delivery_addresses
      set is_default = false, updated_at = now()
      where customer_id = p_customer_id
        and company_id = p_company_id
        and is_default;
    end if;
    insert into public.customer_delivery_addresses (
      company_id, customer_id, label, is_default, country, governorate, city, district,
      street, building_number, floor, apartment, landmark, address_line, notes, latitude, longitude
    ) values (
      p_company_id, p_customer_id, null, v_default,
      nullif(btrim(coalesce(p_country, p_country_iso, '')), ''),
      v_governorate,
      nullif(btrim(coalesce(p_city, p_city_area, '')), ''),
      nullif(btrim(coalesce(p_district, p_city_area, '')), ''),
      nullif(btrim(coalesce(p_street, '')), ''),
      nullif(btrim(coalesce(p_building_number, '')), ''),
      nullif(btrim(coalesce(p_floor, '')), ''),
      nullif(btrim(coalesce(p_apartment, '')), ''),
      nullif(btrim(coalesce(p_landmark, '')), ''),
      coalesce(v_address, v_city_area),
      v_notes, p_latitude, p_longitude
    )
    returning id into v_address_id;
  else
    update public.customer_delivery_addresses
    set country = nullif(btrim(coalesce(p_country, p_country_iso, '')), ''),
        governorate = v_governorate,
        city = nullif(btrim(coalesce(p_city, p_city_area, '')), ''),
        district = nullif(btrim(coalesce(p_district, p_city_area, '')), ''),
        street = nullif(btrim(coalesce(p_street, '')), ''),
        building_number = nullif(btrim(coalesce(p_building_number, '')), ''),
        floor = nullif(btrim(coalesce(p_floor, '')), ''),
        apartment = nullif(btrim(coalesce(p_apartment, '')), ''),
        landmark = nullif(btrim(coalesce(p_landmark, '')), ''),
        address_line = coalesce(v_address, v_city_area),
        notes = v_notes,
        latitude = p_latitude,
        longitude = p_longitude,
        updated_at = now()
    where id = v_address_id
      and customer_id = p_customer_id
      and company_id = p_company_id;
    if not found then
      raise exception 'customer_address_not_found';
    end if;
  end if;

  if exists (
    select 1 from public.customer_delivery_addresses a
    where a.id = v_address_id and a.is_default
  ) then
    perform internal.customer_sync_default_address(p_customer_id);
  else
    update public.customers
    set delivery_governorate = v_governorate,
        delivery_city_area = v_city_area,
        delivery_city = nullif(btrim(coalesce(p_city, p_city_area, '')), ''),
        delivery_district = nullif(btrim(coalesce(p_district, p_city_area, '')), ''),
        delivery_address = coalesce(v_address, v_city_area),
        delivery_lat = p_latitude,
        delivery_lng = p_longitude,
        updated_at = now()
    where id = p_customer_id;
  end if;

  select value into v_row
  from jsonb_array_elements(public.restaurant_pos_customer_search(p_company_id, v_phone_e164, p_country_iso))
  where value->>'id' = p_customer_id::text
  limit 1;
  if v_row is null then
    raise exception 'customer_not_found';
  end if;
  return v_row;
end;
$$;

revoke all on function public.restaurant_pos_customer_update(uuid, uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, text, text, double precision, double precision, uuid, boolean) from public, anon;
grant execute on function public.restaurant_pos_customer_update(uuid, uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, text, text, double precision, double precision, uuid, boolean) to authenticated, service_role;

do $$
begin
  if has_function_privilege('anon', 'public.restaurant_pos_customer_update(uuid, uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, text, text, double precision, double precision, uuid, boolean)', 'execute') then
    raise exception '611 fail-closed: POS customer update is granted to anon';
  end if;
end $$;

notify pgrst, 'reload schema';
