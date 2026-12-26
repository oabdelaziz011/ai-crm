-- =============================================================================
-- 587 — Restaurant notifications page support and platform template library
-- =============================================================================
-- Extends the existing WhatsApp master library. Does not create a second Meta
-- approval store. Company approval remains in company_whatsapp_templates.
-- Existing restaurant notification flags and configs are preserved.
-- New restaurant_settings rows default customer events to off.
-- DO NOT apply to production without explicit approval.
-- =============================================================================

alter table public.whatsapp_master_templates
  add column if not exists library_category text,
  add column if not exists display_name text,
  add column if not exists module_key text;

comment on column public.whatsapp_master_templates.library_category is
  'Central library category. Approval is never stored on the master row.';

alter table public.restaurant_settings
  alter column customer_notification_config set default '{
    "events": {
      "order_confirmed": false,
      "payment_confirmed": false,
      "payment_failed": false,
      "kitchen_preparing": false,
      "order_ready": false,
      "order_cancelled": false,
      "driver_assigned": false,
      "delivery_started": false,
      "delivery_delivered": false,
      "delivery_failed": false
    }
  }'::jsonb;

alter table public.restaurant_driver_notifications
  drop constraint if exists restaurant_driver_notifications_event_key_check;

alter table public.restaurant_driver_notifications
  add constraint restaurant_driver_notifications_event_key_check
  check (event_key in (
    'driver_assigned',
    'order_ready_for_pickup',
    'delivery_trip_started',
    'delivery_completed'
  ));

create or replace function internal.restaurant_driver_notification_enqueue(
  p_assignment public.restaurant_delivery_assignments,
  p_event_key text
)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cfg jsonb;
  v_language text := 'en';
begin
  if p_assignment.id is null or p_assignment.company_id is null then
    return;
  end if;
  if p_event_key not in ('driver_assigned', 'order_ready_for_pickup', 'delivery_trip_started', 'delivery_completed') then
    return;
  end if;
  v_cfg := internal.restaurant_driver_notification_event_config(p_assignment.company_id, p_event_key);
  if coalesce((v_cfg ->> 'enabled')::boolean, false) is not true then
    return;
  end if;
  select coalesce(s.default_content_language, 'en') into v_language
  from public.restaurant_settings s
  where s.company_id = p_assignment.company_id;
  if v_language not in ('ar', 'en', 'de') then
    v_language := 'en';
  end if;
  insert into public.restaurant_driver_notifications (
    company_id, order_id, assignment_id, driver_id, event_key, language, state
  ) values (
    p_assignment.company_id,
    p_assignment.order_id,
    p_assignment.id,
    p_assignment.driver_id,
    p_event_key,
    v_language,
    'pending'
  )
  on conflict (company_id, assignment_id, event_key) do nothing;
end;
$$;

create or replace function internal.restaurant_driver_notification_queue_assignment()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
begin
  if tg_op = 'INSERT' and new.status = 'assigned' then
    perform internal.restaurant_driver_notification_enqueue(new, 'driver_assigned');
    select * into v_order from public.restaurant_orders where id = new.order_id and company_id = new.company_id;
    if v_order.id is not null and internal.restaurant_kitchen_is_ready(v_order) then
      perform internal.restaurant_driver_notification_enqueue(new, 'order_ready_for_pickup');
    end if;
  elsif tg_op = 'UPDATE'
     and new.status = 'out_for_delivery'
     and old.status is distinct from 'out_for_delivery' then
    perform internal.restaurant_driver_notification_enqueue(new, 'delivery_trip_started');
  elsif tg_op = 'UPDATE'
     and new.status = 'delivered'
     and old.status is distinct from 'delivered' then
    perform internal.restaurant_driver_notification_enqueue(new, 'delivery_completed');
  end if;
  return new;
end;
$$;

