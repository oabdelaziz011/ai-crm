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
  if v_language not in ('ar', 'en', 'de') then
    v_language := 'en';
  end if;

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
      'language', coalesce(nullif(v_context.content_language, ''), v_note.language, 'en'),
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
      'language', coalesce(v_note.language, 'en'),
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
    'language', coalesce(v_note.language, 'en'),
    'restaurantDefaultLanguage', coalesce(v_default_language, 'en'),
    'selectedPurpose', v_purpose
  );
end;
$$;

revoke all on function public.restaurant_order_customer_notification_resolve(uuid) from public, anon, authenticated;
grant execute on function public.restaurant_order_customer_notification_resolve(uuid) to service_role;

comment on function public.restaurant_order_customer_notification_resolve(uuid) is
  'Resolves a restaurant customer notification recipient. Social orders stay on the originating conversation. POS, website, and internal orders use the order customer WhatsApp number inside the same company.';
