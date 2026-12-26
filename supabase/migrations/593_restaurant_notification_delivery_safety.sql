-- Forward fix after 587-592.
-- Adds refund/return template purposes, keeps those events off until enabled,
-- and stops notification retries from resending after the provider accepted a message.
-- DO NOT apply to production without explicit approval.

create or replace function internal.restaurant_customer_notification_event_enabled(
  p_company_id uuid,
  p_event_key text
)
returns boolean
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_config jsonb;
  v_event text := split_part(coalesce(p_event_key, ''), ':', 1);
  v_value jsonb;
begin
  select s.customer_notification_config into v_config
  from public.restaurant_settings s
  where s.company_id = p_company_id;
  v_value := coalesce(v_config, '{}'::jsonb) -> 'events' -> v_event;
  if v_value is null then
    if v_event in ('payment_refunded', 'payment_partially_refunded', 'delivery_returned') then
      return false;
    end if;
    return true;
  end if;
  return v_value = 'true'::jsonb;
end;
$$;

revoke all on function internal.restaurant_customer_notification_event_enabled(uuid, text) from public, anon, authenticated;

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

insert into public.whatsapp_master_templates (
  purpose_key, language_code, meta_template_name, category, meta_body, local_body, variable_keys,
  version, status, library_category, display_name, module_key
)
select *
from (
  values
    ('restaurant_customer_payment_refunded', 'en_US', 'valueor_restaurant_customer_payment_refunded', 'UTILITY',
     'A refund was recorded for restaurant order {{1}}.',
     'A refund was recorded for restaurant order {{1}}.',
     array['orderNumber'], 1, 'active', 'payment', 'Restaurant payment refund', 'restaurants'),
    ('restaurant_customer_payment_refunded', 'ar', 'valueor_restaurant_customer_payment_refunded', 'UTILITY',
     'تم تسجيل استرداد لطلب المطعم {{1}}.',
     'تم تسجيل استرداد لطلب المطعم {{1}}.',
     array['orderNumber'], 1, 'active', 'payment', 'Restaurant payment refund', 'restaurants'),
    ('restaurant_customer_payment_refunded', 'de', 'valueor_restaurant_customer_payment_refunded', 'UTILITY',
     'Für Restaurantbestellung {{1}} wurde eine Erstattung erfasst.',
     'Für Restaurantbestellung {{1}} wurde eine Erstattung erfasst.',
     array['orderNumber'], 1, 'active', 'payment', 'Restaurant payment refund', 'restaurants'),
    ('restaurant_customer_payment_partially_refunded', 'en_US', 'valueor_restaurant_customer_payment_partially_refunded', 'UTILITY',
     'A partial refund was recorded for restaurant order {{1}}.',
     'A partial refund was recorded for restaurant order {{1}}.',
     array['orderNumber'], 1, 'active', 'payment', 'Restaurant partial payment refund', 'restaurants'),
    ('restaurant_customer_payment_partially_refunded', 'ar', 'valueor_restaurant_customer_payment_partially_refunded', 'UTILITY',
     'تم تسجيل استرداد جزئي لطلب المطعم {{1}}.',
     'تم تسجيل استرداد جزئي لطلب المطعم {{1}}.',
     array['orderNumber'], 1, 'active', 'payment', 'Restaurant partial payment refund', 'restaurants'),
    ('restaurant_customer_payment_partially_refunded', 'de', 'valueor_restaurant_customer_payment_partially_refunded', 'UTILITY',
     'Für Restaurantbestellung {{1}} wurde eine Teilerstattung erfasst.',
     'Für Restaurantbestellung {{1}} wurde eine Teilerstattung erfasst.',
     array['orderNumber'], 1, 'active', 'payment', 'Restaurant partial payment refund', 'restaurants'),
    ('restaurant_customer_delivery_returned', 'en_US', 'valueor_restaurant_customer_delivery_returned', 'UTILITY',
     'Restaurant order {{1}} was returned.',
     'Restaurant order {{1}} was returned.',
     array['orderNumber'], 1, 'active', 'restaurant_customer', 'Restaurant delivery returned', 'restaurants'),
    ('restaurant_customer_delivery_returned', 'ar', 'valueor_restaurant_customer_delivery_returned', 'UTILITY',
     'تم إرجاع طلب المطعم {{1}}.',
     'تم إرجاع طلب المطعم {{1}}.',
     array['orderNumber'], 1, 'active', 'restaurant_customer', 'Restaurant delivery returned', 'restaurants'),
    ('restaurant_customer_delivery_returned', 'de', 'valueor_restaurant_customer_delivery_returned', 'UTILITY',
     'Restaurantbestellung {{1}} wurde zurückgebracht.',
     'Restaurantbestellung {{1}} wurde zurückgebracht.',
     array['orderNumber'], 1, 'active', 'restaurant_customer', 'Restaurant delivery returned', 'restaurants')
) as seed(purpose_key, language_code, meta_template_name, category, meta_body, local_body, variable_keys, version, status, library_category, display_name, module_key)
on conflict (purpose_key, language_code, version) do nothing;

