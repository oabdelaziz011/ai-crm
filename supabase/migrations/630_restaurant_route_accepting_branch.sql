-- 625 - Restaurant routing assigns only branches that are accepting orders.
-- Coverage geometry, fees, and branch settings are unchanged. A closed branch
-- must not be selected just because one of its zones contains the customer point.
CREATE OR REPLACE FUNCTION internal.restaurant_route_delivery(p_company_id uuid, p_location jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'internal'
AS $function$
declare
  v_location jsonb;
  v_lat double precision;
  v_lng double precision;
  v_match_count integer := 0;
  v_branch_count integer := 0;
  v_best_priority integer;
  v_winner record;
  v_currency text;
  v_precise_message constant text :=
    'Please share your location or drop a precise map pin. A typed address alone is not enough to assign a branch.';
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
        'message', v_precise_message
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
      'message', v_precise_message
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
    and coalesce(bs.accepting_orders, false)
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
    and coalesce(bs.accepting_orders, false)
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
    and coalesce(bs.accepting_orders, false)
    and internal.restaurant_coverage_contains(z.coverage_kind, z.coverage, v_lat, v_lng);

  if v_branch_count <> 1 then
    return jsonb_build_object(
      'status', 'NEEDS_PRECISE_LOCATION',
      'covered', false,
      'branchAssigned', false,
      'reason', 'ambiguous_coverage',
      'location', v_location,
      'message', v_precise_message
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
    and coalesce(bs.accepting_orders, false)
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
$function$;

CREATE OR REPLACE FUNCTION internal.restaurant_route_pickup(p_company_id uuid, p_location jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'internal'
AS $function$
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
        'fulfillmentMethod', 'pickup',
        'reason', SQLERRM,
        'message', 'Please share a more precise location, including the map pin or full address.'
      );
  end;

  v_lat := nullif(v_location->>'latitude', '')::double precision;
  v_lng := nullif(v_location->>'longitude', '')::double precision;
  if v_lat is null or v_lng is null then
    return jsonb_build_object(
      'status', 'NEEDS_PRECISE_LOCATION',
      'covered', false,
      'branchAssigned', false,
      'fulfillmentMethod', 'pickup',
      'reason', 'coordinates_required',
      'location', v_location,
      'message', 'Please share a more precise location, including the map pin or full address.'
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
    and coalesce(bs.pickup_enabled, false)
    and coalesce(bs.accepting_orders, false)
    and internal.restaurant_coverage_contains(z.coverage_kind, z.coverage, v_lat, v_lng);

  if v_match_count = 0 then
    return jsonb_build_object(
      'status', 'OUT_OF_COVERAGE',
      'covered', false,
      'branchAssigned', false,
      'fulfillmentMethod', 'pickup',
      'reason', 'out_of_coverage',
      'location', v_location,
      'deliveryFee', 0,
      'message', 'Sorry, pickup is not available for your area.'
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
    and coalesce(bs.pickup_enabled, false)
    and coalesce(bs.accepting_orders, false)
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
    and coalesce(bs.pickup_enabled, false)
    and coalesce(bs.accepting_orders, false)
    and internal.restaurant_coverage_contains(z.coverage_kind, z.coverage, v_lat, v_lng);

  if v_branch_count <> 1 then
    return jsonb_build_object(
      'status', 'NEEDS_PRECISE_LOCATION',
      'covered', false,
      'branchAssigned', false,
      'fulfillmentMethod', 'pickup',
      'reason', 'ambiguous_coverage',
      'location', v_location,
      'message', 'Please share a more precise location, including the map pin or full address.'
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
    and coalesce(bs.pickup_enabled, false)
    and coalesce(bs.accepting_orders, false)
    and internal.restaurant_coverage_contains(z.coverage_kind, z.coverage, v_lat, v_lng)
  order by z.sort_order, z.name, z.id
  limit 1;

  v_currency := internal.restaurant_operational_currency(v_winner.branch_id);

  return jsonb_build_object(
    'status', 'COVERED',
    'covered', true,
    'branchAssigned', true,
    'fulfillmentMethod', 'pickup',
    'branchId', v_winner.branch_id,
    'branchName', v_winner.branch_name,
    'zoneId', v_winner.zone_id,
    'zoneName', v_winner.zone_name,
    'deliveryFee', 0,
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
$function$;

revoke all on function internal.restaurant_route_delivery(uuid, jsonb) from public, anon, authenticated;
revoke all on function internal.restaurant_route_pickup(uuid, jsonb) from public, anon, authenticated;
