-- =============================================================================
-- 576 — Delivery zone coverage priority for restaurant admins
-- =============================================================================
-- Adds coverage priority to the existing zone save RPC. Lower numbers win when
-- more than one active mapped zone covers the same customer point. Existing
-- zone fields, coverage validation, and tenant checks stay in place.
-- Also tightens the missing-coordinates routing message so the customer is
-- asked to share a location or a precise map pin. No geocoding is added.
-- =============================================================================

drop function if exists public.restaurant_delivery_zone_save(uuid, uuid, text, numeric, boolean, integer, text, jsonb);

create or replace function public.restaurant_delivery_zone_save(
  p_id uuid,
  p_branch_id uuid,
  p_name text,
  p_delivery_fee numeric,
  p_is_active boolean,
  p_sort_order integer,
  p_coverage_kind text default null,
  p_coverage jsonb default null,
  p_coverage_priority integer default null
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
  if p_coverage_priority is not null and p_coverage_priority < 0 then
    raise exception 'invalid_coverage_priority';
  end if;
  if v_kind is not null and not internal.restaurant_coverage_is_valid(v_kind, p_coverage) then
    raise exception 'invalid_coverage';
  end if;

  begin
    if p_id is null then
      insert into public.restaurant_delivery_zones (
        company_id, branch_id, name, delivery_fee, is_active, sort_order,
        coverage_kind, coverage, coverage_priority
      ) values (
        v_company_id, p_branch_id, v_name, round(p_delivery_fee, 2),
        coalesce(p_is_active, true), coalesce(p_sort_order, 0),
        v_kind, case when v_kind is null then null else p_coverage end,
        coalesce(p_coverage_priority, 0)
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
          coverage_priority = coalesce(p_coverage_priority, coverage_priority),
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

revoke all on function public.restaurant_delivery_zone_save(uuid, uuid, text, numeric, boolean, integer, text, jsonb, integer) from public, anon;
grant execute on function public.restaurant_delivery_zone_save(uuid, uuid, text, numeric, boolean, integer, text, jsonb, integer) to authenticated, service_role;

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

revoke all on function internal.restaurant_route_delivery(uuid, jsonb) from public, anon, authenticated;

do $$
begin
  if has_function_privilege('anon', 'public.restaurant_delivery_zone_save(uuid, uuid, text, numeric, boolean, integer, text, jsonb, integer)', 'execute') then
    raise exception '576 fail-closed: zone save is granted to anon';
  end if;
end $$;