create or replace function public.restaurant_order_customer_notification_claim(p_limit integer default 25)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 25), 100));
  v_rows jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'restaurant_notifications_forbidden';
  end if;

  perform internal.restaurant_customer_notification_skip_disabled(null);
  perform internal.restaurant_customer_notification_exhaust_stale();

  update public.restaurant_order_customer_notifications
  set state = 'sent',
      updated_at = now()
  where state is distinct from 'sent'
    and (
      nullif(btrim(coalesce(provider_message_id, '')), '') is not null
      or last_error in ('provider_accepted_pending_ledger', 'provider_accepted_ledger_unconfirmed')
    );

  with picked as (
    select n.id
    from public.restaurant_order_customer_notifications n
    where n.channel in ('whatsapp', 'messenger', 'instagram')
      and n.event_key <> 'payment_confirmed'
      and internal.restaurant_customer_notifications_enabled(n.company_id)
      and nullif(btrim(coalesce(n.provider_message_id, '')), '') is null
      and coalesce(n.last_error, '') not in ('provider_accepted_pending_ledger', 'provider_accepted_ledger_unconfirmed')
      and (
        n.state = 'pending'
        or (
          n.state in ('failed', 'blocked')
          and n.updated_at <= now() - interval '30 seconds'
          and (
            n.attempt_count < 5
            or (n.last_error in ('template_pending', 'template_not_ready') and n.updated_at <= now() - interval '15 minutes')
          )
        )
        or (n.state = 'processing' and n.attempt_count < 5 and n.updated_at <= now() - interval '2 minutes')
      )
    order by n.created_at, n.id
    limit v_limit
    for update skip locked
  ),
  claimed as (
    update public.restaurant_order_customer_notifications n
    set state = 'processing',
        attempt_count = n.attempt_count + 1,
        updated_at = now()
    from picked
    where n.id = picked.id
    returning n.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id,
    'companyId', c.company_id,
    'orderId', c.order_id,
    'eventKey', c.event_key,
    'channel', c.channel,
    'language', c.language,
    'attemptCount', c.attempt_count,
    'providerMessageId', c.provider_message_id,
    'orderNumber', o.order_number,
    'displayNumber', o.display_number,
    'sourceChannel', o.source_channel,
    'cartId', o.cart_id,
    'idempotencyKey', o.idempotency_key,
    'status', o.status,
    'paymentStatus', o.payment_status,
    'kitchenStatus', o.kitchen_status,
    'deliveryStatus', o.delivery_status,
    'orderType', o.order_type,
    'fulfillmentMethod', o.fulfillment_method
  ) order by c.created_at, c.id), '[]'::jsonb)
    into v_rows
  from claimed c
  join public.restaurant_orders o on o.id = c.order_id and o.company_id = c.company_id;

  return v_rows;
end;
$$;

revoke all on function public.restaurant_order_customer_notification_claim(integer) from public, anon, authenticated;
grant execute on function public.restaurant_order_customer_notification_claim(integer) to service_role;

create or replace function public.restaurant_driver_notification_claim(p_limit integer default 25)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 25), 100));
  v_rows jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'restaurant_notifications_forbidden';
  end if;

  update public.restaurant_driver_notifications n
  set state = 'skipped',
      last_error = 'notifications_disabled',
      updated_at = now()
  where n.state in ('pending', 'failed', 'blocked')
    and not exists (
      select 1 from public.restaurant_settings s
      where s.company_id = n.company_id
        and s.driver_notifications_enabled = true
    );

  update public.restaurant_driver_notifications
  set state = 'failed',
      last_error = 'retry_exhausted',
      updated_at = now()
  where state = 'processing'
    and attempt_count >= 5
    and updated_at <= now() - interval '2 minutes'
    and nullif(btrim(coalesce(provider_message_id, '')), '') is null
    and coalesce(last_error, '') not in ('provider_accepted_pending_ledger', 'provider_accepted_ledger_unconfirmed');

  update public.restaurant_driver_notifications
  set state = 'sent',
      updated_at = now()
  where state is distinct from 'sent'
    and (
      nullif(btrim(coalesce(provider_message_id, '')), '') is not null
      or last_error in ('provider_accepted_pending_ledger', 'provider_accepted_ledger_unconfirmed')
    );

  with picked as (
    select n.id
    from public.restaurant_driver_notifications n
    join public.restaurant_settings s on s.company_id = n.company_id
    where s.driver_notifications_enabled = true
      and nullif(btrim(coalesce(n.provider_message_id, '')), '') is null
      and coalesce(n.last_error, '') not in ('provider_accepted_pending_ledger', 'provider_accepted_ledger_unconfirmed')
      and (
        n.state = 'pending'
        or (
          n.state in ('failed', 'blocked')
          and n.updated_at <= now() - interval '30 seconds'
          and (
            n.attempt_count < 5
            or (n.last_error in ('template_pending', 'template_not_ready') and n.updated_at <= now() - interval '15 minutes')
          )
        )
        or (n.state = 'processing' and n.attempt_count < 5 and n.updated_at <= now() - interval '2 minutes')
      )
    order by n.created_at, n.id
    limit v_limit
    for update skip locked
  ),
  claimed as (
    update public.restaurant_driver_notifications n
    set state = 'processing',
        attempt_count = n.attempt_count + 1,
        updated_at = now()
    from picked
    where n.id = picked.id
    returning n.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id,
    'companyId', c.company_id,
    'orderId', c.order_id,
    'assignmentId', c.assignment_id,
    'driverId', c.driver_id,
    'eventKey', c.event_key,
    'language', c.language,
    'attemptCount', c.attempt_count,
    'providerMessageId', c.provider_message_id
  ) order by c.created_at, c.id), '[]'::jsonb)
    into v_rows
  from claimed c;

  return v_rows;
end;
$$;

revoke all on function public.restaurant_driver_notification_claim(integer) from public, anon, authenticated;
grant execute on function public.restaurant_driver_notification_claim(integer) to service_role;
