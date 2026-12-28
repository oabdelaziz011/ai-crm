-- Professional restaurant WhatsApp notifications.
-- Reuses approved short templates until the new Meta templates are APPROVED.
-- POS, website, and internal orders keep company-scoped phone verification.
-- Driver phones are normalized before the E.164 send check.

alter table public.restaurant_order_customer_notifications
  add column if not exists template_name text,
  add column if not exists template_language text,
  add column if not exists recipient text,
  add column if not exists delivery_status text;

alter table public.restaurant_driver_notifications
  add column if not exists template_name text,
  add column if not exists template_language text,
  add column if not exists recipient text,
  add column if not exists delivery_status text;

alter table public.restaurant_driver_notifications
  drop constraint if exists restaurant_driver_notifications_event_key_check;

alter table public.restaurant_driver_notifications
  add constraint restaurant_driver_notifications_event_key_check
  check (event_key in (
    'driver_assigned',
    'order_ready_for_pickup',
    'delivery_trip_started',
    'delivery_completed',
    'assignment_cancelled'
  ));

create or replace function internal.restaurant_order_notification_language(
  p_order public.restaurant_orders,
  p_fallback text
)
returns text
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_lang text;
begin
  if p_order.customer_id is not null then
    select nullif(btrim(coalesce(p.language, '')), '')
      into v_lang
    from public.customer_communication_preferences p
    where p.company_id = p_order.company_id
      and p.customer_id = p_order.customer_id
    limit 1;
  end if;
  if v_lang is null and p_order.cart_id is not null then
    select nullif(btrim(coalesce(c.content_language, '')), '')
      into v_lang
    from public.restaurant_carts c
    where c.id = p_order.cart_id
      and c.company_id = p_order.company_id;
  end if;
  v_lang := lower(coalesce(v_lang, nullif(btrim(coalesce(p_fallback, '')), ''), 'en'));
  if v_lang like 'ar%' then
    return 'ar';
  end if;
  if v_lang like 'de%' then
    return 'de';
  end if;
  return 'en';
end;
$$;

revoke all on function internal.restaurant_order_notification_language(public.restaurant_orders, text)
  from public, anon, authenticated;

-- POS, website, and staff orders notify the customer WhatsApp number saved on the order.
-- Social orders keep the originating conversation checks.
-- Existing skipped rows are not resent.

create or replace function internal.restaurant_normalize_whatsapp_phone(p_raw text)
returns text
language plpgsql
immutable
as $$
declare
  v_raw text := btrim(coalesce(p_raw, ''));
  v_digits text;
begin
  if v_raw = '' then
    return null;
  end if;
  if v_raw ~ '^\+[1-9][0-9]{7,14}$' then
    return v_raw;
  end if;
  v_digits := regexp_replace(v_raw, '[^0-9]', '', 'g');
  if v_digits like '00%' then
    v_digits := substr(v_digits, 3);
  end if;
  if v_digits ~ '^01[0-9]{9}$' then
    return '+20' || substr(v_digits, 2);
  end if;
  if v_raw !~ '^0' and v_digits ~ '^[1-9][0-9]{7,14}$' then
    return '+' || v_digits;
  end if;
  return null;
end;
$$;

revoke all on function internal.restaurant_normalize_whatsapp_phone(text) from public, anon, authenticated;

create or replace function internal.restaurant_order_notification_phone(p_order public.restaurant_orders)
returns text
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_guest text;
  v_customer text;
begin
  v_guest := internal.restaurant_normalize_whatsapp_phone(p_order.guest_contact ->> 'phone');
  if p_order.customer_id is not null then
    select internal.restaurant_normalize_whatsapp_phone(c.phone)
      into v_customer
    from public.customers c
    where c.id = p_order.customer_id
      and c.company_id = p_order.company_id;
    if v_guest is not null and v_customer is not null
       and regexp_replace(v_guest, '[^0-9]', '', 'g') is distinct from regexp_replace(v_customer, '[^0-9]', '', 'g') then
      return null;
    end if;
    return coalesce(v_guest, v_customer);
  end if;
  return v_guest;
