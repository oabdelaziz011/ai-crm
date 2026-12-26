-- =============================================================================
-- 585 — Restaurant notification opt-out and bounded receipt recovery
-- =============================================================================
-- Payment confirmation stays independent of delivery. Receipts and lifecycle
-- notifications obey the company flag at enqueue, claim, and disable. Stale
-- processing recovery is capped. Sent rows stay immutable. Skipped opt-out rows
-- are not resent when notifications are turned back on.
-- DO NOT apply to production without explicit approval.
-- =============================================================================

create or replace function internal.restaurant_customer_notifications_enabled(p_company_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, internal
as $$
  select coalesce((
    select s.customer_order_notifications_enabled
    from public.restaurant_settings s
    where s.company_id = p_company_id
  ), false);
$$;

revoke all on function internal.restaurant_customer_notifications_enabled(uuid) from public, anon, authenticated;

create or replace function internal.restaurant_customer_notification_skip_disabled(p_company_id uuid default null)
returns integer
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_updated integer;
begin
  update public.restaurant_order_customer_notifications n
  set state = 'skipped',
      last_error = 'notifications_disabled',
      updated_at = now()
  where (p_company_id is null or n.company_id = p_company_id)
    and n.state in ('pending', 'failed', 'blocked')
    and not internal.restaurant_customer_notifications_enabled(n.company_id);

  get diagnostics v_updated = row_count;

  update public.restaurant_order_customer_notifications n
  set state = 'skipped',
      last_error = 'notifications_disabled',
      updated_at = now()
  where (p_company_id is null or n.company_id = p_company_id)
    and n.state = 'processing'
    and n.updated_at <= now() - interval '2 minutes'
    and not internal.restaurant_customer_notifications_enabled(n.company_id);

  return v_updated;
end;
$$;

revoke all on function internal.restaurant_customer_notification_skip_disabled(uuid) from public, anon, authenticated;

create or replace function internal.restaurant_customer_notification_exhaust_stale()
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  update public.restaurant_order_customer_notifications
  set state = 'failed',
      last_error = 'retry_exhausted',
      updated_at = now()
  where state = 'processing'
    and attempt_count >= 5
    and updated_at <= now() - interval '2 minutes';
end;
$$;

revoke all on function internal.restaurant_customer_notification_exhaust_stale() from public, anon, authenticated;

create or replace function public.restaurant_settings_set_customer_notifications(p_enabled boolean)
returns public.restaurant_settings
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.restaurant_settings;
  v_enabled boolean := coalesce(p_enabled, false);
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.settings.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_settings_forbidden';
  end if;
  update public.restaurant_settings
  set customer_order_notifications_enabled = v_enabled,
      updated_at = now()
  where company_id = v_company_id
  returning * into v_row;
  if v_row.company_id is null then
    raise exception 'restaurant_settings_missing';
  end if;
  if not v_enabled then
    perform internal.restaurant_customer_notification_skip_disabled(v_company_id);
  end if;
  return v_row;
end;
$$;

revoke all on function public.restaurant_settings_set_customer_notifications(boolean) from public, anon;
grant execute on function public.restaurant_settings_set_customer_notifications(boolean) to authenticated, service_role;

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

  with picked as (
    select n.id
    from public.restaurant_order_customer_notifications n
    where n.channel in ('whatsapp', 'messenger', 'instagram')
      and n.event_key <> 'payment_confirmed'
      and internal.restaurant_customer_notifications_enabled(n.company_id)
      and (
        n.state = 'pending'
        or (n.state in ('failed', 'blocked') and n.attempt_count < 5 and n.updated_at <= now() - interval '30 seconds')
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

  return jsonb_build_object(
    'ok', true,
    'companyId', v_order.company_id,
    'conversationId', v_conversation,
    'companyChannelId', v_session.company_channel_id,
    'channel', v_order.source_channel,
    'externalThreadId', v_session.external_thread_id,
    'senderExternalId', v_session.sender_external_id,
    'lastInboundAt', v_session.last_inbound_at,
    'language', coalesce(nullif(v_context.content_language, ''), v_note.language, 'en')
  );
end;
$$;

revoke all on function public.restaurant_order_customer_notification_resolve(uuid) from public, anon, authenticated;
grant execute on function public.restaurant_order_customer_notification_resolve(uuid) to service_role;

create or replace function public.restaurant_order_customer_notification_mark(
  p_notification_id uuid,
  p_state text,
  p_error text default null,
  p_provider_message_id text default null,
  p_proof text default null
)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'restaurant_notifications_forbidden';
  end if;
  if p_state not in ('pending', 'processing', 'sent', 'skipped', 'failed', 'blocked') then
    raise exception 'invalid_status';
  end if;
  update public.restaurant_order_customer_notifications
  set state = p_state,
      last_error = nullif(btrim(coalesce(p_error, '')), ''),
      provider_message_id = coalesce(nullif(btrim(coalesce(p_provider_message_id, '')), ''), provider_message_id),
      recipient_proof = coalesce(nullif(btrim(coalesce(p_proof, '')), ''), recipient_proof),
      updated_at = now()
  where id = p_notification_id
    and state is distinct from 'sent';
end;
$$;

revoke all on function public.restaurant_order_customer_notification_mark(uuid, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.restaurant_order_customer_notification_mark(uuid, text, text, text, text) to service_role;

create or replace function public.restaurant_payment_receipt_claim(p_company_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_row public.restaurant_order_customer_notifications;
  v_channel text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'restaurant_notifications_forbidden';
  end if;
  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and company_id = p_company_id;
  if v_order.id is null then
    return jsonb_build_object('claimed', false, 'reason', 'order_not_found');
  end if;
  if v_order.source_channel not in ('whatsapp', 'messenger', 'instagram') then
    return jsonb_build_object('claimed', false, 'reason', 'not_a_social_order');
  end if;
  v_channel := v_order.source_channel;

  perform internal.restaurant_customer_notification_exhaust_stale();

  insert into public.restaurant_order_customer_notifications (
    company_id, order_id, event_key, channel, language, state
  ) values (
    v_order.company_id, v_order.id, 'payment_confirmed', v_channel, 'en', 'pending'
  )
  on conflict (company_id, order_id, event_key, channel) do nothing;

  select * into v_row
  from public.restaurant_order_customer_notifications
  where company_id = v_order.company_id
    and order_id = v_order.id
    and event_key = 'payment_confirmed'
    and channel = v_channel
  for update;

  if v_row.state = 'sent' then
    return jsonb_build_object('claimed', false, 'reason', 'already_sent', 'id', v_row.id);
  end if;
  if v_row.state = 'skipped' and v_row.last_error = 'notifications_disabled' then
    return jsonb_build_object('claimed', false, 'reason', 'notifications_disabled', 'id', v_row.id);
  end if;
  if not internal.restaurant_customer_notifications_enabled(v_order.company_id) then
    update public.restaurant_order_customer_notifications
    set state = 'skipped',
        last_error = 'notifications_disabled',
        updated_at = now()
    where id = v_row.id
      and state is distinct from 'sent';
    return jsonb_build_object('claimed', false, 'reason', 'notifications_disabled', 'id', v_row.id);
  end if;
  if v_row.state = 'processing' and v_row.updated_at > now() - interval '2 minutes' then
    return jsonb_build_object('claimed', false, 'reason', 'already_processing', 'id', v_row.id);
  end if;
  if v_row.attempt_count >= 5 then
    update public.restaurant_order_customer_notifications
    set state = 'failed',
        last_error = 'retry_exhausted',
        updated_at = now()
    where id = v_row.id
      and state is distinct from 'sent';
    return jsonb_build_object('claimed', false, 'reason', 'retry_exhausted', 'id', v_row.id);
  end if;

  update public.restaurant_order_customer_notifications
  set state = 'processing',
      attempt_count = attempt_count + 1,
      last_error = null,
      updated_at = now()
  where id = v_row.id
    and state is distinct from 'sent';

  return jsonb_build_object('claimed', true, 'id', v_row.id);
end;
$$;

revoke all on function public.restaurant_payment_receipt_claim(uuid, uuid) from public, anon, authenticated;
grant execute on function public.restaurant_payment_receipt_claim(uuid, uuid) to service_role;

create or replace function public.restaurant_payment_receipt_retry_list(p_limit integer default 25)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 25), 100));
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'restaurant_notifications_forbidden';
  end if;

  perform internal.restaurant_customer_notification_skip_disabled(null);
  perform internal.restaurant_customer_notification_exhaust_stale();

  return coalesce((
    select jsonb_agg(jsonb_build_object('companyId', n.company_id, 'orderId', n.order_id, 'id', n.id))
    from (
      select n.company_id, n.order_id, n.id
      from public.restaurant_order_customer_notifications n
      join public.restaurant_orders o
        on o.id = n.order_id
       and o.company_id = n.company_id
      where n.event_key = 'payment_confirmed'
        and n.channel in ('whatsapp', 'messenger', 'instagram')
        and o.payment_status = 'paid'
        and internal.restaurant_customer_notifications_enabled(n.company_id)
        and n.state is distinct from 'skipped'
        and n.state is distinct from 'sent'
        and (
          n.state in ('pending', 'failed', 'blocked')
          or (n.state = 'processing' and n.updated_at <= now() - interval '2 minutes')
        )
        and n.attempt_count < 5
      order by n.updated_at, n.id
      limit v_limit
    ) n
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.restaurant_payment_receipt_retry_list(integer) from public, anon, authenticated;
grant execute on function public.restaurant_payment_receipt_retry_list(integer) to service_role;

create or replace function public.restaurant_order_customer_notifications_enabled(p_company_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public, internal
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'restaurant_notifications_forbidden';
  end if;
  if p_company_id is null then
    return false;
  end if;
  return internal.restaurant_customer_notifications_enabled(p_company_id);
end;
$$;

revoke all on function public.restaurant_order_customer_notifications_enabled(uuid) from public, anon, authenticated;
grant execute on function public.restaurant_order_customer_notifications_enabled(uuid) to service_role;
