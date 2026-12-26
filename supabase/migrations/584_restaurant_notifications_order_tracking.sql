-- =============================================================================
-- 584 — Phase 6 customer tracking and order notifications
-- =============================================================================
-- Tracking stays available when notifications are off. Guest website phones are
-- never a send identity. Existing restaurant_order_status_messages rows are not
-- sent and are not backfilled into the new ledger.
-- DO NOT apply to production without explicit approval.
-- =============================================================================

alter table public.restaurant_order_tracking_tokens
  add column if not exists revoked_at timestamptz;

comment on column public.restaurant_order_tracking_tokens.revoked_at is
  'When set, the tracking token no longer unlocks the public order receipt.';

alter table public.restaurant_settings
  add column if not exists customer_order_notifications_enabled boolean not null default false;

comment on column public.restaurant_settings.customer_order_notifications_enabled is
  'Company opt-in for restaurant customer order notifications. Default off. Tracking does not depend on this flag.';

create table if not exists public.restaurant_order_customer_notifications (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  order_id uuid not null references public.restaurant_orders(id) on delete cascade,
  event_key text not null,
  channel text not null,
  recipient_proof text,
  language text not null default 'en'
    check (language in ('ar', 'en', 'de')),
  state text not null default 'pending'
    check (state in ('pending', 'processing', 'sent', 'skipped', 'failed', 'blocked')),
  attempt_count integer not null default 0,
  last_error text,
  provider_message_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint restaurant_order_customer_notifications_event_key
    check (char_length(event_key) between 1 and 120),
  constraint restaurant_order_customer_notifications_channel
    check (channel in ('whatsapp', 'messenger', 'instagram', 'none')),
  constraint restaurant_order_customer_notifications_unique
    unique (company_id, order_id, event_key, channel)
);

comment on table public.restaurant_order_customer_notifications is
  'Idempotent restaurant customer notification ledger. One row per company, order, event, and channel. Not a second notification_queue.';

create index if not exists idx_restaurant_order_customer_notifications_claim
  on public.restaurant_order_customer_notifications (state, updated_at)
  where state in ('pending', 'failed', 'blocked');

create index if not exists idx_restaurant_order_customer_notifications_order
  on public.restaurant_order_customer_notifications (company_id, order_id, created_at desc);

alter table public.restaurant_order_customer_notifications enable row level security;
revoke all on table public.restaurant_order_customer_notifications from public, anon, authenticated;
grant select, insert, update, delete on table public.restaurant_order_customer_notifications to service_role;

create or replace function internal.restaurant_customer_progress_kitchen(p_kitchen text, p_status text)
returns text
language sql
immutable
as $$
  select case
    when p_status = 'cancelled' or p_kitchen = 'cancelled' then 'cancelled'
    when p_kitchen in ('preparing') then 'preparing'
    when p_kitchen in ('ready', 'served') then 'ready'
    when p_kitchen = 'out_for_delivery' then 'out_for_delivery'
    when p_kitchen = 'completed' or p_status = 'completed' then 'completed'
    when p_kitchen = 'new' or p_status in ('pending', 'confirmed') then 'received'
    else coalesce(nullif(p_kitchen, ''), nullif(p_status, ''), 'received')
  end;
$$;

create or replace function internal.restaurant_customer_progress_delivery(p_delivery text, p_order_type text)
returns text
language sql
immutable
as $$
  select case
    when coalesce(p_order_type, '') <> 'delivery' then null
    when p_delivery in ('assigned', 'picked_up', 'out_for_delivery', 'delivered', 'failed', 'returned', 'cancelled')
      then p_delivery
    else 'unassigned'
  end;
$$;

revoke all on function internal.restaurant_customer_progress_kitchen(text, text) from public, anon, authenticated;
revoke all on function internal.restaurant_customer_progress_delivery(text, text) from public, anon, authenticated;

