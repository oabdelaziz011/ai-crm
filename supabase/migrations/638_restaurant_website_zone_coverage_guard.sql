-- Website pickup and delivery must match a mapped active zone on an eligible
-- accepting branch. Missing geometry and name-only matches do not grant coverage.
-- Zone coordinates, radii, fees, and branch settings stay unchanged.

create or replace function public.restaurant_website_assign_fulfillment(
  p_cart_id uuid,
  p_session_key text,
  p_method text,
  p_delivery_zone_id uuid,
  p_delivery_address jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_method text := nullif(btrim(coalesce(p_method, '')), '');
  v_zone public.restaurant_delivery_zones;
  v_route jsonb;
  v_branch_id uuid;
  v_zone_id uuid;
  v_status text;
  v_lat double precision;
  v_lng double precision;
  v_line text;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'restaurant_website_forbidden';
  end if;
  v_cart := internal.restaurant_cart_assert_open(
    internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate')
  );
  if v_cart.source_channel is distinct from 'website' then
    raise exception 'cart_forbidden';
  end if;
  if v_method is null or v_method not in ('pickup', 'delivery') then
    raise exception 'invalid_fulfillment_method';
  end if;
  if p_delivery_address is null or jsonb_typeof(p_delivery_address) <> 'object' then
    raise exception 'delivery_location_required';
  end if;

  begin
    v_lat := nullif(p_delivery_address->>'latitude', '')::double precision;
    v_lng := nullif(p_delivery_address->>'longitude', '')::double precision;
  exception when others then
    raise exception 'invalid_coordinates';
  end;
  if v_lat is null or v_lng is null then
    raise exception 'delivery_location_required';
  end if;

  if v_method = 'pickup' then
    v_route := internal.restaurant_route_pickup(v_cart.company_id, p_delivery_address);
  else
    if p_delivery_zone_id is null then
      raise exception 'delivery_zone_required';
    end if;
    v_line := nullif(btrim(coalesce(p_delivery_address->>'line1', '')), '');
    if v_line is null then
      raise exception 'invalid_delivery_address';
    end if;

    select z.* into v_zone
    from public.restaurant_delivery_zones z
    join public.restaurant_branch_settings bs
      on bs.branch_id = z.branch_id
     and bs.company_id = z.company_id
    join public.branches b
      on b.id = z.branch_id
    where z.id = p_delivery_zone_id
      and z.company_id = v_cart.company_id
      and z.is_active
      and z.coverage_kind is not null
      and bs.delivery_enabled
      and bs.accepting_orders
      and b.deleted_at is null
      and b.status = 'active';
    if v_zone.id is null then
      raise exception 'delivery_zone_inactive';
    end if;
    if not internal.restaurant_coverage_contains(v_zone.coverage_kind, v_zone.coverage, v_lat, v_lng) then
      raise exception 'delivery_area_uncovered';
    end if;

    v_route := internal.restaurant_route_delivery(v_cart.company_id, p_delivery_address);
  end if;

  v_status := coalesce(v_route->>'status', '');
  if v_status = 'NEEDS_PRECISE_LOCATION' then
    raise exception 'delivery_location_required';
  end if;
  if v_status = 'OUT_OF_COVERAGE' or coalesce((v_route->>'covered')::boolean, false) is not true then
    raise exception 'delivery_area_uncovered';
  end if;

  v_branch_id := nullif(v_route->>'branchId', '')::uuid;
  v_zone_id := nullif(v_route->>'zoneId', '')::uuid;
  if v_branch_id is null or v_zone_id is null then
    raise exception 'delivery_area_uncovered';
  end if;
  if v_method = 'delivery' and v_zone_id is distinct from p_delivery_zone_id then
    raise exception 'delivery_area_uncovered';
  end if;

  v_cart := internal.restaurant_website_replace_holding_cart(v_cart, v_branch_id);
  if v_method = 'pickup' then
    perform public.restaurant_cart_set_fulfillment(v_cart.id, 'pickup', null, p_delivery_address, p_session_key);
  else
    perform public.restaurant_cart_set_fulfillment(
      v_cart.id,
      'delivery',
      v_zone_id,
      p_delivery_address,
      p_session_key
    );
  end if;

  select * into v_cart from public.restaurant_carts where id = v_cart.id;
  return jsonb_build_object(
    'cartId', v_cart.id,
    'branchId', v_cart.branch_id,
    'zoneId', v_cart.delivery_zone_id
  );
end;
$$;

revoke all on function public.restaurant_website_assign_fulfillment(uuid, text, text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.restaurant_website_assign_fulfillment(uuid, text, text, uuid, jsonb) to service_role;
