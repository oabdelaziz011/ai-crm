-- Driver status messages must still send when the branch street address is blank.
-- Pickup falls back to the branch name. Delivery falls back to the pickup point.
-- Previously skipped driver rows for those missing fields are returned to pending.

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
  if v_note.event_key = 'assignment_cancelled' then
    if v_assignment.status is distinct from 'cancelled' then
      return jsonb_build_object('ok', false, 'reason', 'assignment_still_active');
    end if;
  elsif v_assignment.status = 'cancelled' then
    return jsonb_build_object('ok', false, 'reason', 'assignment_inactive');
  end if;

  select * into v_driver
  from public.restaurant_drivers
  where id = v_note.driver_id
    and company_id = v_note.company_id;
  if v_driver.id is null then
    return jsonb_build_object('ok', false, 'reason', 'driver_unavailable');
  end if;
  if v_note.event_key <> 'assignment_cancelled' and v_driver.is_active is not true then
    return jsonb_build_object('ok', false, 'reason', 'driver_unavailable');
  end if;
  if v_driver.whatsapp_opt_in is not true then
    return jsonb_build_object('ok', false, 'reason', 'driver_whatsapp_not_configured');
  end if;
  v_phone := internal.restaurant_normalize_whatsapp_phone(v_driver.phone);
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
  if v_pickup is null then
    v_pickup := nullif(btrim(coalesce(v_branch.name, '')), '');
  end if;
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
  if v_address is null then
    v_address := v_pickup;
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
      when 'assignment_cancelled' then 'restaurant_driver_assignment_cancelled'
      else 'restaurant_driver_trip_started'
    end),
    'language', v_note.language,
    'restaurantDefaultLanguage', coalesce(v_default_language, 'en'),
    'orderNumber', coalesce(v_order.display_number::text, v_order.order_number),
    'branchName', coalesce(v_branch.name, ''),
    'pickupAddress', coalesce(v_pickup, ''),
    'deliveryAddress', coalesce(v_address, ''),
    'customerContact', coalesce(
      internal.restaurant_normalize_whatsapp_phone(v_order.guest_contact ->> 'phone'),
      nullif(btrim(coalesce(v_order.guest_contact ->> 'phone', '')), ''),
      ''
    ),
    'orderSummary', coalesce(v_items, ''),
    'deliveryInstructions', coalesce(v_instructions, '')
  );
end;
$$;

revoke all on function public.restaurant_driver_notification_resolve(uuid) from public, anon, authenticated;
grant execute on function public.restaurant_driver_notification_resolve(uuid) to service_role;

update public.restaurant_driver_notifications
set state = 'pending',
    last_error = null,
    updated_at = now()
where state = 'skipped'
  and last_error in ('missing_template_params', 'invalid_driver_whatsapp');