end;
$$;

revoke all on function internal.restaurant_order_notification_phone(public.restaurant_orders) from public, anon, authenticated;

create or replace function internal.restaurant_order_customer_notification_enqueue(
  p_order public.restaurant_orders,
  p_event_key text
)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_enabled boolean := false;
  v_channel text;
  v_language text := 'en';
  v_phone text;
  v_state text := 'pending';
  v_error text := null;
begin
  select coalesce(s.customer_order_notifications_enabled, false),
         coalesce(s.default_content_language, 'en')
    into v_enabled, v_language
  from public.restaurant_settings s
  where s.company_id = p_order.company_id;
  if not coalesce(v_enabled, false) then
    return;
  end if;
  if not internal.restaurant_customer_notification_event_enabled(p_order.company_id, p_event_key) then
    return;
  end if;
  v_language := internal.restaurant_order_notification_language(p_order, v_language);

  if p_order.source_channel in ('whatsapp', 'messenger', 'instagram') then
    v_channel := p_order.source_channel;
  elsif p_order.source_channel in ('pos', 'website', 'internal') then
    v_phone := internal.restaurant_order_notification_phone(p_order);
    if v_phone is null then
      v_channel := 'none';
      v_state := 'skipped';
      v_error := 'invalid_customer_phone';
    else
      v_channel := 'whatsapp';
    end if;
  else
    v_channel := 'none';
    v_state := 'skipped';
    v_error := 'unverified_identity';
  end if;

  insert into public.restaurant_order_customer_notifications (
    company_id, order_id, event_key, channel, language, state, last_error
  ) values (
    p_order.company_id,
    p_order.id,
    p_event_key,
    v_channel,
    v_language,
    v_state,
    v_error
  )
  on conflict (company_id, order_id, event_key, channel) do nothing;
end;
$$;

