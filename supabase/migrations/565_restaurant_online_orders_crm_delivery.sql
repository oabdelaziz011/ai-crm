-- =============================================================================
-- 565 — Social order CRM link, status, coverage, cancel, and trip start time
-- =============================================================================
-- Confirmed channel orders attach to a CRM customer using the trusted channel
-- identity. A typed phone or name never matches an existing customer. Status,
-- coverage and cancellation stay on the existing order lifecycle. Trip lists
-- expose when collection started. Amounts and stored order currency are unchanged.
-- =============================================================================

create or replace function public.restaurant_delivery_trip_list(p_branch_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
begin
  v_company_id := internal.restaurant_assert_branch_permission(
    p_branch_id,
    array['restaurant.drivers.view', 'restaurant.drivers.manage', 'restaurant.delivery.assign'],
    'restaurant_delivery_forbidden'
  );

  return coalesce((
    select jsonb_agg(row_data order by created_at desc)
    from (
      select
        o.created_at,
        jsonb_build_object(
          'order_id', o.id,
          'order_number', o.order_number,
          'display_number', o.display_number,
          'display_date', o.display_date,
          'branch_id', o.branch_id,
          'branch_name', b.name,
          'zone_id', o.delivery_zone_id,
          'zone_name', z.name,
          'driver_id', a.driver_id,
          'driver_name', d.name,
          'order_status', o.status,
          'delivery_status', coalesce(o.delivery_status, 'unassigned'),
          'trip_id', t.id,
          'trip_status', t.status,
          'trip_opened_at', t.opened_at,
          'waiting_minutes', greatest(0, floor(extract(epoch from (now() - coalesce(t.opened_at, o.updated_at, o.created_at))) / 60)::integer),
          'created_at', o.created_at,
          'address', o.delivery_address_snapshot
        ) as row_data
      from public.restaurant_orders o
      join public.branches b on b.id = o.branch_id
      left join public.restaurant_delivery_zones z on z.id = o.delivery_zone_id
      left join public.restaurant_delivery_trip_orders link on link.order_id = o.id
      left join public.restaurant_delivery_trips t on t.id = link.trip_id and t.status <> 'cancelled'
      left join public.restaurant_delivery_assignments a
        on a.order_id = o.id
       and a.status in ('assigned', 'picked_up', 'out_for_delivery')
      left join public.restaurant_drivers d on d.id = a.driver_id
      where o.company_id = v_company_id
        and o.branch_id = p_branch_id
        and o.order_type = 'delivery'
        and o.status is distinct from 'cancelled'
        and coalesce(o.delivery_status, 'unassigned') is distinct from 'delivered'
      order by o.created_at desc
      limit 100
    ) listed
  ), '[]'::jsonb);
end;
$$;

create or replace function internal.restaurant_social_trusted_customer(p_conversation_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_conversation public.conversations;
  v_stamp text;
  v_customer uuid;
begin
  select * into v_conversation
  from public.conversations
  where id = p_conversation_id
    and deleted_at is null;
  if v_conversation.id is null then
    return null;
  end if;

  if v_conversation.metadata ? 'trustedChannelCustomerId' then
    v_stamp := nullif(btrim(coalesce(v_conversation.metadata->>'trustedChannelCustomerId', '')), '');
    if v_stamp is null then
      return null;
    end if;
    begin
      v_customer := v_stamp::uuid;
    exception when invalid_text_representation then
      return null;
    end;
  else
    v_customer := v_conversation.customer_id;
  end if;

  if v_customer is null then
    return null;
  end if;
  if not exists (
    select 1 from public.customers c
    where c.id = v_customer
      and c.company_id = v_conversation.company_id
  ) then
    return null;
  end if;
  return v_customer;
end;
$$;

create or replace function public.restaurant_social_attach_customer(
  p_conversation_id uuid,
  p_order_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_context public.restaurant_social_order_contexts;
  v_order public.restaurant_orders;
  v_conversation public.conversations;
  v_customer_id uuid;
  v_owner uuid;
  v_sender text;
  v_digits text;
  v_matches integer;
  v_name text;
  v_e164 text;
  v_created boolean := false;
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

  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and company_id = v_context.company_id
  for update;
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;
  if v_order.cart_id is distinct from v_context.cart_id
     and v_order.id is distinct from v_context.last_order_id then
    raise exception 'conversation_forbidden';
  end if;

  select * into v_conversation
  from public.conversations
  where id = p_conversation_id
    and company_id = v_context.company_id
    and deleted_at is null;
  if v_conversation.id is null then
    raise exception 'conversation_forbidden';
  end if;

  v_customer_id := coalesce(v_order.customer_id, internal.restaurant_social_trusted_customer(p_conversation_id));

  if v_customer_id is null and v_conversation.lead_id is not null then
    select l.customer_id into v_customer_id
    from public.leads l
    where l.id = v_conversation.lead_id
      and l.company_id = v_context.company_id
      and l.deleted_at is null
      and l.customer_id is not null;
  end if;

  select s.sender_external_id into v_sender
  from public.channel_sessions s
  where s.conversation_id = p_conversation_id
    and s.company_id = v_context.company_id
  order by s.updated_at desc
  limit 1;
  v_digits := nullif(regexp_replace(coalesce(v_sender, ''), '\D', '', 'g'), '');

  -- WhatsApp sender identity may match one existing customer. A typed guest phone never does.
  if v_customer_id is null and v_context.source_channel = 'whatsapp' and v_digits is not null then
    select count(*)::integer into v_matches
    from public.customers c
    where c.company_id = v_context.company_id
      and (
        regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') = v_digits
        or regexp_replace(coalesce(c.phone_e164, ''), '\D', '', 'g') = v_digits
        or regexp_replace(coalesce(c.phone_national, ''), '\D', '', 'g') = v_digits
      );
    if v_matches > 1 then
      return jsonb_build_object('linked', false, 'reason', 'ambiguous_channel_identity', 'customerId', null);
    end if;
    if v_matches = 1 then
      select c.id into v_customer_id
      from public.customers c
      where c.company_id = v_context.company_id
        and (
          regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') = v_digits
          or regexp_replace(coalesce(c.phone_e164, ''), '\D', '', 'g') = v_digits
          or regexp_replace(coalesce(c.phone_national, ''), '\D', '', 'g') = v_digits
        )
      limit 1;
    end if;
  end if;

  if v_customer_id is null then
    select p.user_id into v_owner
    from public.profiles p
    where p.company_id = v_context.company_id
      and coalesce(p.is_active, true)
      and p.user_id is not null
    order by p.created_at
    limit 1;
    if v_owner is null then
      return jsonb_build_object('linked', false, 'reason', 'customer_owner_missing', 'customerId', null);
    end if;

    v_name := nullif(btrim(coalesce(v_order.guest_contact->>'name', '')), '');
    if v_name is null then
      v_name := 'Channel customer';
    end if;
    if v_digits is not null and length(v_digits) between 8 and 15 then
      v_e164 := '+' || v_digits;
    end if;

    insert into public.customers (
      user_id, company_id, name, phone, phone_e164, phone_region_source, source, status
    ) values (
      v_owner,
      v_context.company_id,
      left(v_name, 200),
      case when v_context.source_channel = 'whatsapp' then v_digits else null end,
      case when v_context.source_channel = 'whatsapp' then v_e164 else null end,
      case when v_context.source_channel = 'whatsapp' and v_e164 is not null then 'channel' else null end,
      v_context.source_channel,
      'active'
    )
    returning id into v_customer_id;
    v_created := true;
  end if;

  update public.restaurant_orders
  set customer_id = v_customer_id
  where id = v_order.id
    and customer_id is null;

  update public.restaurant_carts
  set customer_id = v_customer_id
  where id = v_order.cart_id
    and customer_id is null;

  update public.conversations
  set customer_id = coalesce(customer_id, v_customer_id),
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('trustedChannelCustomerId', v_customer_id::text)
  where id = p_conversation_id
    and company_id = v_context.company_id;

  if v_conversation.lead_id is not null then
    update public.leads
    set customer_id = coalesce(customer_id, v_customer_id)
    where id = v_conversation.lead_id
      and company_id = v_context.company_id
      and deleted_at is null;
  end if;

  return jsonb_build_object(
    'linked', true,
    'created', v_created,
    'customerId', v_customer_id,
    'orderId', v_order.id
  );
end;
$$;

create or replace function public.restaurant_social_coverage_check(
  p_conversation_id uuid,
  p_latitude double precision,
  p_longitude double precision
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_context public.restaurant_social_order_contexts;
  v_zone public.restaurant_delivery_zones;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'restaurant_social_forbidden';
  end if;
  select * into v_context
  from public.restaurant_social_order_contexts
  where conversation_id = p_conversation_id;
  if v_context.conversation_id is null or v_context.branch_id is null then
    raise exception 'restaurant_branch_required';
  end if;
  if p_latitude is null or p_longitude is null
     or p_latitude < -90 or p_latitude > 90
     or p_longitude < -180 or p_longitude > 180 then
    raise exception 'delivery_location_required';
  end if;

  v_zone := internal.restaurant_resolve_delivery_zone(v_context.branch_id, p_latitude, p_longitude);
  if v_zone.id is null then
    return jsonb_build_object(
      'covered', false,
      'branchId', v_context.branch_id,
      'reason', 'delivery_area_uncovered'
    );
  end if;
  return jsonb_build_object(
    'covered', true,
    'branchId', v_context.branch_id,
    'zoneId', v_zone.id,
    'zoneName', v_zone.name,
    'deliveryFee', v_zone.delivery_fee,
    'currency', internal.restaurant_operational_currency(v_context.branch_id)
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
    'fulfillmentStatus', v_order.fulfillment_status,
    'fulfillmentMethod', v_order.fulfillment_method,
    'currency', v_order.currency,
    'total', v_order.total,
    'branchId', v_order.branch_id,
    'customerId', v_order.customer_id
  );
end;
$$;

create or replace function public.restaurant_social_customer_orders(p_conversation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_context public.restaurant_social_order_contexts;
  v_customer_id uuid;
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
  if v_customer_id is null then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'orderId', o.id,
      'orderNumber', o.order_number,
      'status', o.status,
      'paymentStatus', o.payment_status,
      'currency', o.currency,
      'total', o.total,
      'branchId', o.branch_id,
      'createdAt', o.created_at
    ) order by o.created_at desc)
    from (
      select *
      from public.restaurant_orders o
      where o.company_id = v_context.company_id
        and o.customer_id = v_customer_id
      order by o.created_at desc
      limit 10
    ) o
  ), '[]'::jsonb);
end;
$$;

create or replace function public.restaurant_social_cancel_order(
  p_conversation_id uuid,
  p_order_id uuid,
  p_customer_confirmed boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_context public.restaurant_social_order_contexts;
  v_customer_id uuid;
  v_order public.restaurant_orders;
  v_fulfillment text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'restaurant_social_forbidden';
  end if;
  if p_customer_confirmed is not true then
    raise exception 'restaurant_confirmation_required';
  end if;
  select * into v_context
  from public.restaurant_social_order_contexts
  where conversation_id = p_conversation_id;
  if v_context.conversation_id is null then
    raise exception 'conversation_forbidden';
  end if;
  v_customer_id := internal.restaurant_social_trusted_customer(p_conversation_id);

  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and company_id = v_context.company_id
  for update;
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;
  if v_order.id is distinct from v_context.last_order_id
     and v_order.cart_id is distinct from v_context.cart_id
     and (v_customer_id is null or v_order.customer_id is distinct from v_customer_id) then
    raise exception 'conversation_forbidden';
  end if;
  if v_order.status = 'cancelled' then
    return jsonb_build_object('cancelled', true, 'alreadyCancelled', true, 'orderId', v_order.id, 'status', v_order.status);
  end if;

  perform internal.restaurant_order_assert_status_transition(v_order.status, 'cancelled');
  v_fulfillment := v_order.fulfillment_status;
  if v_order.fulfillment_status not in ('delivered', 'cancelled') then
    v_fulfillment := 'cancelled';
  end if;
  update public.restaurant_orders
  set status = 'cancelled',
      fulfillment_status = v_fulfillment
  where id = v_order.id
  returning * into v_order;

  return jsonb_build_object(
    'cancelled', true,
    'alreadyCancelled', false,
    'orderId', v_order.id,
    'orderNumber', v_order.order_number,
    'status', v_order.status
  );
end;
$$;

revoke all on function internal.restaurant_social_trusted_customer(uuid) from public, anon, authenticated;
revoke all on function public.restaurant_social_attach_customer(uuid, uuid) from public, anon, authenticated;
revoke all on function public.restaurant_social_coverage_check(uuid, double precision, double precision) from public, anon, authenticated;
revoke all on function public.restaurant_social_order_status(uuid, uuid) from public, anon, authenticated;
revoke all on function public.restaurant_social_customer_orders(uuid) from public, anon, authenticated;
revoke all on function public.restaurant_social_cancel_order(uuid, uuid, boolean) from public, anon, authenticated;

grant execute on function public.restaurant_social_attach_customer(uuid, uuid) to service_role;
grant execute on function public.restaurant_social_coverage_check(uuid, double precision, double precision) to service_role;
grant execute on function public.restaurant_social_order_status(uuid, uuid) to service_role;
grant execute on function public.restaurant_social_customer_orders(uuid) to service_role;
grant execute on function public.restaurant_social_cancel_order(uuid, uuid, boolean) to service_role;

insert into public.tool_definitions (
  key, display_name, description, category, version, is_enabled,
  required_permissions, supported_states, input_schema, output_schema, timeout_ms, retry_policy
)
values
  ('restaurant_check_delivery_coverage', 'Check Restaurant Delivery Coverage', 'Check whether a map location is inside the selected branch delivery area and return the server delivery fee.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"latitude":{"type":"number"},"longitude":{"type":"number"}},"required":["latitude","longitude"]}'::jsonb, '{"type":"object"}'::jsonb, 15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_get_order_status', 'Restaurant Order Status', 'Return the status of this conversation restaurant order, or a previous order that belongs to the linked customer.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"orderId":{"type":"string"}}}'::jsonb, '{"type":"object"}'::jsonb, 15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_find_customer_orders', 'Find Restaurant Customer Orders', 'List recent restaurant orders for the customer already linked to this conversation. Never search by name alone.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{}}'::jsonb, '{"type":"object"}'::jsonb, 15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_cancel_order', 'Cancel Restaurant Order', 'Cancel a restaurant order only after the customer explicitly confirms, and only when the current order status still allows cancellation.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"orderId":{"type":"string"},"customerConfirmed":{"type":"boolean"}},"required":["orderId","customerConfirmed"]}'::jsonb, '{"type":"object"}'::jsonb, 20000, '{"maxAttempts":1,"backoffMs":500}'::jsonb)
on conflict (key) do update
set
  display_name = excluded.display_name,
  description = excluded.description,
  category = excluded.category,
  is_enabled = excluded.is_enabled,
  required_permissions = excluded.required_permissions,
  supported_states = excluded.supported_states,
  input_schema = excluded.input_schema,
  timeout_ms = excluded.timeout_ms;
