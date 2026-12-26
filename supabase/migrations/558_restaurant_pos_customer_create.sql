-- POS cashiers can save a first-time caller as a customer, including a detailed delivery address.

create or replace function public.restaurant_pos_customer_search(
  p_company_id uuid,
  p_query text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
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

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', matched.id,
    'name', matched.name,
    'phone', matched.phone,
    'governorate', matched.governorate,
    'city_area', matched.city_area,
    'address', matched.address,
    'notes', matched.notes
  ) order by matched.name), '[]'::jsonb)
    into v_rows
  from (
    select
      c.id,
      c.name,
      coalesce(nullif(btrim(c.phone), ''), nullif(btrim(c.phone_e164), ''), nullif(btrim(c.phone_national), '')) as phone,
      coalesce(nullif(btrim(c.delivery_governorate), ''), '') as governorate,
      coalesce(nullif(btrim(c.delivery_city_area), ''), '') as city_area,
      coalesce(nullif(btrim(c.delivery_address), ''), '') as address,
      coalesce(nullif(btrim(c.notes), ''), '') as notes
    from public.customers c
    where c.company_id = p_company_id
      and (
        c.name ilike '%' || replace(replace(v_query, '%', ''), '_', '') || '%'
        or coalesce(c.phone, '') ilike '%' || replace(replace(v_query, '%', ''), '_', '') || '%'
        or coalesce(c.phone_e164, '') ilike '%' || replace(replace(v_query, '%', ''), '_', '') || '%'
        or coalesce(c.phone_national, '') ilike '%' || replace(replace(v_query, '%', ''), '_', '') || '%'
      )
    order by c.name
    limit 8
  ) matched;

  return coalesce(v_rows, '[]'::jsonb);
end;
$$;

create or replace function public.restaurant_pos_customer_create(
  p_company_id uuid,
  p_name text,
  p_phone text,
  p_governorate text default null,
  p_city_area text default null,
  p_address text default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_phone text := nullif(btrim(coalesce(p_phone, '')), '');
  v_governorate text := nullif(btrim(coalesce(p_governorate, '')), '');
  v_city_area text := nullif(btrim(coalesce(p_city_area, '')), '');
  v_address text := nullif(btrim(coalesce(p_address, '')), '');
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_user_id uuid := auth.uid();
  v_customer public.customers;
begin
  if p_company_id is null then
    raise exception 'company_required';
  end if;
  if v_user_id is null then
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
  if v_phone is null or char_length(v_phone) < 6 then
    raise exception 'customer_phone_required';
  end if;
  if v_address is null then
    raise exception 'customer_address_required';
  end if;
  if exists (
    select 1
    from public.customers c
    where c.company_id = p_company_id
      and (
        btrim(coalesce(c.phone, '')) = v_phone
        or btrim(coalesce(c.phone_e164, '')) = v_phone
        or btrim(coalesce(c.phone_national, '')) = v_phone
      )
  ) then
    raise exception 'customer_phone_taken';
  end if;

  insert into public.customers (
    user_id,
    company_id,
    name,
    phone,
    notes,
    source,
    status,
    delivery_governorate,
    delivery_city_area,
    delivery_address
  ) values (
    v_user_id,
    p_company_id,
    v_name,
    v_phone,
    v_notes,
    'manual',
    'active',
    v_governorate,
    v_city_area,
    v_address
  )
  returning * into v_customer;

  return jsonb_build_object(
    'id', v_customer.id,
    'name', v_customer.name,
    'phone', coalesce(v_customer.phone, ''),
    'governorate', coalesce(v_customer.delivery_governorate, ''),
    'city_area', coalesce(v_customer.delivery_city_area, ''),
    'address', coalesce(v_customer.delivery_address, ''),
    'notes', coalesce(v_customer.notes, '')
  );
end;
$$;

revoke all on function public.restaurant_pos_customer_search(uuid, text) from public, anon;
grant execute on function public.restaurant_pos_customer_search(uuid, text) to authenticated, service_role;
revoke all on function public.restaurant_pos_customer_create(uuid, text, text, text, text, text, text) from public, anon;
grant execute on function public.restaurant_pos_customer_create(uuid, text, text, text, text, text, text) to authenticated, service_role;

do $$
begin
  if has_function_privilege('anon', 'public.restaurant_pos_customer_create(uuid, text, text, text, text, text, text)', 'execute') then
    raise exception '558 fail-closed: POS customer create is granted to anon';
  end if;
  if not has_function_privilege('authenticated', 'public.restaurant_pos_customer_create(uuid, text, text, text, text, text, text)', 'execute') then
    raise exception '558 fail-closed: POS customer create is not executable';
  end if;
end $$;