revoke all on function internal.restaurant_order_customer_notification_enqueue(public.restaurant_orders, text)
  from public, anon, authenticated;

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
  v_phone text;
  v_digits text;
  v_channel_id uuid;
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

  select coalesce(s.default_content_language, 'en') into v_default_language
  from public.restaurant_settings s
  where s.company_id = v_note.company_id;

  v_event := split_part(v_note.event_key, ':', 1);
  select nullif(btrim(coalesce(s.customer_notification_config -> 'templates' ->> v_event, '')), '')
    into v_purpose
  from public.restaurant_settings s
  where s.company_id = v_note.company_id;

  if v_order.source_channel in ('whatsapp', 'messenger', 'instagram') then
    if v_note.channel is distinct from v_order.source_channel then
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

    return jsonb_build_object(
      'ok', true,
      'companyId', v_order.company_id,
      'conversationId', v_conversation,
      'companyChannelId', v_session.company_channel_id,
      'channel', v_order.source_channel,
      'externalThreadId', v_session.external_thread_id,
      'senderExternalId', v_session.sender_external_id,
      'lastInboundAt', v_session.last_inbound_at,
      'language', internal.restaurant_order_notification_language(v_order, coalesce(nullif(v_context.content_language, ''), v_note.language, 'en')),
      'restaurantDefaultLanguage', coalesce(v_default_language, 'en'),
      'selectedPurpose', v_purpose
    );
  end if;

  if v_note.channel is distinct from 'whatsapp'
     or v_order.source_channel not in ('pos', 'website', 'internal') then
    return jsonb_build_object('ok', false, 'reason', 'unverified_identity');
  end if;

  v_phone := internal.restaurant_order_notification_phone(v_order);
  if v_phone is null then
    return jsonb_build_object('ok', false, 'reason', 'invalid_customer_phone');
  end if;
  v_digits := regexp_replace(v_phone, '[^0-9]', '', 'g');

  select s.conversation_id, s.company_channel_id, s.external_thread_id, s.sender_external_id, s.last_inbound_at
    into v_session
  from public.channel_sessions s
  join public.conversations c
    on c.id = s.conversation_id
   and c.company_id = v_order.company_id
   and c.deleted_at is null
  join public.company_channels cc
    on cc.id = s.company_channel_id
   and cc.company_id = v_order.company_id
   and cc.deleted_at is null
   and cc.is_enabled
   and cc.status = 'active'
  where s.company_id = v_order.company_id
    and s.channel_key = 'whatsapp'
    and regexp_replace(coalesce(nullif(btrim(s.sender_external_id), ''), s.external_thread_id, ''), '[^0-9]', '', 'g') = v_digits
  order by cc.is_default desc, s.last_inbound_at desc nulls last, s.updated_at desc
  limit 1;

  if v_session.conversation_id is not null
     and v_session.company_channel_id is not null
     and nullif(btrim(coalesce(v_session.external_thread_id, '')), '') is not null then
    return jsonb_build_object(
      'ok', true,
      'companyId', v_order.company_id,
      'conversationId', v_session.conversation_id,
      'companyChannelId', v_session.company_channel_id,
      'channel', 'whatsapp',
      'externalThreadId', v_session.external_thread_id,
      'senderExternalId', coalesce(v_session.sender_external_id, v_phone),
      'recipientPhone', v_phone,
      'lastInboundAt', v_session.last_inbound_at,
      'language', internal.restaurant_order_notification_language(v_order, v_note.language),
      'restaurantDefaultLanguage', coalesce(v_default_language, 'en'),
      'selectedPurpose', v_purpose
    );
  end if;

  select cc.id into v_channel_id
  from public.company_channels cc
  join public.communication_channels ch on ch.id = cc.channel_id
  where cc.company_id = v_order.company_id
    and ch.key = 'whatsapp'
    and cc.deleted_at is null
    and cc.is_enabled
    and cc.status = 'active'
  order by cc.is_default desc, cc.updated_at desc
  limit 1;

  if v_channel_id is null then
    return jsonb_build_object('ok', false, 'reason', 'whatsapp_channel_unavailable');
  end if;

  return jsonb_build_object(
    'ok', true,
    'companyId', v_order.company_id,
    'conversationId', null,
    'companyChannelId', v_channel_id,
    'channel', 'whatsapp',
    'externalThreadId', v_phone,
    'senderExternalId', v_phone,
    'recipientPhone', v_phone,
    'lastInboundAt', null,
    'language', internal.restaurant_order_notification_language(v_order, v_note.language),
    'restaurantDefaultLanguage', coalesce(v_default_language, 'en'),
    'selectedPurpose', v_purpose
  );
end;
$$;

revoke all on function public.restaurant_order_customer_notification_resolve(uuid) from public, anon, authenticated;
grant execute on function public.restaurant_order_customer_notification_resolve(uuid) to service_role;

comment on function public.restaurant_order_customer_notification_resolve(uuid) is
  'Resolves a restaurant customer notification recipient. Social orders stay on the originating conversation. POS, website, and internal orders use the order customer WhatsApp number inside the same company.';


insert into public.restaurant_order_customer_notifications (
  company_id, order_id, event_key, channel, language, state
)
select
  n.company_id,
  n.order_id,
  n.event_key,
  'whatsapp',
  internal.restaurant_order_notification_language(o, n.language),
  'pending'
from public.restaurant_order_customer_notifications n
join public.restaurant_orders o
  on o.id = n.order_id
 and o.company_id = n.company_id
where n.state = 'skipped'
  and n.last_error = 'unverified_identity'
  and o.source_channel in ('pos', 'website', 'internal')
  and internal.restaurant_order_notification_phone(o) is not null
  and not exists (
    select 1
    from public.restaurant_order_customer_notifications existing
    where existing.company_id = n.company_id
      and existing.order_id = n.order_id
      and existing.event_key = n.event_key
      and existing.channel = 'whatsapp'
  );