create or replace function public.restaurant_settings_save_notification_config(
  p_customer_enabled boolean,
  p_customer_config jsonb,
  p_driver_enabled boolean,
  p_driver_config jsonb
)
returns public.restaurant_settings
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.restaurant_settings;
  v_customer jsonb := coalesce(p_customer_config, '{}'::jsonb);
  v_driver jsonb := coalesce(p_driver_config, '{}'::jsonb);
  v_event text;
  v_purpose text;
  v_allowed_customer text[] := array[
    'order_confirmed', 'payment_confirmed', 'payment_failed', 'payment_partially_refunded',
    'payment_refunded', 'kitchen_preparing', 'order_cancelled', 'order_ready',
    'driver_assigned', 'delivery_started', 'delivery_failed', 'delivery_returned', 'delivery_delivered'
  ];
  v_allowed_driver text[] := array[
    'driver_assigned', 'order_ready_for_pickup', 'delivery_trip_started', 'delivery_completed'
  ];
  v_allowed_purposes text[] := array[
    'restaurant_order_confirmation',
    'restaurant_customer_payment_confirmed',
    'restaurant_customer_order_status',
    'restaurant_customer_pickup_ready',
    'restaurant_customer_delivery_update',
    'restaurant_customer_payment_refunded',
    'restaurant_customer_payment_partially_refunded',
    'restaurant_customer_delivery_returned',
    'restaurant_driver_assigned',
    'restaurant_driver_ready_for_pickup',
    'restaurant_driver_trip_started',
    'restaurant_driver_delivery_completed'
  ];
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.settings.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_settings_forbidden';
  end if;
  if jsonb_typeof(v_customer) <> 'object' or jsonb_typeof(v_driver) <> 'object' then
    raise exception 'invalid_notification_config';
  end if;

  if v_customer ? 'events' then
    if jsonb_typeof(v_customer -> 'events') <> 'object' then
      raise exception 'invalid_notification_config';
    end if;
    for v_event in select jsonb_object_keys(v_customer -> 'events')
    loop
      if not (v_event = any (v_allowed_customer)) then
        raise exception 'invalid_notification_event';
      end if;
      if jsonb_typeof(v_customer -> 'events' -> v_event) <> 'boolean' then
        raise exception 'invalid_notification_config';
      end if;
    end loop;
  end if;
  if v_customer ? 'templates' then
    if jsonb_typeof(v_customer -> 'templates') <> 'object' then
      raise exception 'invalid_notification_config';
    end if;
    for v_event, v_purpose in select key, value from jsonb_each_text(v_customer -> 'templates')
    loop
      if not (v_event = any (v_allowed_customer)) then
        raise exception 'invalid_notification_event';
      end if;
      if v_purpose is not null and btrim(v_purpose) <> '' and not (v_purpose = any (v_allowed_purposes)) then
        raise exception 'invalid_notification_template';
      end if;
    end loop;
  end if;

  for v_event in select unnest(v_allowed_driver)
  loop
    if v_driver ? v_event then
      if jsonb_typeof(v_driver -> v_event) <> 'object' then
        raise exception 'invalid_notification_config';
      end if;
      if (v_driver -> v_event) ? 'enabled'
         and jsonb_typeof(v_driver -> v_event -> 'enabled') <> 'boolean' then
        raise exception 'invalid_notification_config';
      end if;
      v_purpose := nullif(btrim(coalesce(v_driver -> v_event ->> 'purpose', '')), '');
      if v_purpose is not null and not (v_purpose = any (v_allowed_purposes)) then
        raise exception 'invalid_notification_template';
      end if;
    end if;
  end loop;

  update public.restaurant_settings
  set customer_order_notifications_enabled = coalesce(p_customer_enabled, false),
      driver_notifications_enabled = coalesce(p_driver_enabled, false),
      customer_notification_config = v_customer,
      driver_notification_config = v_driver,
      updated_at = now()
  where company_id = v_company_id
  returning * into v_row;
  if v_row.company_id is null then
    raise exception 'restaurant_settings_missing';
  end if;
  if not coalesce(p_customer_enabled, false) then
    perform internal.restaurant_customer_notification_skip_disabled(v_company_id);
  end if;
  if not coalesce(p_driver_enabled, false) then
    update public.restaurant_driver_notifications
    set state = 'skipped',
        last_error = 'notifications_disabled',
        updated_at = now()
    where company_id = v_company_id
      and state in ('pending', 'failed', 'blocked');
  end if;
  return v_row;
