-- Prepared for review. Do not apply until explicitly approved.
-- Driver assignment notifications must send a reusable location when the order
-- snapshot stores latitude/longitude or the older lat/lng keys.
-- Also registers the returning-customer restaurant tools.

create or replace function public.restaurant_driver_notification_resolve(p_notification_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_note public.restaurant_driver_notifications;
  v_assignment public.restaurant_delivery_assignments;
  v_driver public.restaurant_drivers;
  v_order public.restaurant_orders;
  v_branch public.branches;
  v_cfg jsonb;
  v_items text;
  v_address text;
  v_pickup text;
  v_phone text;
  v_instructions text;
  v_lat text;
  v_lng text;
  v_default_language text := 'en';
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'restaurant_notifications_forbidden';
  end if;

  select * into v_note
  from public.restaurant_driver_notifications
  where id = p_notification_id;
  if v_note.id is null then
    return jsonb_build_object('ok', false, 'reason', 'notification_not_found');
  end if;

  select * into v_assignment
  from public.restaurant_delivery_assignments
  where id = v_note.assignment_id
    and company_id = v_note.company_id
    and order_id = v_note.order_id
    and driver_id = v_note.driver_id;
  if v_assignment.id is null then
    return jsonb_build_object('ok', false, 'reason', 'assignment_mismatch');
  end if;
  if v_assignment.status = 'cancelled' then
    return jsonb_build_object('ok', false, 'reason', 'assignment_inactive');
  end if;

  select * into v_driver
  from public.restaurant_drivers
  where id = v_note.driver_id
    and company_id = v_note.company_id;
  if v_driver.id is null or v_driver.is_active is not true then
    return jsonb_build_object('ok', false, 'reason', 'driver_unavailable');
  end if;
  if v_driver.whatsapp_opt_in is not true then
    return jsonb_build_object('ok', false, 'reason', 'driver_whatsapp_not_configured');
  end if;
  v_phone := nullif(btrim(coalesce(v_driver.phone, '')), '');
  if v_phone is null or v_phone !~ '^\+[1-9][0-9]{7,14}$' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_driver_whatsapp');
  end if;

  v_cfg := internal.restaurant_driver_notification_event_config(v_note.company_id, v_note.event_key);
  if coalesce((v_cfg ->> 'enabled')::boolean, false) is not true then
    return jsonb_build_object('ok', false, 'reason', 'event_disabled');
  end if;

  select * into v_order
  from public.restaurant_orders
  where id = v_note.order_id
    and company_id = v_note.company_id;
  if v_order.id is null then
    return jsonb_build_object('ok', false, 'reason', 'order_not_found');
  end if;

  select coalesce(s.default_content_language, 'en') into v_default_language
  from public.restaurant_settings s
  where s.company_id = v_note.company_id;

  select * into v_branch
  from public.branches
  where id = v_order.branch_id
    and company_id = v_note.company_id;

  select string_agg(i.quantity::text || 'x ' || i.product_name, ', ' order by i.sort_order, i.created_at)
    into v_items
  from public.restaurant_order_items i
  where i.order_id = v_order.id
    and i.company_id = v_note.company_id;

  v_pickup := nullif(concat_ws(', ',
    nullif(btrim(coalesce(v_branch.address_line1, '')), ''),
    nullif(btrim(coalesce(v_branch.address_line2, '')), '')
  ), '');
  v_address := nullif(btrim(coalesce(
    v_order.delivery_address_snapshot ->> 'formatted',
    v_order.delivery_address_snapshot ->> 'address',
    v_order.delivery_address_snapshot ->> 'line1',
    ''
  )), '');
  if v_address is null and v_order.delivery_address_snapshot is not null then
    v_address := nullif(concat_ws(', ',
      nullif(btrim(coalesce(v_order.delivery_address_snapshot ->> 'street', '')), ''),
      nullif(btrim(coalesce(v_order.delivery_address_snapshot ->> 'area', '')), ''),
      nullif(btrim(coalesce(v_order.delivery_address_snapshot ->> 'city', '')), '')
    ), '');
  end if;
  v_lat := coalesce(
    nullif(btrim(coalesce(v_order.delivery_address_snapshot ->> 'lat', '')), ''),
    nullif(btrim(coalesce(v_order.delivery_address_snapshot ->> 'latitude', '')), '')
  );
  v_lng := coalesce(
    nullif(btrim(coalesce(v_order.delivery_address_snapshot ->> 'lng', '')), ''),
    nullif(btrim(coalesce(v_order.delivery_address_snapshot ->> 'longitude', '')), '')
  );
  if v_lat is not null and v_lng is not null then
    v_address := concat_ws(' ', v_address, '(' || v_lat || ', ' || v_lng || ')');
  end if;
  v_instructions := nullif(btrim(coalesce(
    v_order.delivery_address_snapshot ->> 'instructions',
    v_order.delivery_address_snapshot ->> 'notes',
    ''
  )), '');

  return jsonb_build_object(
    'ok', true,
    'companyId', v_note.company_id,
    'driverId', v_driver.id,
    'driverPhone', v_phone,
    'purpose', coalesce(v_cfg ->> 'purpose', case v_note.event_key
      when 'driver_assigned' then 'restaurant_driver_assigned'
      when 'order_ready_for_pickup' then 'restaurant_driver_ready_for_pickup'
      when 'delivery_completed' then 'restaurant_driver_delivery_completed'
      else 'restaurant_driver_trip_started'
    end),
    'language', v_note.language,
    'restaurantDefaultLanguage', coalesce(v_default_language, 'en'),
    'orderNumber', coalesce(v_order.display_number::text, v_order.order_number),
    'branchName', coalesce(v_branch.name, ''),
    'pickupAddress', coalesce(v_pickup, ''),
    'deliveryAddress', coalesce(v_address, ''),
    'customerContact', coalesce(nullif(btrim(coalesce(v_order.guest_contact ->> 'phone', '')), ''), ''),
    'orderSummary', coalesce(v_items, ''),
    'deliveryInstructions', coalesce(v_instructions, '')
  );
end;
$$;
revoke all on function public.restaurant_driver_notification_resolve(uuid) from public, anon, authenticated;
grant execute on function public.restaurant_driver_notification_resolve(uuid) to service_role;

insert into public.tool_definitions (
  key, display_name, description, category, version, is_enabled,
  required_permissions, supported_states, input_schema, output_schema, timeout_ms, retry_policy
)
values
  ('restaurant_list_saved_addresses', 'List Restaurant Saved Addresses', 'List saved delivery addresses for the customer already linked to this conversation. Never select an address automatically.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{}}'::jsonb, '{"type":"object"}'::jsonb, 15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_select_saved_address', 'Select Restaurant Saved Address', 'Use one saved address the customer explicitly chose. Coverage is checked only from stored coordinates.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"addressId":{"type":"string"}},"required":["addressId"]}'::jsonb, '{"type":"object"}'::jsonb, 15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_save_customer_address', 'Save Restaurant Customer Address', 'Save a new customer address only after the customer agrees. Does not overwrite the default address unless explicitly confirmed.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"saveForFuture":{"type":"boolean"}},"required":["saveForFuture"]}'::jsonb, '{"type":"object"}'::jsonb, 15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_update_customer_address', 'Update Restaurant Customer Address', 'Update one saved address that belongs to the linked customer. Historical order snapshots stay unchanged.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"addressId":{"type":"string"}},"required":["addressId"]}'::jsonb, '{"type":"object"}'::jsonb, 15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_set_default_address', 'Set Restaurant Default Address', 'Change the default saved address only after explicit confirmation. Does not select it for the current order.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"addressId":{"type":"string"},"customerConfirmed":{"type":"boolean"}},"required":["addressId","customerConfirmed"]}'::jsonb, '{"type":"object"}'::jsonb, 15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_reorder_previous_order', 'Reorder Previous Restaurant Order', 'Build a new cart from a previous order of the linked customer using current prices. Does not create an order.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"orderId":{"type":"string"},"replaceCartConfirmed":{"type":"boolean"},"keepAvailableOnly":{"type":"boolean"}}}'::jsonb, '{"type":"object"}'::jsonb, 20000, '{"maxAttempts":1,"backoffMs":500}'::jsonb)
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