create or replace function internal.restaurant_driver_notification_event_config(
  p_company_id uuid,
  p_event_key text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_enabled boolean := false;
  v_config jsonb;
  v_event jsonb;
  v_assigned jsonb;
begin
  select coalesce(s.driver_notifications_enabled, false), coalesce(s.driver_notification_config, '{}'::jsonb)
    into v_enabled, v_config
  from public.restaurant_settings s
  where s.company_id = p_company_id;
  if not coalesce(v_enabled, false) then
    return jsonb_build_object('enabled', false, 'purpose', null);
  end if;
  v_event := coalesce(v_config, '{}'::jsonb) -> p_event_key;
  if p_event_key = 'assignment_cancelled' and v_event is null then
    v_assigned := coalesce(v_config, '{}'::jsonb) -> 'driver_assigned';
    return jsonb_build_object(
      'enabled', coalesce((v_assigned ->> 'enabled')::boolean, false),
      'purpose', 'restaurant_driver_assignment_cancelled'
    );
  end if;
  return jsonb_build_object(
    'enabled', coalesce((v_event ->> 'enabled')::boolean, false),
    'purpose', nullif(btrim(coalesce(v_event ->> 'purpose', '')), '')
  );
end;
$$;

revoke all on function internal.restaurant_driver_notification_event_config(uuid, text) from public, anon, authenticated;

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
  if p_event_key not in (
    'driver_assigned',
    'order_ready_for_pickup',
    'delivery_trip_started',
    'delivery_completed',
    'assignment_cancelled'
  ) then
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

revoke all on function internal.restaurant_driver_notification_enqueue(public.restaurant_delivery_assignments, text)
  from public, anon, authenticated;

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
  elsif tg_op = 'UPDATE'
     and new.status = 'cancelled'
     and old.status is distinct from 'cancelled' then
    perform internal.restaurant_driver_notification_enqueue(new, 'assignment_cancelled');
  end if;
  return new;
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
    'customerContact', coalesce(internal.restaurant_normalize_whatsapp_phone(v_order.guest_contact ->> 'phone'), ''),
    'orderSummary', coalesce(v_items, ''),
    'deliveryInstructions', coalesce(v_instructions, '')
  );
end;
$$;

revoke all on function public.restaurant_driver_notification_resolve(uuid) from public, anon, authenticated;
grant execute on function public.restaurant_driver_notification_resolve(uuid) to service_role;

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
    'driver_assigned', 'order_ready_for_pickup', 'delivery_trip_started', 'delivery_completed', 'assignment_cancelled'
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
    'restaurant_order_receipt',
    'restaurant_order_preparing',
    'restaurant_order_ready',
    'restaurant_order_driver_assigned',
    'restaurant_order_out_for_delivery',
    'restaurant_order_delivered',
    'restaurant_order_cancelled',
    'restaurant_driver_assigned',
    'restaurant_driver_ready_for_pickup',
    'restaurant_driver_trip_started',
    'restaurant_driver_delivery_completed',
    'restaurant_driver_assignment_cancelled'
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

revoke all on function public.restaurant_settings_save_notification_config(boolean, jsonb, boolean, jsonb)
  from public, anon;
grant execute on function public.restaurant_settings_save_notification_config(boolean, jsonb, boolean, jsonb)
  to authenticated, service_role;


