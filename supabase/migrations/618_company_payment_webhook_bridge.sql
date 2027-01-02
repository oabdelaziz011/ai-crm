-- Bridge the registered restaurant webhook URL to company payment attempts.
-- Paymob notifies one company URL. Existing restaurant deliveries keep the previous function.
-- Local only. Do not apply to production without explicit approval.

create or replace function public.website_public_shop_payment_target(
  p_slug text,
  p_order_id uuid,
  p_phone text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_order public.sales_orders;
  v_phone text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
begin
  select s.company_id into v_company_id
  from public.customer_portal_settings s
  where s.slug = lower(btrim(coalesce(p_slug, '')))
  limit 1;
  if v_company_id is null or not internal.company_payment_module_enabled(v_company_id, 'products') then
    raise exception 'payment_unavailable';
  end if;
  select * into v_order
  from public.sales_orders o
  where o.id = p_order_id
    and o.company_id = v_company_id
    and o.payment_method = 'online';
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;
  if regexp_replace(coalesce(v_order.customer_phone, ''), '\D', '', 'g') <> v_phone or char_length(v_phone) < 6 then
    raise exception 'order_not_found';
  end if;
  return jsonb_build_object(
    'companyId', v_company_id,
    'orderId', v_order.id,
    'orderNumber', v_order.order_number,
    'amount', v_order.total_amount,
    'currency', upper(btrim(v_order.currency)),
    'paymentStatus', v_order.payment_status,
    'customerName', v_order.customer_name,
    'customerPhone', v_order.customer_phone
  );
end;
$$;

create or replace function internal.company_payment_disable_unverified()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.connection_status is distinct from 'verified' then
    update public.company_payment_modules
    set restaurant_online_enabled = false,
        products_online_enabled = false,
        reservations_online_enabled = false,
        updated_at = now()
    where company_id = new.company_id
      and (restaurant_online_enabled or products_online_enabled or reservations_online_enabled);
  end if;
  return new;
end;
$$;

drop trigger if exists company_payment_disable_unverified on public.company_payment_accounts;
create trigger company_payment_disable_unverified
after update of connection_status on public.company_payment_accounts
for each row execute function internal.company_payment_disable_unverified();

do $$
begin
  if exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'restaurant_payment_apply_webhook'
  ) and not exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'restaurant_payment_apply_webhook_core'
  ) then
    alter function public.restaurant_payment_apply_webhook(uuid, text, text, text, numeric, text, uuid, uuid, text, text, jsonb)
      rename to restaurant_payment_apply_webhook_core;
  end if;
end
$$;

create or replace function public.restaurant_payment_apply_webhook(
  p_company_id uuid,
  p_provider text,
  p_provider_event_id text,
  p_status text,
  p_amount numeric,
  p_currency text,
  p_attempt_id uuid default null,
  p_order_id uuid default null,
  p_provider_order_ref text default null,
  p_provider_txn_ref text default null,
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result jsonb;
begin
  v_result := public.restaurant_payment_apply_webhook_core(
    p_company_id, p_provider, p_provider_event_id, p_status, p_amount, p_currency,
    p_attempt_id, p_order_id, p_provider_order_ref, p_provider_txn_ref, p_payload
  );
  if coalesce(v_result->>'reason', '') <> 'attempt_not_found' then
    return v_result;
  end if;
  return public.company_payment_apply_webhook(
    p_company_id, p_provider, p_provider_event_id, p_status, p_amount, p_currency,
    p_attempt_id, p_provider_order_ref, p_provider_txn_ref, p_payload
  );
end;
$$;

revoke all on function public.website_public_shop_payment_target(text, uuid, text) from public, anon, authenticated;
grant execute on function public.website_public_shop_payment_target(text, uuid, text) to service_role;
revoke all on function public.website_public_booking_payment_target(text, uuid, text) from public, anon, authenticated;
grant execute on function public.website_public_booking_payment_target(text, uuid, text) to service_role;

revoke all on function public.restaurant_payment_apply_webhook(uuid, text, text, text, numeric, text, uuid, uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.restaurant_payment_apply_webhook(uuid, text, text, text, numeric, text, uuid, uuid, text, text, jsonb) to service_role;
revoke all on function public.restaurant_payment_apply_webhook_core(uuid, text, text, text, numeric, text, uuid, uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.restaurant_payment_apply_webhook_core(uuid, text, text, text, numeric, text, uuid, uuid, text, text, jsonb) to service_role;
