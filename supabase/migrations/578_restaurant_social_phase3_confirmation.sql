-- =============================================================================
-- 578 — Phase 3 social restaurant confirmation, pickup routing, and payments
-- =============================================================================
-- Reuses Phase 1 company coverage geometry and priority, Phase 2 carts, the
-- existing restaurant_order_confirm / restaurant_order_confirm_online path, and
-- restaurant merchant payment accounts. Pickup uses a dedicated resolver so
-- delivery_enabled checks stay unchanged. Customers never choose a branch.
-- This migration does not assign drivers, send lifecycle notifications, or
-- mark cash or online orders paid.
-- =============================================================================

alter table public.restaurant_social_order_contexts
  add column if not exists branch_resolved boolean not null default false,
  add column if not exists fulfillment_zone_id uuid,
  add column if not exists summary_fingerprint text,
  add column if not exists summary_payment_method text
    check (summary_payment_method is null or summary_payment_method in ('cash', 'online')),
  add column if not exists summary_presented_at timestamptz,
  add column if not exists last_latitude double precision,
  add column if not exists last_longitude double precision;

comment on column public.restaurant_social_order_contexts.branch_resolved is
  'True only after location routing assigned the serving branch. The Phase 2 holding branch is not a final order branch.';

create or replace function internal.restaurant_route_pickup(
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
$$;

create or replace function public.restaurant_pickup_route_resolve_for_company(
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
  return internal.restaurant_route_pickup(p_company_id, p_location);
end;
$$;

create or replace function internal.restaurant_social_store_route(
  p_conversation_id uuid,
  p_result jsonb,
  p_clear_delivery_zone boolean
)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_context public.restaurant_social_order_contexts;
  v_branch_id uuid;
  v_zone_id uuid;
  v_lat double precision;
  v_lng double precision;
begin
  select * into v_context
  from public.restaurant_social_order_contexts
  where conversation_id = p_conversation_id;
  if v_context.conversation_id is null then
    raise exception 'conversation_forbidden';
  end if;

  v_branch_id := nullif(p_result->>'branchId', '')::uuid;
  v_zone_id := nullif(p_result->>'zoneId', '')::uuid;
  v_lat := nullif(p_result->'location'->>'latitude', '')::double precision;
  v_lng := nullif(p_result->'location'->>'longitude', '')::double precision;
  if v_branch_id is null or v_zone_id is null then
    raise exception 'delivery_location_required';
  end if;
  if not exists (
    select 1
    from public.branches b
    where b.id = v_branch_id
      and b.company_id = v_context.company_id
      and b.deleted_at is null
      and b.status = 'active'
  ) then
    raise exception 'branch_forbidden';
  end if;

  update public.restaurant_social_order_contexts
  set branch_id = v_branch_id,
      branch_resolved = true,
      fulfillment_zone_id = v_zone_id,
      last_latitude = v_lat,
      last_longitude = v_lng,
      summary_fingerprint = case
        when branch_id is distinct from v_branch_id or fulfillment_zone_id is distinct from v_zone_id
          then null
        else summary_fingerprint
      end,
      summary_payment_method = case
        when branch_id is distinct from v_branch_id or fulfillment_zone_id is distinct from v_zone_id
          then null
        else summary_payment_method
      end,
      summary_presented_at = case
        when branch_id is distinct from v_branch_id or fulfillment_zone_id is distinct from v_zone_id
          then null
        else summary_presented_at
      end,
      updated_at = now()
  where conversation_id = p_conversation_id;

  if v_context.cart_id is not null then
    update public.restaurant_carts
    set branch_id = v_branch_id,
        delivery_zone_id = case when p_clear_delivery_zone then null else v_zone_id end,
        updated_at = now()
    where id = v_context.cart_id
      and company_id = v_context.company_id
      and status = 'open';
  end if;
end;
$$;

create or replace function public.restaurant_social_route_delivery(
  p_conversation_id uuid,
  p_location jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_context public.restaurant_social_order_contexts;
  v_result jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role'
     and current_user not in ('postgres', 'supabase_admin') then
    raise exception 'restaurant_social_forbidden';
  end if;

  select * into v_context
  from public.restaurant_social_order_contexts
  where conversation_id = p_conversation_id;
  if v_context.conversation_id is null then
    raise exception 'conversation_forbidden';
  end if;

  v_result := public.restaurant_delivery_route_resolve_for_company(v_context.company_id, p_location);

  if coalesce(v_result->>'status', '') = 'COVERED' then
    perform internal.restaurant_social_store_route(p_conversation_id, v_result, false);
  end if;

  return v_result || jsonb_build_object(
    'customerChoosesBranch', false,
    'branchAssigned', coalesce((v_result->>'branchAssigned')::boolean, false)
  );
end;
$$;

create or replace function public.restaurant_social_route_pickup(
  p_conversation_id uuid,
  p_location jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_context public.restaurant_social_order_contexts;
  v_result jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role'
     and current_user not in ('postgres', 'supabase_admin') then
    raise exception 'restaurant_social_forbidden';
  end if;

  select * into v_context
  from public.restaurant_social_order_contexts
  where conversation_id = p_conversation_id;
  if v_context.conversation_id is null then
    raise exception 'conversation_forbidden';
  end if;

  v_result := public.restaurant_pickup_route_resolve_for_company(v_context.company_id, p_location);

  if coalesce(v_result->>'status', '') = 'COVERED' then
    perform internal.restaurant_social_store_route(p_conversation_id, v_result, true);
  end if;

  return v_result || jsonb_build_object(
    'customerChoosesBranch', false,
    'branchAssigned', coalesce((v_result->>'branchAssigned')::boolean, false),
    'deliveryFee', 0
  );
end;
$$;

create or replace function internal.restaurant_social_cart_fingerprint(
  p_cart_id uuid,
  p_payment_method text
)
returns text
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_breakdown jsonb;
  v_items jsonb;
begin
  select * into v_cart from public.restaurant_carts where id = p_cart_id;
  if v_cart.id is null then
    return null;
  end if;
  v_breakdown := internal.restaurant_cart_price_breakdown(v_cart);
  select coalesce(jsonb_agg(jsonb_build_object(
    'productId', i.product_id,
    'quantity', i.quantity,
    'variantId', i.variant_id,
    'modifierIds', internal.restaurant_cart_item_modifier_ids(i.id, i.company_id),
    'specialInstructions', i.special_instructions
  ) order by i.sort_order, i.created_at, i.id), '[]'::jsonb)
  into v_items
  from public.restaurant_cart_items i
  where i.cart_id = v_cart.id;

  return encode(
    extensions.digest(
      concat_ws('|',
        v_cart.branch_id::text,
        coalesce(v_cart.fulfillment_method, ''),
        coalesce(v_cart.delivery_zone_id::text, ''),
        coalesce(v_cart.delivery_address::text, ''),
        coalesce(v_cart.guest_contact::text, ''),
        coalesce(p_payment_method, ''),
        coalesce(v_breakdown->>'subtotal', ''),
        coalesce(v_breakdown->>'discount_amount', ''),
        coalesce(v_breakdown->>'tax_amount', ''),
        coalesce(v_breakdown->>'delivery_fee', ''),
        coalesce(v_breakdown->>'total', ''),
        coalesce(v_breakdown->>'currency', ''),
        v_items::text
      ),
      'sha256'
    ),
    'hex'
  );
end;
$$;

create or replace function internal.restaurant_social_clear_summary()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cart_id uuid;
begin
  if tg_table_name = 'restaurant_carts' then
    v_cart_id := coalesce(new.id, old.id);
  else
    v_cart_id := coalesce(new.cart_id, old.cart_id);
  end if;
  update public.restaurant_social_order_contexts
  set summary_fingerprint = null,
      summary_payment_method = null,
      summary_presented_at = null,
      updated_at = now()
  where cart_id = v_cart_id
    and summary_fingerprint is not null;
  return coalesce(new, old);
end;
$$;

drop trigger if exists restaurant_carts_clear_social_summary on public.restaurant_carts;
create trigger restaurant_carts_clear_social_summary
after update of branch_id, fulfillment_method, delivery_zone_id, delivery_address, guest_contact
on public.restaurant_carts
for each row
execute function internal.restaurant_social_clear_summary();

drop trigger if exists restaurant_cart_items_clear_social_summary on public.restaurant_cart_items;
create trigger restaurant_cart_items_clear_social_summary
after insert or update or delete
on public.restaurant_cart_items
for each row
execute function internal.restaurant_social_clear_summary();

create or replace function public.restaurant_social_present_summary(
  p_conversation_id uuid,
  p_payment_method text
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_context public.restaurant_social_order_contexts;
  v_cart public.restaurant_carts;
  v_method text := nullif(btrim(coalesce(p_payment_method, '')), '');
  v_fingerprint text;
begin
  if coalesce(auth.role(), '') <> 'service_role'
     and current_user not in ('postgres', 'supabase_admin') then
    raise exception 'restaurant_social_forbidden';
  end if;
  if v_method is null or v_method not in ('cash', 'online') then
    raise exception 'payment_unavailable';
  end if;

  select * into v_context
  from public.restaurant_social_order_contexts
  where conversation_id = p_conversation_id
  for update;
  if v_context.conversation_id is null then
    raise exception 'conversation_forbidden';
  end if;
  if coalesce(v_context.branch_resolved, false) is not true or v_context.branch_id is null then
    raise exception 'restaurant_branch_required';
  end if;

  select * into v_cart
  from public.restaurant_carts
  where id = v_context.cart_id
    and company_id = v_context.company_id;
  if v_cart.id is null or v_cart.status <> 'open' then
    raise exception 'cart_not_found';
  end if;
  if v_cart.branch_id is distinct from v_context.branch_id then
    raise exception 'restaurant_branch_required';
  end if;

  v_fingerprint := internal.restaurant_social_cart_fingerprint(v_cart.id, v_method);
  update public.restaurant_social_order_contexts
  set summary_fingerprint = v_fingerprint,
      summary_payment_method = v_method,
      summary_presented_at = now(),
      updated_at = now()
  where conversation_id = p_conversation_id;

  return jsonb_build_object(
    'fingerprint', v_fingerprint,
    'paymentMethod', v_method,
    'branchId', v_context.branch_id,
    'branchResolved', true
  );
end;
$$;

create or replace function public.restaurant_social_assert_summary(
  p_conversation_id uuid,
  p_payment_method text
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_context public.restaurant_social_order_contexts;
  v_cart public.restaurant_carts;
  v_method text := nullif(btrim(coalesce(p_payment_method, '')), '');
  v_fingerprint text;
begin
  if coalesce(auth.role(), '') <> 'service_role'
     and current_user not in ('postgres', 'supabase_admin') then
    raise exception 'restaurant_social_forbidden';
  end if;

  select * into v_context
  from public.restaurant_social_order_contexts
  where conversation_id = p_conversation_id
  for update;
  if v_context.conversation_id is null then
    raise exception 'conversation_forbidden';
  end if;

  if v_context.last_order_id is not null then
    return jsonb_build_object(
      'alreadyConfirmed', true,
      'orderId', v_context.last_order_id
    );
  end if;

  if coalesce(v_context.branch_resolved, false) is not true then
    raise exception 'restaurant_branch_required';
  end if;
  if v_context.summary_fingerprint is null or v_context.summary_presented_at is null then
    raise exception 'restaurant_confirmation_required';
  end if;
  if v_method is null or v_method is distinct from v_context.summary_payment_method then
    raise exception 'restaurant_summary_changed';
  end if;

  select * into v_cart
  from public.restaurant_carts
  where id = v_context.cart_id
    and company_id = v_context.company_id;
  if v_cart.id is null then
    raise exception 'cart_not_found';
  end if;
  if v_cart.status = 'confirmed' then
    return jsonb_build_object('alreadyConfirmed', true, 'cartId', v_cart.id);
  end if;

  -- Re-price and re-check availability through the trusted breakdown.
  perform internal.restaurant_cart_price_breakdown(v_cart);
  v_fingerprint := internal.restaurant_social_cart_fingerprint(v_cart.id, v_method);
  if v_fingerprint is distinct from v_context.summary_fingerprint then
    update public.restaurant_social_order_contexts
    set summary_fingerprint = null,
        summary_payment_method = null,
        summary_presented_at = null,
        updated_at = now()
    where conversation_id = p_conversation_id;
    raise exception 'restaurant_summary_changed';
  end if;

  return jsonb_build_object(
    'alreadyConfirmed', false,
    'fingerprint', v_fingerprint,
    'cartId', v_cart.id,
    'branchId', v_cart.branch_id,
    'fulfillmentMethod', v_cart.fulfillment_method
  );
end;
$$;

create or replace function public.restaurant_social_payment_configuration(
  p_conversation_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_context public.restaurant_social_order_contexts;
  v_cod boolean := false;
  v_online boolean := false;
  v_merchant boolean := false;
begin
  if coalesce(auth.role(), '') <> 'service_role'
     and current_user not in ('postgres', 'supabase_admin') then
    raise exception 'restaurant_social_forbidden';
  end if;
  select * into v_context
  from public.restaurant_social_order_contexts
  where conversation_id = p_conversation_id;
  if v_context.conversation_id is null then
    raise exception 'conversation_forbidden';
  end if;

  if v_context.branch_id is not null then
    select coalesce(bs.cod_enabled, false), coalesce(bs.online_payment_enabled, false)
      into v_cod, v_online
    from public.restaurant_branch_settings bs
    where bs.branch_id = v_context.branch_id
      and bs.company_id = v_context.company_id;
  end if;
  v_merchant := internal.restaurant_merchant_verified(v_context.company_id);

  return jsonb_build_object(
    'cashEnabled', coalesce(v_cod, false),
    'onlinePaymentEnabled', coalesce(v_online, false) and v_merchant,
    'merchantVerified', v_merchant,
    'onlineUnavailableReason', case
      when not coalesce(v_online, false) then 'online_payment_disabled'
      when not v_merchant then 'merchant_account_missing'
      else null
    end
  );
end;
$$;

create or replace function public.restaurant_social_order_status(
  p_conversation_id uuid,
  p_order_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_context public.restaurant_social_order_contexts;
  v_customer_id uuid;
  v_order public.restaurant_orders;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'restaurant_social_forbidden';
  end if;
  select * into v_context
  from public.restaurant_social_order_contexts
  where conversation_id = p_conversation_id;
  if v_context.conversation_id is null then
    raise exception 'conversation_forbidden';
  end if;
  v_customer_id := internal.restaurant_social_trusted_customer(p_conversation_id);

  select * into v_order
  from public.restaurant_orders o
  where o.company_id = v_context.company_id
    and o.id = coalesce(p_order_id, v_context.last_order_id)
    and (
      o.id = v_context.last_order_id
      or o.cart_id = v_context.cart_id
      or (v_customer_id is not null and o.customer_id = v_customer_id)
    );
  if v_order.id is null then
    return jsonb_build_object('found', false);
  end if;
  return jsonb_build_object(
    'found', true,
    'orderId', v_order.id,
    'orderNumber', v_order.order_number,
    'status', v_order.status,
    'paymentStatus', v_order.payment_status,
    'paymentMethod', v_order.payment_method,
    'cashCollection', case
      when v_order.payment_method = 'cash' and v_order.payment_status = 'cod_pending'
        and v_order.fulfillment_method = 'delivery' then 'cash_on_delivery'
      when v_order.payment_method = 'cash' and v_order.payment_status = 'cod_pending'
        then 'cash_pending_collection'
      else null
    end,
    'fulfillmentStatus', v_order.fulfillment_status,
    'fulfillmentMethod', v_order.fulfillment_method,
    'currency', v_order.currency,
    'total', v_order.total,
    'branchId', v_order.branch_id,
    'branchSnapshot', v_order.branch_snapshot,
    'deliveryZoneId', v_order.delivery_zone_id,
    'deliveryZoneSnapshot', v_order.delivery_zone_snapshot,
    'customerId', v_order.customer_id,
    'paid', v_order.payment_status = 'paid'
  );
end;
$$;

-- Pickup orders keep the serving zone snapshot even though no delivery fee is charged.
create or replace function internal.restaurant_order_snapshot_fill()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_branch public.branches;
  v_zone public.restaurant_delivery_zones;
  v_zone_id uuid;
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

  v_zone_id := new.delivery_zone_id;
  if new.fulfillment_method = 'delivery' and v_zone_id is not null and new.delivery_zone_snapshot is null then
    select * into v_zone
    from public.restaurant_delivery_zones z
    where z.id = v_zone_id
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
  elsif new.fulfillment_method = 'pickup' and new.delivery_zone_snapshot is null then
    select c.fulfillment_zone_id into v_zone_id
    from public.restaurant_social_order_contexts c
    where c.cart_id = new.cart_id
      and c.company_id = new.company_id
    limit 1;
    if v_zone_id is not null then
      select * into v_zone
      from public.restaurant_delivery_zones z
      where z.id = v_zone_id
        and z.company_id = new.company_id
        and z.branch_id = new.branch_id;
      if v_zone.id is not null then
        new.delivery_zone_snapshot := jsonb_build_object(
          'id', v_zone.id,
          'name', v_zone.name,
          'branchId', v_zone.branch_id,
          'deliveryFee', 0,
          'coveragePriority', v_zone.coverage_priority,
          'coverageKind', v_zone.coverage_kind
        );
      end if;
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.restaurant_pickup_route_resolve_for_company(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.restaurant_social_route_pickup(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.restaurant_social_present_summary(uuid, text) from public, anon, authenticated;
revoke all on function public.restaurant_social_assert_summary(uuid, text) from public, anon, authenticated;
revoke all on function public.restaurant_social_payment_configuration(uuid) from public, anon, authenticated;
grant execute on function public.restaurant_pickup_route_resolve_for_company(uuid, jsonb) to service_role;
grant execute on function public.restaurant_social_route_pickup(uuid, jsonb) to service_role;
grant execute on function public.restaurant_social_present_summary(uuid, text) to service_role;
grant execute on function public.restaurant_social_assert_summary(uuid, text) to service_role;
grant execute on function public.restaurant_social_payment_configuration(uuid) to service_role;

insert into public.tool_definitions (
  key, display_name, description, category, version, is_enabled,
  required_permissions, supported_states, input_schema, output_schema, timeout_ms, retry_policy
)
values
  ('restaurant_resolve_fulfillment_branch', 'Resolve Restaurant Fulfillment Branch', 'Assign the delivery or pickup branch from the customer location. Never ask the customer to choose a branch.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"method":{"type":"string"},"latitude":{"type":"number"},"longitude":{"type":"number"}}}'::jsonb, '{"type":"object"}'::jsonb, 15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_present_order_summary', 'Present Restaurant Order Summary', 'Present the backend-priced order summary and ask the customer to confirm. Does not create an order.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"paymentMethod":{"type":"string"}},"required":["paymentMethod"]}'::jsonb, '{"type":"object"}'::jsonb, 15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_read_payment_configuration', 'Read Restaurant Payment Configuration', 'Read whether cash and online payment are available for this restaurant. Never returns merchant secrets.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{}}'::jsonb, '{"type":"object"}'::jsonb, 15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_create_payment_link', 'Create Restaurant Payment Link', 'Create a hosted checkout link for the confirmed unpaid online order. Does not mark the order paid.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"orderId":{"type":"string"}}}'::jsonb, '{"type":"object"}'::jsonb, 20000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_send_payment_link', 'Send Restaurant Payment Link', 'Send the hosted checkout link in this conversation. Does not mark the order paid.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"orderId":{"type":"string"}}}'::jsonb, '{"type":"object"}'::jsonb, 20000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_read_payment_status', 'Read Restaurant Payment Status', 'Read verified restaurant payment status from the backend. Never infer payment from a customer message.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"orderId":{"type":"string"}}}'::jsonb, '{"type":"object"}'::jsonb, 15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb)
on conflict (key) do update
set
  display_name = excluded.display_name,
  description = excluded.description,
  category = excluded.category,
  is_enabled = excluded.is_enabled,
  required_permissions = excluded.required_permissions,
  supported_states = excluded.supported_states,
  input_schema = excluded.input_schema,
  output_schema = excluded.output_schema,
  timeout_ms = excluded.timeout_ms,
  retry_policy = excluded.retry_policy,
  updated_at = now();

do $$
begin
  if has_function_privilege('anon', 'public.restaurant_social_route_pickup(uuid, jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.restaurant_social_route_pickup(uuid, jsonb)', 'execute')
     or has_function_privilege('anon', 'public.restaurant_pickup_route_resolve_for_company(uuid, jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.restaurant_pickup_route_resolve_for_company(uuid, jsonb)', 'execute') then
    raise exception '578 fail-closed: pickup routing is service_role only';
  end if;
  if pg_get_functiondef('internal.restaurant_route_delivery(uuid,jsonb)'::regprocedure) not like '%delivery_enabled%' then
    raise exception '578 fail-closed: delivery routing must keep delivery_enabled';
  end if;
end $$;