insert into public.whatsapp_master_templates (
  purpose_key, language_code, meta_template_name, category, meta_body, local_body, variable_keys,
  version, status, library_category, display_name, module_key
)
select *
from (
  values
    ('restaurant_order_receipt', 'en_US', 'valueor_restaurant_order_receipt', 'UTILITY',
     'Hello {{1}}, we received your order from {{2}}, branch {{3}}. Order number {{4}}. Invoice {{5}}. Placed at {{6}}. Items: {{7}}. Subtotal {{8}}. Discount {{9}}. Tax {{10}}. Delivery fee {{11}}. Total {{12}}. Payment method {{13}}. Payment status {{14}}. Thank you for choosing {{15}}.',
     'Hello {{1}}, we received your order from {{2}}, branch {{3}}. Order number {{4}}. Invoice {{5}}. Placed at {{6}}. Items: {{7}}. Subtotal {{8}}. Discount {{9}}. Tax {{10}}. Delivery fee {{11}}. Total {{12}}. Payment method {{13}}. Payment status {{14}}. Thank you for choosing {{15}}.',
     array['customerName','restaurantName','branchName','orderNumber','invoiceNumber','orderedAt','orderItems','subtotal','discount','tax','deliveryFee','total','paymentMethod','paymentStatus','restaurantNameClose'],
     1, 'active', 'restaurant_customer', 'Restaurant order receipt', 'restaurants'),
    ('restaurant_order_receipt', 'ar', 'valueor_restaurant_order_receipt', 'UTILITY',
     'أهلًا {{1}}، تم استلام طلبك بنجاح من {{2}}، فرع {{3}}. رقم الطلب {{4}}. رقم الفاتورة {{5}}. وقت الطلب {{6}}. تفاصيل طلبك: {{7}}. قيمة المنتجات {{8}}. الخصم {{9}}. الضريبة {{10}}. رسوم التوصيل {{11}}. الإجمالي النهائي {{12}}. طريقة الدفع {{13}}. حالة الدفع {{14}}. شكرًا لاختيارك {{15}}.',
     'أهلًا {{1}}، تم استلام طلبك بنجاح من {{2}}، فرع {{3}}. رقم الطلب {{4}}. رقم الفاتورة {{5}}. وقت الطلب {{6}}. تفاصيل طلبك: {{7}}. قيمة المنتجات {{8}}. الخصم {{9}}. الضريبة {{10}}. رسوم التوصيل {{11}}. الإجمالي النهائي {{12}}. طريقة الدفع {{13}}. حالة الدفع {{14}}. شكرًا لاختيارك {{15}}.',
     array['customerName','restaurantName','branchName','orderNumber','invoiceNumber','orderedAt','orderItems','subtotal','discount','tax','deliveryFee','total','paymentMethod','paymentStatus','restaurantNameClose'],
     1, 'active', 'restaurant_customer', 'Restaurant order receipt', 'restaurants'),
    ('restaurant_order_receipt', 'de', 'valueor_restaurant_order_receipt', 'UTILITY',
     'Hallo {{1}}, wir haben Ihre Bestellung von {{2}}, Filiale {{3}}, erhalten. Bestellnummer {{4}}. Rechnung {{5}}. Bestellzeit {{6}}. Artikel: {{7}}. Zwischensumme {{8}}. Rabatt {{9}}. Steuer {{10}}. Liefergebühr {{11}}. Gesamt {{12}}. Zahlungsart {{13}}. Zahlungsstatus {{14}}. Vielen Dank, dass Sie {{15}} gewählt haben.',
     'Hallo {{1}}, wir haben Ihre Bestellung von {{2}}, Filiale {{3}}, erhalten. Bestellnummer {{4}}. Rechnung {{5}}. Bestellzeit {{6}}. Artikel: {{7}}. Zwischensumme {{8}}. Rabatt {{9}}. Steuer {{10}}. Liefergebühr {{11}}. Gesamt {{12}}. Zahlungsart {{13}}. Zahlungsstatus {{14}}. Vielen Dank, dass Sie {{15}} gewählt haben.',
     array['customerName','restaurantName','branchName','orderNumber','invoiceNumber','orderedAt','orderItems','subtotal','discount','tax','deliveryFee','total','paymentMethod','paymentStatus','restaurantNameClose'],
     1, 'active', 'restaurant_customer', 'Restaurant order receipt', 'restaurants'),
    ('restaurant_order_preparing', 'en_US', 'valueor_restaurant_order_preparing', 'UTILITY',
     'The kitchen at {{1}} started preparing order {{2}}. We will message you when it is ready.',
     'The kitchen at {{1}} started preparing order {{2}}. We will message you when it is ready.',
     array['restaurantName','orderNumber'], 1, 'active', 'restaurant_customer', 'Restaurant order preparing', 'restaurants'),
    ('restaurant_order_preparing', 'ar', 'valueor_restaurant_order_preparing', 'UTILITY',
     'بدأ مطبخ {{1}} تجهيز الطلب {{2}}. سنبلغك عندما يصبح الطلب جاهزًا.',
     'بدأ مطبخ {{1}} تجهيز الطلب {{2}}. سنبلغك عندما يصبح الطلب جاهزًا.',
     array['restaurantName','orderNumber'], 1, 'active', 'restaurant_customer', 'Restaurant order preparing', 'restaurants'),
    ('restaurant_order_preparing', 'de', 'valueor_restaurant_order_preparing', 'UTILITY',
     'Die Küche von {{1}} bereitet Bestellung {{2}} jetzt zu. Wir melden uns, sobald sie bereit ist.',
     'Die Küche von {{1}} bereitet Bestellung {{2}} jetzt zu. Wir melden uns, sobald sie bereit ist.',
     array['restaurantName','orderNumber'], 1, 'active', 'restaurant_customer', 'Restaurant order preparing', 'restaurants'),
    ('restaurant_order_ready', 'en_US', 'valueor_restaurant_order_ready', 'UTILITY',
     'Order {{1}} is ready at {{2}}, {{3}}. This order is for {{4}}. Please follow the branch instructions.',
     'Order {{1}} is ready at {{2}}, {{3}}. This order is for {{4}}. Please follow the branch instructions.',
     array['orderNumber','branchName','branchAddress','fulfillment'], 1, 'active', 'restaurant_customer', 'Restaurant order ready', 'restaurants'),
    ('restaurant_order_ready', 'ar', 'valueor_restaurant_order_ready', 'UTILITY',
     'الطلب {{1}} جاهز في فرع {{2}}، {{3}}. نوع الطلب: {{4}}. يرجى اتباع تعليمات الفرع.',
     'الطلب {{1}} جاهز في فرع {{2}}، {{3}}. نوع الطلب: {{4}}. يرجى اتباع تعليمات الفرع.',
     array['orderNumber','branchName','branchAddress','fulfillment'], 1, 'active', 'restaurant_customer', 'Restaurant order ready', 'restaurants'),
    ('restaurant_order_ready', 'de', 'valueor_restaurant_order_ready', 'UTILITY',
     'Bestellung {{1}} ist bereit in Filiale {{2}}, {{3}}. Art der Bestellung: {{4}}. Bitte folgen Sie den Hinweisen der Filiale.',
     'Bestellung {{1}} ist bereit in Filiale {{2}}, {{3}}. Art der Bestellung: {{4}}. Bitte folgen Sie den Hinweisen der Filiale.',
     array['orderNumber','branchName','branchAddress','fulfillment'], 1, 'active', 'restaurant_customer', 'Restaurant order ready', 'restaurants'),
    ('restaurant_order_driver_assigned', 'en_US', 'valueor_restaurant_order_driver_assigned', 'UTILITY',
     'Order {{1}} is assigned to driver {{2}}. Driver contact: {{3}}. We will notify you when delivery starts.',
     'Order {{1}} is assigned to driver {{2}}. Driver contact: {{3}}. We will notify you when delivery starts.',
     array['orderNumber','driverName','driverContact'], 1, 'active', 'restaurant_customer', 'Restaurant driver assigned', 'restaurants'),
    ('restaurant_order_driver_assigned', 'ar', 'valueor_restaurant_order_driver_assigned', 'UTILITY',
     'تم إسناد الطلب {{1}} إلى المندوب {{2}}. رقم التواصل: {{3}}. سنبلغك عند بدء التوصيل.',
     'تم إسناد الطلب {{1}} إلى المندوب {{2}}. رقم التواصل: {{3}}. سنبلغك عند بدء التوصيل.',
     array['orderNumber','driverName','driverContact'], 1, 'active', 'restaurant_customer', 'Restaurant driver assigned', 'restaurants'),
    ('restaurant_order_driver_assigned', 'de', 'valueor_restaurant_order_driver_assigned', 'UTILITY',
     'Bestellung {{1}} wurde Fahrer {{2}} zugewiesen. Kontakt: {{3}}. Wir melden uns, wenn die Lieferung startet.',
     'Bestellung {{1}} wurde Fahrer {{2}} zugewiesen. Kontakt: {{3}}. Wir melden uns, wenn die Lieferung startet.',
     array['orderNumber','driverName','driverContact'], 1, 'active', 'restaurant_customer', 'Restaurant driver assigned', 'restaurants'),
    ('restaurant_order_out_for_delivery', 'en_US', 'valueor_restaurant_order_out_for_delivery', 'UTILITY',
     'Order {{1}} is out for delivery with {{2}} to {{3}}. Estimated arrival: {{4}}. We will confirm when it is delivered.',
     'Order {{1}} is out for delivery with {{2}} to {{3}}. Estimated arrival: {{4}}. We will confirm when it is delivered.',
     array['orderNumber','driverName','deliveryAddress','eta'], 1, 'active', 'restaurant_customer', 'Restaurant order out for delivery', 'restaurants'),
    ('restaurant_order_out_for_delivery', 'ar', 'valueor_restaurant_order_out_for_delivery', 'UTILITY',
     'الطلب {{1}} خرج للتوصيل مع المندوب {{2}} إلى {{3}}. وقت الوصول المتوقع: {{4}}. سنؤكد لك عند التسليم.',
     'الطلب {{1}} خرج للتوصيل مع المندوب {{2}} إلى {{3}}. وقت الوصول المتوقع: {{4}}. سنؤكد لك عند التسليم.',
     array['orderNumber','driverName','deliveryAddress','eta'], 1, 'active', 'restaurant_customer', 'Restaurant order out for delivery', 'restaurants'),
    ('restaurant_order_out_for_delivery', 'de', 'valueor_restaurant_order_out_for_delivery', 'UTILITY',
     'Bestellung {{1}} ist mit {{2}} unterwegs nach {{3}}. Voraussichtliche Ankunft: {{4}}. Wir bestätigen die Zustellung.',
     'Bestellung {{1}} ist mit {{2}} unterwegs nach {{3}}. Voraussichtliche Ankunft: {{4}}. Wir bestätigen die Zustellung.',
     array['orderNumber','driverName','deliveryAddress','eta'], 1, 'active', 'restaurant_customer', 'Restaurant order out for delivery', 'restaurants'),
    ('restaurant_order_delivered', 'en_US', 'valueor_restaurant_order_delivered', 'UTILITY',
     'Order {{1}}, invoice {{2}}, was delivered. Order total {{3}}. Amount collected {{4}}. Payment status {{5}}. Thank you for ordering from {{6}}.',
     'Order {{1}}, invoice {{2}}, was delivered. Order total {{3}}. Amount collected {{4}}. Payment status {{5}}. Thank you for ordering from {{6}}.',
     array['orderNumber','invoiceNumber','total','collectedAmount','paymentStatus','restaurantName'], 1, 'active', 'restaurant_customer', 'Restaurant order delivered', 'restaurants'),
    ('restaurant_order_delivered', 'ar', 'valueor_restaurant_order_delivered', 'UTILITY',
     'تم تسليم الطلب {{1}}، الفاتورة {{2}}. إجمالي الطلب {{3}}. المبلغ المحصل {{4}}. حالة الدفع {{5}}. شكرًا لطلبك من {{6}}.',
     'تم تسليم الطلب {{1}}، الفاتورة {{2}}. إجمالي الطلب {{3}}. المبلغ المحصل {{4}}. حالة الدفع {{5}}. شكرًا لطلبك من {{6}}.',
     array['orderNumber','invoiceNumber','total','collectedAmount','paymentStatus','restaurantName'], 1, 'active', 'restaurant_customer', 'Restaurant order delivered', 'restaurants'),
    ('restaurant_order_delivered', 'de', 'valueor_restaurant_order_delivered', 'UTILITY',
     'Bestellung {{1}}, Rechnung {{2}}, wurde zugestellt. Gesamt {{3}}. Eingezogener Betrag {{4}}. Zahlungsstatus {{5}}. Vielen Dank für Ihre Bestellung bei {{6}}.',
     'Bestellung {{1}}, Rechnung {{2}}, wurde zugestellt. Gesamt {{3}}. Eingezogener Betrag {{4}}. Zahlungsstatus {{5}}. Vielen Dank für Ihre Bestellung bei {{6}}.',
     array['orderNumber','invoiceNumber','total','collectedAmount','paymentStatus','restaurantName'], 1, 'active', 'restaurant_customer', 'Restaurant order delivered', 'restaurants'),
    ('restaurant_order_cancelled', 'en_US', 'valueor_restaurant_order_cancelled', 'UTILITY',
     'Order {{1}} was cancelled. Reason: {{2}}. Refund amount {{3}}. Refund status {{4}}. Contact the restaurant if you need help.',
     'Order {{1}} was cancelled. Reason: {{2}}. Refund amount {{3}}. Refund status {{4}}. Contact the restaurant if you need help.',
     array['orderNumber','cancelReason','refundAmount','refundStatus'], 1, 'active', 'restaurant_customer', 'Restaurant order cancelled', 'restaurants'),
    ('restaurant_order_cancelled', 'ar', 'valueor_restaurant_order_cancelled', 'UTILITY',
     'تم إلغاء الطلب {{1}}. السبب: {{2}}. مبلغ الاسترداد {{3}}. حالة الاسترداد {{4}}. تواصل مع المطعم إذا احتجت مساعدة.',
     'تم إلغاء الطلب {{1}}. السبب: {{2}}. مبلغ الاسترداد {{3}}. حالة الاسترداد {{4}}. تواصل مع المطعم إذا احتجت مساعدة.',
     array['orderNumber','cancelReason','refundAmount','refundStatus'], 1, 'active', 'restaurant_customer', 'Restaurant order cancelled', 'restaurants'),
    ('restaurant_order_cancelled', 'de', 'valueor_restaurant_order_cancelled', 'UTILITY',
     'Bestellung {{1}} wurde storniert. Grund: {{2}}. Erstattungsbetrag {{3}}. Erstattungsstatus {{4}}. Kontaktieren Sie das Restaurant, wenn Sie Hilfe brauchen.',
     'Bestellung {{1}} wurde storniert. Grund: {{2}}. Erstattungsbetrag {{3}}. Erstattungsstatus {{4}}. Kontaktieren Sie das Restaurant, wenn Sie Hilfe brauchen.',
     array['orderNumber','cancelReason','refundAmount','refundStatus'], 1, 'active', 'restaurant_customer', 'Restaurant order cancelled', 'restaurants'),
    ('restaurant_driver_assignment_cancelled', 'en_US', 'valueor_restaurant_driver_assignment_cancelled', 'UTILITY',
     'Delivery for order {{1}} was cancelled or reassigned. Do not collect or deliver this order.',
     'Delivery for order {{1}} was cancelled or reassigned. Do not collect or deliver this order.',
     array['orderNumber'], 1, 'active', 'restaurant_driver', 'Driver assignment cancelled', 'restaurants'),
    ('restaurant_driver_assignment_cancelled', 'ar', 'valueor_restaurant_driver_assignment_cancelled', 'UTILITY',
     'تم إلغاء توصيل الطلب {{1}} أو إعادة إسناده. لا تستلم هذا الطلب ولا تقم بتوصيله.',
     'تم إلغاء توصيل الطلب {{1}} أو إعادة إسناده. لا تستلم هذا الطلب ولا تقم بتوصيله.',
     array['orderNumber'], 1, 'active', 'restaurant_driver', 'Driver assignment cancelled', 'restaurants'),
    ('restaurant_driver_assignment_cancelled', 'de', 'valueor_restaurant_driver_assignment_cancelled', 'UTILITY',
     'Die Lieferung für Bestellung {{1}} wurde storniert oder neu zugewiesen. Bitte diese Bestellung nicht abholen oder zustellen.',
     'Die Lieferung für Bestellung {{1}} wurde storniert oder neu zugewiesen. Bitte diese Bestellung nicht abholen oder zustellen.',
     array['orderNumber'], 1, 'active', 'restaurant_driver', 'Driver assignment cancelled', 'restaurants')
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
