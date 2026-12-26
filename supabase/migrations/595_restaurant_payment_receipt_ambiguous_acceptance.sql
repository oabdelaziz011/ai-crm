-- Forward fix after 594.
-- Payment receipt retries must not resend after a provider send started.
-- DO NOT apply to production without explicit approval.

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

  if v_row.state is distinct from 'sent'
     and (
       nullif(btrim(coalesce(v_row.provider_message_id, '')), '') is not null
       or v_row.last_error in ('provider_accepted_pending_ledger', 'provider_accepted_ledger_unconfirmed')
     ) then
    update public.restaurant_order_customer_notifications
    set state = 'sent',
        updated_at = now()
    where id = v_row.id;
    return jsonb_build_object('claimed', false, 'reason', 'already_sent', 'id', v_row.id);
  end if;

  if v_row.state = 'sent' then
    return jsonb_build_object('claimed', false, 'reason', 'already_sent', 'id', v_row.id);
  end if;

  if v_row.last_error in ('provider_send_started', 'provider_acceptance_unknown') then
    update public.restaurant_order_customer_notifications
    set state = 'blocked',
        last_error = 'provider_acceptance_unknown',
        updated_at = now()
    where id = v_row.id
      and state is distinct from 'sent';
    return jsonb_build_object('claimed', false, 'reason', 'provider_acceptance_unknown', 'id', v_row.id);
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
      and state is distinct from 'sent'
      and nullif(btrim(coalesce(v_row.provider_message_id, '')), '') is null
      and coalesce(v_row.last_error, '') not in (
        'provider_accepted_pending_ledger',
        'provider_accepted_ledger_unconfirmed',
        'provider_send_started',
        'provider_acceptance_unknown'
      );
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