create or replace function public.website_public_restaurant_order_track(
  p_slug text,
  p_order_ref text,
  p_tracking_token text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal, extensions
as $$
declare
  v_ctx record;
  v_hash text;
  v_ref text;
  v_order public.restaurant_orders;
  v_order_id uuid;
  v_branch_name text;
  v_restaurant_name text;
  v_items jsonb;
  v_transaction_ref text;
begin
  select * into v_ctx from internal.website_published_context(p_slug) limit 1;
  if not found then
    return null;
  end if;

  v_hash := internal.restaurant_website_token_hash(p_tracking_token);
  v_ref := nullif(btrim(coalesce(p_order_ref, '')), '');
  if v_hash is null or v_ref is null or char_length(v_ref) > 80 then
    return null;
  end if;

  select o.id, b.name, c.name
    into v_order_id, v_branch_name, v_restaurant_name
  from public.restaurant_orders o
  join public.restaurant_order_tracking_tokens t
    on t.order_id = o.id
   and t.company_id = o.company_id
  join public.branches b
    on b.id = o.branch_id
  join public.companies c
    on c.id = o.company_id
  where o.company_id = v_ctx.company_id
    and o.order_number = v_ref
    and t.token_hash = v_hash
    and t.expires_at > now()
    and t.revoked_at is null;

  if not found then
    return null;
  end if;

  select * into v_order
  from public.restaurant_orders
  where id = v_order_id
    and company_id = v_ctx.company_id;

  if not found then
    return null;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'name', i.product_name,
    'quantity', i.quantity,
    'unitPrice', i.unit_price,
    'lineSubtotal', i.line_subtotal,
    'variant', i.variant_snapshot,
    'modifiers', i.modifiers_snapshot,
    'specialInstructions', i.special_instructions
  ) order by i.sort_order, i.created_at, i.id), '[]'::jsonb)
    into v_items
  from public.restaurant_order_items i
  where i.order_id = v_order.id
    and i.company_id = v_order.company_id;

  if v_order.payment_status in ('paid', 'partially_refunded', 'refunded') then
    select coalesce(
      (select a.provider_txn_ref
       from public.restaurant_payment_attempts a
       where a.order_id = v_order.id
         and a.company_id = v_order.company_id
         and a.status in ('paid', 'partially_refunded', 'refunded')
       order by a.paid_at
       limit 1),
      (select e.payload->>'reference'
       from public.restaurant_payment_events e
       where e.order_id = v_order.id
         and e.company_id = v_order.company_id
         and e.event_type = 'terminal_recorded'
       order by e.created_at desc
       limit 1)
    ) into v_transaction_ref;
  end if;

  return jsonb_build_object(
    'restaurantName', v_restaurant_name,
    'orderNumber', v_order.order_number,
    'displayNumber', v_order.display_number,
    'orderType', v_order.order_type,
    'status', v_order.status,
    'fulfillmentStatus', v_order.fulfillment_status,
    'paymentStatus', v_order.payment_status,
    'paymentMethod', v_order.payment_method,
    'transactionRef', v_transaction_ref,
    'fulfillmentMethod', v_order.fulfillment_method,
    'kitchenProgress', internal.restaurant_customer_progress_kitchen(v_order.kitchen_status, v_order.status),
    'deliveryProgress', internal.restaurant_customer_progress_delivery(v_order.delivery_status, v_order.order_type),
    'branchName', v_branch_name,
    'createdAt', v_order.created_at,
    'currency', btrim(v_order.currency),
    'subtotal', v_order.subtotal,
    'deliveryFee', v_order.delivery_fee,
    'taxAmount', v_order.tax_amount,
    'total', v_order.total,
    'items', coalesce(v_items, '[]'::jsonb),
    'receiptAvailable', v_order.payment_status in ('paid', 'partially_refunded', 'refunded')
  );
end;
$$;

comment on function public.website_public_restaurant_order_track(text, text, text) is
  'Public order receipt for a published website. Requires the raw tracking token. Rejects expired and revoked tokens. Does not return guest phone, guest email, company id, driver identity, or staff notes.';

revoke all on function public.website_public_restaurant_order_track(text, text, text) from public;
grant execute on function public.website_public_restaurant_order_track(text, text, text) to anon, authenticated, service_role;