end;
$$;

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
  if v_order.delivery_address_snapshot ? 'lat' and v_order.delivery_address_snapshot ? 'lng' then
    v_address := concat_ws(' ', v_address, '(' || (v_order.delivery_address_snapshot ->> 'lat') || ', ' || (v_order.delivery_address_snapshot ->> 'lng') || ')');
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

insert into public.whatsapp_master_templates (
  purpose_key, language_code, meta_template_name, category, meta_body, local_body, variable_keys,
  version, status, library_category, display_name, module_key
)
select *
from (
  values
    ('restaurant_order_confirmation', 'en_US', 'valueor_restaurant_order_confirmation', 'UTILITY',
     'We received your restaurant order {{1}}. Total {{2}}. Thank you for ordering with us.',
     'We received your restaurant order {{1}}. Total {{2}}. Thank you for ordering with us.',
     array['orderNumber','totalAmount'], 1, 'active', 'restaurant_customer', 'Restaurant order confirmation', 'restaurants'),
    ('restaurant_order_confirmation', 'ar', 'valueor_restaurant_order_confirmation', 'UTILITY',
     'استلمنا طلبك من المطعم رقم {{1}}. الإجمالي {{2}}. شكراً لطلبك منا.',
     'استلمنا طلبك من المطعم رقم {{1}}. الإجمالي {{2}}. شكراً لطلبك منا.',
     array['orderNumber','totalAmount'], 1, 'active', 'restaurant_customer', 'Restaurant order confirmation', 'restaurants'),
    ('restaurant_order_confirmation', 'de', 'valueor_restaurant_order_confirmation', 'UTILITY',
     'Wir haben Ihre Restaurantbestellung {{1}} erhalten. Gesamt {{2}}. Vielen Dank für Ihre Bestellung.',
     'Wir haben Ihre Restaurantbestellung {{1}} erhalten. Gesamt {{2}}. Vielen Dank für Ihre Bestellung.',
     array['orderNumber','totalAmount'], 1, 'active', 'restaurant_customer', 'Restaurant order confirmation', 'restaurants'),
    ('restaurant_customer_payment_confirmed', 'en_US', 'valueor_restaurant_customer_payment_confirmed', 'UTILITY',
     'Payment for restaurant order {{1}} is confirmed. Thank you.',
     'Payment for restaurant order {{1}} is confirmed. Thank you.',
     array['orderNumber'], 1, 'active', 'payment', 'Restaurant payment confirmation', 'restaurants'),
    ('restaurant_customer_payment_confirmed', 'ar', 'valueor_restaurant_customer_payment_confirmed', 'UTILITY',
     'تم تأكيد دفع طلب المطعم {{1}}. شكراً لك.',
     'تم تأكيد دفع طلب المطعم {{1}}. شكراً لك.',
     array['orderNumber'], 1, 'active', 'payment', 'Restaurant payment confirmation', 'restaurants'),
    ('restaurant_customer_payment_confirmed', 'de', 'valueor_restaurant_customer_payment_confirmed', 'UTILITY',
     'Die Zahlung für Restaurantbestellung {{1}} ist bestätigt. Vielen Dank.',
     'Die Zahlung für Restaurantbestellung {{1}} ist bestätigt. Vielen Dank.',
     array['orderNumber'], 1, 'active', 'payment', 'Restaurant payment confirmation', 'restaurants'),
    ('restaurant_customer_order_status', 'en_US', 'valueor_restaurant_customer_order_status', 'UTILITY',
     'Restaurant order {{1}} is now {{2}}.',
     'Restaurant order {{1}} is now {{2}}.',
     array['orderNumber','orderStatus'], 1, 'active', 'restaurant_customer', 'Restaurant order status', 'restaurants'),
    ('restaurant_customer_order_status', 'ar', 'valueor_restaurant_customer_order_status', 'UTILITY',
     'طلب المطعم {{1}} أصبح الآن {{2}}.',
     'طلب المطعم {{1}} أصبح الآن {{2}}.',
     array['orderNumber','orderStatus'], 1, 'active', 'restaurant_customer', 'Restaurant order status', 'restaurants'),
    ('restaurant_customer_order_status', 'de', 'valueor_restaurant_customer_order_status', 'UTILITY',
     'Restaurantbestellung {{1}} ist jetzt {{2}}.',
     'Restaurantbestellung {{1}} ist jetzt {{2}}.',
     array['orderNumber','orderStatus'], 1, 'active', 'restaurant_customer', 'Restaurant order status', 'restaurants'),
    ('restaurant_customer_pickup_ready', 'en_US', 'valueor_restaurant_customer_pickup_ready', 'UTILITY',
     'Restaurant order {{1}} is ready for pickup at {{2}}.',
     'Restaurant order {{1}} is ready for pickup at {{2}}.',
     array['orderNumber','branchName'], 1, 'active', 'restaurant_customer', 'Restaurant pickup ready', 'restaurants'),
    ('restaurant_customer_pickup_ready', 'ar', 'valueor_restaurant_customer_pickup_ready', 'UTILITY',
     'طلب المطعم {{1}} جاهز للاستلام من {{2}}.',
     'طلب المطعم {{1}} جاهز للاستلام من {{2}}.',
     array['orderNumber','branchName'], 1, 'active', 'restaurant_customer', 'Restaurant pickup ready', 'restaurants'),
    ('restaurant_customer_pickup_ready', 'de', 'valueor_restaurant_customer_pickup_ready', 'UTILITY',
     'Restaurantbestellung {{1}} ist abholbereit bei {{2}}.',
     'Restaurantbestellung {{1}} ist abholbereit bei {{2}}.',
     array['orderNumber','branchName'], 1, 'active', 'restaurant_customer', 'Restaurant pickup ready', 'restaurants'),
    ('restaurant_customer_delivery_update', 'en_US', 'valueor_restaurant_customer_delivery_update', 'UTILITY',
     'Restaurant order {{1}} delivery update: {{2}}.',
     'Restaurant order {{1}} delivery update: {{2}}.',
     array['orderNumber','deliveryStatus'], 1, 'active', 'restaurant_customer', 'Restaurant delivery update', 'restaurants'),
    ('restaurant_customer_delivery_update', 'ar', 'valueor_restaurant_customer_delivery_update', 'UTILITY',
     'تحديث توصيل طلب المطعم {{1}}: {{2}}.',
     'تحديث توصيل طلب المطعم {{1}}: {{2}}.',
     array['orderNumber','deliveryStatus'], 1, 'active', 'restaurant_customer', 'Restaurant delivery update', 'restaurants'),
    ('restaurant_customer_delivery_update', 'de', 'valueor_restaurant_customer_delivery_update', 'UTILITY',
     'Lieferupdate für Restaurantbestellung {{1}}: {{2}}.',
     'Lieferupdate für Restaurantbestellung {{1}}: {{2}}.',
     array['orderNumber','deliveryStatus'], 1, 'active', 'restaurant_customer', 'Restaurant delivery update', 'restaurants'),
    ('restaurant_driver_assigned', 'en_US', 'valueor_restaurant_driver_assigned', 'UTILITY',
     'Delivery assignment for order {{1}}. Pickup {{2}} at {{3}}. Deliver to {{4}}. Contact {{5}}. Items {{6}}. Notes {{7}}. Collect from the branch.',
     'Delivery assignment for order {{1}}. Pickup {{2}} at {{3}}. Deliver to {{4}}. Contact {{5}}. Items {{6}}. Notes {{7}}. Collect from the branch.',
     array['orderNumber','branchName','pickupAddress','deliveryAddress','customerContact','orderSummary','deliveryInstructions'],
     1, 'active', 'restaurant_driver', 'Driver assigned', 'restaurants'),
    ('restaurant_driver_assigned', 'ar', 'valueor_restaurant_driver_assigned', 'UTILITY',
     'مهمة توصيل للطلب {{1}}. الاستلام من {{2}} في {{3}}. التسليم إلى {{4}}. التواصل {{5}}. الأصناف {{6}}. ملاحظات {{7}}. يرجى الاستلام من الفرع.',
     'مهمة توصيل للطلب {{1}}. الاستلام من {{2}} في {{3}}. التسليم إلى {{4}}. التواصل {{5}}. الأصناف {{6}}. ملاحظات {{7}}. يرجى الاستلام من الفرع.',
     array['orderNumber','branchName','pickupAddress','deliveryAddress','customerContact','orderSummary','deliveryInstructions'],
     1, 'active', 'restaurant_driver', 'Driver assigned', 'restaurants'),
    ('restaurant_driver_assigned', 'de', 'valueor_restaurant_driver_assigned', 'UTILITY',
     'Lieferauftrag {{1}}. Abholung bei {{2}}, {{3}}. Zustellung an {{4}}. Kontakt {{5}}. Artikel {{6}}. Hinweise {{7}}. Bitte in der Filiale abholen.',
     'Lieferauftrag {{1}}. Abholung bei {{2}}, {{3}}. Zustellung an {{4}}. Kontakt {{5}}. Artikel {{6}}. Hinweise {{7}}. Bitte in der Filiale abholen.',
     array['orderNumber','branchName','pickupAddress','deliveryAddress','customerContact','orderSummary','deliveryInstructions'],
     1, 'active', 'restaurant_driver', 'Driver assigned', 'restaurants'),
    ('restaurant_driver_ready_for_pickup', 'en_US', 'valueor_restaurant_driver_ready_for_pickup', 'UTILITY',
     'Order {{1}} is ready for pickup at {{2}}, {{3}}. Please collect it from the branch.',
     'Order {{1}} is ready for pickup at {{2}}, {{3}}. Please collect it from the branch.',
     array['orderNumber','branchName','pickupAddress'], 1, 'active', 'restaurant_driver', 'Order ready for pickup', 'restaurants'),
    ('restaurant_driver_ready_for_pickup', 'ar', 'valueor_restaurant_driver_ready_for_pickup', 'UTILITY',
     'الطلب {{1}} جاهز للاستلام من {{2}}، {{3}}. يرجى استلامه من الفرع.',
     'الطلب {{1}} جاهز للاستلام من {{2}}، {{3}}. يرجى استلامه من الفرع.',
     array['orderNumber','branchName','pickupAddress'], 1, 'active', 'restaurant_driver', 'Order ready for pickup', 'restaurants'),
    ('restaurant_driver_ready_for_pickup', 'de', 'valueor_restaurant_driver_ready_for_pickup', 'UTILITY',
     'Bestellung {{1}} ist abholbereit bei {{2}}, {{3}}. Bitte in der Filiale abholen.',
     'Bestellung {{1}} ist abholbereit bei {{2}}, {{3}}. Bitte in der Filiale abholen.',
     array['orderNumber','branchName','pickupAddress'], 1, 'active', 'restaurant_driver', 'Order ready for pickup', 'restaurants'),
    ('restaurant_driver_trip_started', 'en_US', 'valueor_restaurant_driver_trip_started', 'UTILITY',
     'Delivery trip started for order {{1}}. Destination {{2}}. Contact {{3}}. Drive safely.',
     'Delivery trip started for order {{1}}. Destination {{2}}. Contact {{3}}. Drive safely.',
     array['orderNumber','deliveryAddress','customerContact'], 1, 'active', 'restaurant_driver', 'Delivery trip started', 'restaurants'),
    ('restaurant_driver_trip_started', 'ar', 'valueor_restaurant_driver_trip_started', 'UTILITY',
     'بدأت رحلة توصيل الطلب {{1}}. الوجهة {{2}}. التواصل {{3}}. قد بأمان.',
     'بدأت رحلة توصيل الطلب {{1}}. الوجهة {{2}}. التواصل {{3}}. قد بأمان.',
     array['orderNumber','deliveryAddress','customerContact'], 1, 'active', 'restaurant_driver', 'Delivery trip started', 'restaurants'),
    ('restaurant_driver_trip_started', 'de', 'valueor_restaurant_driver_trip_started', 'UTILITY',
     'Liefertour für Bestellung {{1}} gestartet. Ziel {{2}}. Kontakt {{3}}. Gute Fahrt.',
     'Liefertour für Bestellung {{1}} gestartet. Ziel {{2}}. Kontakt {{3}}. Gute Fahrt.',
     array['orderNumber','deliveryAddress','customerContact'], 1, 'active', 'restaurant_driver', 'Delivery trip started', 'restaurants'),
    ('restaurant_driver_delivery_completed', 'en_US', 'valueor_restaurant_driver_delivery_completed', 'UTILITY',
     'Delivery for order {{1}} is complete. Thank you.',
     'Delivery for order {{1}} is complete. Thank you.',
     array['orderNumber'], 1, 'active', 'restaurant_driver', 'Delivery completed', 'restaurants'),
    ('restaurant_driver_delivery_completed', 'ar', 'valueor_restaurant_driver_delivery_completed', 'UTILITY',
     'اكتمل توصيل الطلب {{1}}. شكراً لك.',
     'اكتمل توصيل الطلب {{1}}. شكراً لك.',
     array['orderNumber'], 1, 'active', 'restaurant_driver', 'Delivery completed', 'restaurants'),
    ('restaurant_driver_delivery_completed', 'de', 'valueor_restaurant_driver_delivery_completed', 'UTILITY',
     'Die Lieferung für Bestellung {{1}} ist abgeschlossen. Vielen Dank.',
     'Die Lieferung für Bestellung {{1}} ist abgeschlossen. Vielen Dank.',
     array['orderNumber'], 1, 'active', 'restaurant_driver', 'Delivery completed', 'restaurants'),
    ('customer_order_status_confirmed', 'en_US', 'valueor_order_confirmed', 'UTILITY',
     'Hi {{1}}, order {{2}} is confirmed. We are preparing it for delivery.',
     'Hi {{1}}, order {{2}} is confirmed. We are preparing it for delivery.',
     array['customerName','orderNumber'], 1, 'active', 'sales_journey', 'Sales order confirmed', 'sales'),
    ('customer_order_status_confirmed', 'ar', 'valueor_order_confirmed', 'UTILITY',
     'مرحباً {{1}}، تم تأكيد طلبك رقم {{2}}. بدأنا تجهيزه للتوصيل وسنرسل لك التحديثات التالية.',
     'مرحباً {{1}}، تم تأكيد طلبك رقم {{2}}. بدأنا تجهيزه للتوصيل وسنرسل لك التحديثات التالية.',
     array['customerName','orderNumber'], 1, 'active', 'sales_journey', 'Sales order confirmed', 'sales'),
    ('customer_order_status_confirmed', 'de', 'valueor_order_confirmed', 'UTILITY',
     'Hallo {{1}}, Bestellung {{2}} ist bestätigt. Wir bereiten die Lieferung vor und senden weitere Updates.',
     'Hallo {{1}}, Bestellung {{2}} ist bestätigt. Wir bereiten die Lieferung vor und senden weitere Updates.',
     array['customerName','orderNumber'], 1, 'active', 'sales_journey', 'Sales order confirmed', 'sales')
) as seed(
  purpose_key, language_code, meta_template_name, category, meta_body, local_body, variable_keys,
  version, status, library_category, display_name, module_key
)
where not exists (
  select 1
  from public.whatsapp_master_templates existing
  where existing.purpose_key = seed.purpose_key
    and existing.language_code = seed.language_code
    and existing.status = 'active'
);

