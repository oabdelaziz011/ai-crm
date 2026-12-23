-- Phase 7: the public tracking token is the website receipt.
-- The payload stays free of guest contact and company identifiers.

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
    and t.expires_at > now();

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

  -- Contact fields stay off this payload. The tracking token is the secret.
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
  'Public order receipt for a published website. Requires the raw tracking token. Does not return guest phone, guest email, or company id. A wrong token and an unknown order both return null.';

revoke all on function public.website_public_restaurant_order_track(text, text, text) from public;
grant execute on function public.website_public_restaurant_order_track(text, text, text) to anon, authenticated, service_role;