create or replace function public.restaurant_order_tracking_revoke(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_updated integer;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.orders.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_orders_forbidden';
  end if;
  update public.restaurant_order_tracking_tokens
  set revoked_at = coalesce(revoked_at, now())
  where order_id = p_order_id
    and company_id = v_company_id;
  get diagnostics v_updated = row_count;
  if v_updated = 0 then
    raise exception 'tracking_token_not_found';
  end if;
  return jsonb_build_object('revoked', true);
end;
$$;

revoke all on function public.restaurant_order_tracking_revoke(uuid) from public, anon;
grant execute on function public.restaurant_order_tracking_revoke(uuid) to authenticated, service_role;

create or replace function public.restaurant_settings_set_customer_notifications(p_enabled boolean)
returns public.restaurant_settings
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.restaurant_settings;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.settings.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_settings_forbidden';
  end if;
  update public.restaurant_settings
  set customer_order_notifications_enabled = coalesce(p_enabled, false),
      updated_at = now()
  where company_id = v_company_id
  returning * into v_row;
  if v_row.company_id is null then
    raise exception 'restaurant_settings_missing';
  end if;
  return v_row;
end;
$$;

revoke all on function public.restaurant_settings_set_customer_notifications(boolean) from public, anon;
grant execute on function public.restaurant_settings_set_customer_notifications(boolean) to authenticated, service_role;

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
begin
  select coalesce(s.customer_order_notifications_enabled, false),
         coalesce(s.default_content_language, 'en')
    into v_enabled, v_language
  from public.restaurant_settings s
  where s.company_id = p_order.company_id;
  if not coalesce(v_enabled, false) then
    return;
  end if;
  if v_language not in ('ar', 'en', 'de') then
    v_language := 'en';
  end if;
  v_channel := case
    when p_order.source_channel in ('whatsapp', 'messenger', 'instagram') then p_order.source_channel
    else 'none'
  end;
  insert into public.restaurant_order_customer_notifications (
    company_id, order_id, event_key, channel, language, state, last_error
  ) values (
    p_order.company_id,
    p_order.id,
    p_event_key,
    v_channel,
    v_language,
    case when v_channel = 'none' then 'skipped' else 'pending' end,
    case when v_channel = 'none' then 'unverified_identity' else null end
  )
  on conflict (company_id, order_id, event_key, channel) do nothing;
end;
$$;

revoke all on function internal.restaurant_order_customer_notification_enqueue(public.restaurant_orders, text)
  from public, anon, authenticated;

create or replace function internal.restaurant_order_customer_notification_queue()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_assignment uuid;
begin
  if tg_op = 'INSERT' then
    perform internal.restaurant_order_customer_notification_enqueue(new, 'order_confirmed');
    if new.payment_status = 'paid' then
      perform internal.restaurant_order_customer_notification_enqueue(new, 'payment_confirmed');
    elsif new.payment_status in ('failed', 'expired') then
      perform internal.restaurant_order_customer_notification_enqueue(new, 'payment_failed');
    end if;
    if new.status = 'cancelled' then
      perform internal.restaurant_order_customer_notification_enqueue(new, 'order_cancelled');
    end if;
    return new;
  end if;

  if new.status = 'cancelled' and old.status is distinct from 'cancelled' then
    perform internal.restaurant_order_customer_notification_enqueue(new, 'order_cancelled');
  end if;
  if new.kitchen_status = 'preparing' and old.kitchen_status is distinct from 'preparing' then
    perform internal.restaurant_order_customer_notification_enqueue(new, 'kitchen_preparing');
  end if;
  if new.kitchen_status = 'ready' and old.kitchen_status is distinct from 'ready' then
    perform internal.restaurant_order_customer_notification_enqueue(new, 'order_ready');
  end if;

  if new.delivery_status is distinct from old.delivery_status then
    select a.id into v_assignment
    from public.restaurant_delivery_assignments a
    where a.order_id = new.id
      and a.company_id = new.company_id
    order by a.assigned_at desc, a.id desc
    limit 1;
    if new.delivery_status = 'assigned' and v_assignment is not null then
      perform internal.restaurant_order_customer_notification_enqueue(new, 'driver_assigned:' || v_assignment::text);
    elsif new.delivery_status = 'out_for_delivery' and v_assignment is not null then
      perform internal.restaurant_order_customer_notification_enqueue(new, 'delivery_started:' || v_assignment::text);
    elsif new.delivery_status = 'failed' and v_assignment is not null then
      perform internal.restaurant_order_customer_notification_enqueue(new, 'delivery_failed:' || v_assignment::text);
    elsif new.delivery_status = 'returned' and v_assignment is not null then
      perform internal.restaurant_order_customer_notification_enqueue(new, 'delivery_returned:' || v_assignment::text);
    elsif new.delivery_status = 'delivered' and v_assignment is not null then
      perform internal.restaurant_order_customer_notification_enqueue(new, 'delivery_delivered:' || v_assignment::text);
    end if;
  end if;

  if new.payment_status is distinct from old.payment_status then
    if new.payment_status = 'paid' then
      perform internal.restaurant_order_customer_notification_enqueue(new, 'payment_confirmed');
    elsif new.payment_status in ('failed', 'expired') then
      perform internal.restaurant_order_customer_notification_enqueue(new, 'payment_failed');
    elsif new.payment_status = 'partially_refunded' then
      perform internal.restaurant_order_customer_notification_enqueue(new, 'payment_partially_refunded');
    elsif new.payment_status = 'refunded' then
      perform internal.restaurant_order_customer_notification_enqueue(new, 'payment_refunded');
    end if;
  end if;

  return new;
end;
$$;

revoke all on function internal.restaurant_order_customer_notification_queue() from public, anon, authenticated;

drop trigger if exists restaurant_order_customer_notification_queue on public.restaurant_orders;
create trigger restaurant_order_customer_notification_queue
  after insert or update of status, kitchen_status, delivery_status, payment_status
  on public.restaurant_orders
  for each row execute function internal.restaurant_order_customer_notification_queue();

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

  with picked as (
    select n.id
    from public.restaurant_order_customer_notifications n
    where n.channel in ('whatsapp', 'messenger', 'instagram')
      and n.event_key <> 'payment_confirmed'
      and (
        n.state = 'pending'
        or (n.state in ('failed', 'blocked') and n.attempt_count < 5 and n.updated_at <= now() - interval '30 seconds')
        or (n.state = 'processing' and n.updated_at <= now() - interval '2 minutes')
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
  where id = p_notification_id;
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

  insert into public.restaurant_order_customer_notifications (
    company_id, order_id, event_key, channel, language, state
  ) values (
    v_order.company_id, v_order.id, 'payment_confirmed', v_channel, 'en', 'processing'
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
  if v_row.state = 'processing' and v_row.attempt_count > 0 and v_row.updated_at > now() - interval '2 minutes' then
    return jsonb_build_object('claimed', false, 'reason', 'already_processing', 'id', v_row.id);
  end if;

  update public.restaurant_order_customer_notifications
  set state = 'processing',
      attempt_count = attempt_count + 1,
      updated_at = now()
  where id = v_row.id;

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

create or replace function public.restaurant_order_customer_notification_latest(p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.restaurant_order_customer_notifications;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.orders.view')
     and not internal.company_has_permission(v_company_id, 'restaurant.orders.manage')
     and not internal.company_has_permission(v_company_id, 'restaurant.kitchen.view')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_orders_forbidden';
  end if;
  if not exists (
    select 1 from public.restaurant_orders o
    where o.id = p_order_id and o.company_id = v_company_id
  ) then
    return null;
  end if;
  select * into v_row
  from public.restaurant_order_customer_notifications
  where order_id = p_order_id
    and company_id = v_company_id
  order by updated_at desc, created_at desc
  limit 1;
  if v_row.id is null then
    return null;
  end if;
  return jsonb_build_object(
    'eventKey', v_row.event_key,
    'channel', v_row.channel,
    'state', v_row.state,
    'lastError', v_row.last_error,
    'updatedAt', v_row.updated_at
  );
end;
$$;

revoke all on function public.restaurant_order_customer_notification_latest(uuid) from public, anon;
grant execute on function public.restaurant_order_customer_notification_latest(uuid) to authenticated, service_role;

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
    'kitchenProgress', internal.restaurant_customer_progress_kitchen(v_order.kitchen_status, v_order.status),
    'deliveryProgress', internal.restaurant_customer_progress_delivery(v_order.delivery_status, v_order.order_type),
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

revoke all on function public.restaurant_social_order_status(uuid, uuid) from public, anon, authenticated;
grant execute on function public.restaurant_social_order_status(uuid, uuid) to service_role;
