-- Forward fix after 593.
-- Stop automatic retries when a provider send started and acceptance is unknown.
-- DO NOT apply to production without explicit approval.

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
    and updated_at <= now() - interval '2 minutes'
    and nullif(btrim(coalesce(provider_message_id, '')), '') is null
    and coalesce(last_error, '') not in (
      'provider_accepted_pending_ledger',
      'provider_accepted_ledger_unconfirmed',
      'provider_send_started',
      'provider_acceptance_unknown'
    );
end;
$$;

revoke all on function internal.restaurant_customer_notification_exhaust_stale() from public, anon, authenticated;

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

  update public.restaurant_order_customer_notifications
  set state = 'blocked',
      last_error = 'provider_acceptance_unknown',
      updated_at = now()
  where state = 'processing'
    and updated_at <= now() - interval '2 minutes'
    and nullif(btrim(coalesce(provider_message_id, '')), '') is null
    and last_error = 'provider_send_started';

  with picked as (
    select n.id
    from public.restaurant_order_customer_notifications n
    where n.channel in ('whatsapp', 'messenger', 'instagram')
      and n.event_key <> 'payment_confirmed'
      and internal.restaurant_customer_notifications_enabled(n.company_id)
      and nullif(btrim(coalesce(n.provider_message_id, '')), '') is null
      and coalesce(n.last_error, '') not in (
        'provider_accepted_pending_ledger',
        'provider_accepted_ledger_unconfirmed',
        'provider_send_started',
        'provider_acceptance_unknown'
      )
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
        or (
          n.state = 'processing'
          and n.attempt_count < 5
          and n.updated_at <= now() - interval '2 minutes'
          and coalesce(n.last_error, '') <> 'provider_send_started'
        )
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
    'lastError', c.last_error,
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
    and coalesce(last_error, '') not in (
      'provider_accepted_pending_ledger',
      'provider_accepted_ledger_unconfirmed',
      'provider_send_started',
      'provider_acceptance_unknown'
    );

  update public.restaurant_driver_notifications
  set state = 'sent',
      updated_at = now()
  where state is distinct from 'sent'
    and (
      nullif(btrim(coalesce(provider_message_id, '')), '') is not null
      or last_error in ('provider_accepted_pending_ledger', 'provider_accepted_ledger_unconfirmed')
    );

  update public.restaurant_driver_notifications
  set state = 'blocked',
      last_error = 'provider_acceptance_unknown',
      updated_at = now()
  where state = 'processing'
    and updated_at <= now() - interval '2 minutes'
    and nullif(btrim(coalesce(provider_message_id, '')), '') is null
    and last_error = 'provider_send_started';

  with picked as (
    select n.id
    from public.restaurant_driver_notifications n
    join public.restaurant_settings s on s.company_id = n.company_id
    where s.driver_notifications_enabled = true
      and nullif(btrim(coalesce(n.provider_message_id, '')), '') is null
      and coalesce(n.last_error, '') not in (
        'provider_accepted_pending_ledger',
        'provider_accepted_ledger_unconfirmed',
        'provider_send_started',
        'provider_acceptance_unknown'
      )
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
        or (
          n.state = 'processing'
          and n.attempt_count < 5
          and n.updated_at <= now() - interval '2 minutes'
          and coalesce(n.last_error, '') <> 'provider_send_started'
        )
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
    'providerMessageId', c.provider_message_id,
    'lastError', c.last_error
  ) order by c.created_at, c.id), '[]'::jsonb)
    into v_rows
  from claimed c;

  return v_rows;
end;
$$;

revoke all on function public.restaurant_driver_notification_claim(integer) from public, anon, authenticated;
grant execute on function public.restaurant_driver_notification_claim(integer) to service_role;
