-- =============================================================================
-- 607 — Customer restaurant orders follow the opened customer
-- =============================================================================
-- Order history uses the customer company when the caller can open that customer.
-- Company users and company workspaces stay inside the active company.

create or replace function internal.restaurant_crm_customer_company(p_customer_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_customer_company uuid;
begin
  select c.company_id
    into v_customer_company
  from public.customers c
  where c.id = p_customer_id;

  if v_customer_company is null then
    return null;
  end if;

  if internal.super_admin_cross_company() then
    return v_customer_company;
  end if;

  if v_customer_company = internal.current_company_id() then
    return v_customer_company;
  end if;

  return null;
end;
$$;

revoke all on function internal.restaurant_crm_customer_company(uuid) from public, anon, authenticated;

create or replace function public.restaurant_customer_orders(p_customer_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_rows jsonb;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.restaurant_crm_can_view_orders() then
    raise exception 'restaurant_orders_forbidden';
  end if;
  v_company_id := internal.restaurant_crm_customer_company(p_customer_id);
  if v_company_id is null then
    raise exception 'customer_not_found';
  end if;

  select coalesce(jsonb_agg(row_data order by created_at desc), '[]'::jsonb)
    into v_rows
  from (
    select
      o.created_at,
      jsonb_build_object(
        'id', o.id,
        'order_number', o.order_number,
        'display_number', o.display_number,
        'display_date', o.display_date,
        'order_type', o.order_type,
        'status', o.status,
        'kitchen_status', o.kitchen_status,
        'payment_status', o.payment_status,
        'total', o.total,
        'currency', btrim(o.currency),
        'created_at', o.created_at,
        'source_channel', o.source_channel,
        'fulfillment_method', o.fulfillment_method,
        'branch_id', o.branch_id,
        'branch_name', coalesce(b.name, ''),
        'conversation_id', ctx.conversation_id,
        'lead_id', coalesce(conv.lead_id, lead_row.id),
        'cashier_name', coalesce(nullif(btrim(p.full_name), ''), nullif(btrim(p.email), ''), ''),
        'driver_name', coalesce(d.name, '')
      ) as row_data
    from public.restaurant_orders o
    left join public.branches b on b.id = o.branch_id and b.company_id = o.company_id
    left join public.profiles p on p.user_id = o.created_by
    left join public.restaurant_social_order_contexts ctx
      on ctx.last_order_id = o.id and ctx.company_id = o.company_id
    left join public.conversations conv
      on conv.id = ctx.conversation_id and conv.company_id = o.company_id
    left join lateral (
      select l.id
      from public.leads l
      where l.company_id = o.company_id
        and l.customer_id = p_customer_id
        and l.deleted_at is null
      order by l.converted_at desc nulls last, l.created_at desc
      limit 1
    ) lead_row on true
    left join lateral (
      select drv.name
      from public.restaurant_delivery_assignments a
      join public.restaurant_drivers drv on drv.id = a.driver_id
      where a.order_id = o.id
      order by a.assigned_at desc
      limit 1
    ) d on true
    where o.company_id = v_company_id
      and o.customer_id = p_customer_id
      and internal.restaurant_crm_branch_visible(o.company_id, o.branch_id)
    order by o.created_at desc
    limit 100
  ) listed;
  return coalesce(v_rows, '[]'::jsonb);
end;
$$;

create or replace function public.restaurant_customer_crm_links(p_customer_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.restaurant_crm_can_view_orders() then
    raise exception 'restaurant_orders_forbidden';
  end if;
  v_company_id := internal.restaurant_crm_customer_company(p_customer_id);
  if v_company_id is null then
    raise exception 'customer_not_found';
  end if;

  return jsonb_build_object(
    'leads', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', l.id,
        'title', l.title,
        'lifecycle_status', l.lifecycle_status,
        'converted_at', l.converted_at,
        'conversation_id', l.conversation_id
      ) order by l.converted_at desc nulls last, l.created_at desc)
      from public.leads l
      where l.company_id = v_company_id
        and l.customer_id = p_customer_id
        and l.deleted_at is null
    ), '[]'::jsonb),
    'conversations', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id,
        'channel_type', c.channel_type,
        'lead_id', c.lead_id
      ) order by c.updated_at desc)
      from public.conversations c
      where c.company_id = v_company_id
        and c.customer_id = p_customer_id
        and c.deleted_at is null
    ), '[]'::jsonb),
    'channelIdentities', coalesce((
      select jsonb_agg(jsonb_build_object(
        'channel_key', i.channel_key,
        'external_id', i.external_id
      ) order by i.channel_key, i.created_at)
      from public.customer_channel_identities i
      where i.company_id = v_company_id
        and i.customer_id = p_customer_id
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.restaurant_crm_order_get(p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_order public.restaurant_orders;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.restaurant_crm_can_view_orders() then
    raise exception 'restaurant_orders_forbidden';
  end if;

  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and (
      company_id = v_company_id
      or internal.super_admin_cross_company()
    );
  if v_order.id is null or not internal.restaurant_crm_branch_visible(v_order.company_id, v_order.branch_id) then
    raise exception 'order_not_found';
  end if;

  return jsonb_build_object(
    'order', jsonb_build_object(
      'id', v_order.id,
      'order_number', v_order.order_number,
      'display_number', v_order.display_number,
      'display_date', v_order.display_date,
      'customer_id', v_order.customer_id,
      'guest_contact', v_order.guest_contact,
      'source_channel', v_order.source_channel,
      'fulfillment_method', v_order.fulfillment_method,
      'branch_id', v_order.branch_id,
      'branch_name', coalesce((select b.name from public.branches b where b.id = v_order.branch_id), ''),
      'delivery_address_snapshot', v_order.delivery_address_snapshot,
      'currency', btrim(v_order.currency),
      'subtotal', v_order.subtotal,
      'delivery_fee', v_order.delivery_fee,
      'tax_amount', v_order.tax_amount,
      'total', v_order.total,
      'tax_mode', v_order.tax_mode,
      'tax_percent', v_order.tax_percent,
      'pricing_breakdown', v_order.pricing_breakdown,
      'status', v_order.status,
      'payment_status', v_order.payment_status,
      'fulfillment_status', v_order.fulfillment_status,
      'created_at', v_order.created_at,
      'confirmed_at', v_order.confirmed_at
    ),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', i.id,
        'product_name', i.product_name,
        'quantity', i.quantity,
        'unit_price', i.unit_price,
        'line_subtotal', i.line_subtotal,
        'currency', btrim(i.currency),
        'variant_snapshot', i.variant_snapshot,
        'modifiers_snapshot', i.modifiers_snapshot,
        'special_instructions', i.special_instructions
      ) order by i.sort_order, i.created_at, i.id)
      from public.restaurant_order_items i
      where i.order_id = v_order.id
        and i.company_id = v_order.company_id
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.restaurant_customer_orders(uuid) from public, anon;
grant execute on function public.restaurant_customer_orders(uuid) to authenticated, service_role;

revoke all on function public.restaurant_customer_crm_links(uuid) from public, anon;
grant execute on function public.restaurant_customer_crm_links(uuid) to authenticated, service_role;

revoke all on function public.restaurant_crm_order_get(uuid) from public, anon;
grant execute on function public.restaurant_crm_order_get(uuid) to authenticated, service_role;