update public.whatsapp_master_templates
set library_category = coalesce(library_category, case
      when purpose_key like 'restaurant_driver_%' then 'restaurant_driver'
      when purpose_key like 'restaurant_%' then 'restaurant_customer'
      when purpose_key like 'customer_order_status_%' or purpose_key like 'delivery_worker_%' then 'sales_journey'
      when purpose_key like 'appointment_%' or purpose_key like 'booking_%' then 'general_system'
      else library_category
    end),
    module_key = coalesce(module_key, case
      when purpose_key like 'restaurant_%' then 'restaurants'
      when purpose_key like 'customer_order_status_%' or purpose_key like 'delivery_worker_%' then 'sales'
      else module_key
    end)
where library_category is null or module_key is null;

create or replace function public.restaurant_order_customer_notification_resolve(p_notification_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_note public.restaurant_order_customer_notifications;
  v_order public.restaurant_orders;
  v_conversation uuid;
  v_cart uuid;
  v_context public.restaurant_social_order_contexts;
  v_session record;
  v_match text[];
  v_default_language text := 'en';
  v_purpose text;
  v_event text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'restaurant_notifications_forbidden';
  end if;

  select * into v_note
  from public.restaurant_order_customer_notifications
  where id = p_notification_id;
  if v_note.id is null then
    return jsonb_build_object('ok', false, 'reason', 'notification_not_found');
  end if;

  select * into v_order
  from public.restaurant_orders
  where id = v_note.order_id
    and company_id = v_note.company_id;
  if v_order.id is null then
    return jsonb_build_object('ok', false, 'reason', 'order_not_found');
  end if;

  if v_order.source_channel not in ('whatsapp', 'messenger', 'instagram')
     or v_note.channel is distinct from v_order.source_channel then
    return jsonb_build_object('ok', false, 'reason', 'unverified_identity');
  end if;

  v_match := regexp_match(
    coalesce(v_order.idempotency_key, ''),
    '^social:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$',
    'i'
  );
  if v_match is null then
    return jsonb_build_object('ok', false, 'reason', 'conversation_unknown');
  end if;
  v_conversation := v_match[1]::uuid;
  v_cart := v_match[2]::uuid;
  if v_order.cart_id is null or v_cart <> v_order.cart_id then
    return jsonb_build_object('ok', false, 'reason', 'conversation_unknown');
  end if;

  if not exists (
    select 1
    from public.conversations c
    where c.id = v_conversation
      and c.company_id = v_order.company_id
      and c.deleted_at is null
  ) then
    return jsonb_build_object('ok', false, 'reason', 'conversation_unknown');
  end if;

  select * into v_context
  from public.restaurant_social_order_contexts
  where conversation_id = v_conversation
    and company_id = v_order.company_id;
  if v_context.conversation_id is null or v_context.source_channel is distinct from v_order.source_channel then
    return jsonb_build_object('ok', false, 'reason', 'conversation_unknown');
  end if;

  if not exists (
    select 1 from public.restaurant_carts c
    where c.id = v_order.cart_id
      and c.company_id = v_order.company_id
      and c.session_key = v_context.session_key
  ) then
    return jsonb_build_object('ok', false, 'reason', 'cart_conversation_mismatch');
  end if;

  select s.company_channel_id, s.external_thread_id, s.sender_external_id, s.last_inbound_at
    into v_session
  from public.channel_sessions s
  where s.company_id = v_order.company_id
    and s.conversation_id = v_conversation
    and s.channel_key = v_order.source_channel
  order by s.updated_at desc
  limit 1;

  if v_session.company_channel_id is null
     or nullif(btrim(coalesce(v_session.external_thread_id, '')), '') is null
     or v_session.company_channel_id is distinct from v_context.company_channel_id then
    return jsonb_build_object('ok', false, 'reason', 'recipient_unknown');
  end if;

  select coalesce(s.default_content_language, 'en') into v_default_language
  from public.restaurant_settings s
  where s.company_id = v_note.company_id;

  v_event := split_part(v_note.event_key, ':', 1);
  select nullif(btrim(coalesce(s.customer_notification_config -> 'templates' ->> v_event, '')), '')
    into v_purpose
  from public.restaurant_settings s
  where s.company_id = v_note.company_id;

  return jsonb_build_object(
    'ok', true,
    'companyId', v_order.company_id,
    'conversationId', v_conversation,
    'companyChannelId', v_session.company_channel_id,
    'channel', v_order.source_channel,
    'externalThreadId', v_session.external_thread_id,
    'senderExternalId', v_session.sender_external_id,
    'lastInboundAt', v_session.last_inbound_at,
    'language', coalesce(nullif(v_context.content_language, ''), v_note.language, 'en'),
    'restaurantDefaultLanguage', coalesce(v_default_language, 'en'),
    'selectedPurpose', v_purpose
  );
end;
$$;
