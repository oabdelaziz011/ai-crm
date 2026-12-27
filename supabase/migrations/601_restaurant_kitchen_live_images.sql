-- =============================================================================
-- 601 — Newest kitchen tickets first, and live photos on the POS order board
-- =============================================================================
-- Kitchen pagination shows the newest open tickets on page 1.
-- Cancelled and historical orders keep the current published item photo.

create or replace function public.restaurant_kitchen_queue(p_branch_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_target integer;
begin
  v_company_id := internal.restaurant_assert_branch_permission(
    p_branch_id,
    array['restaurant.kitchen.view', 'restaurant.kitchen.manage'],
    'restaurant_kitchen_forbidden'
  );
  select s.kitchen_target_minutes into v_target
  from public.restaurant_settings s
  where s.company_id = v_company_id;
  v_target := coalesce(v_target, 20);

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'ticket_id', t.id,
      'sequence', t.sequence,
      'status', t.status,
      'order_id', o.id,
      'order_number', o.order_number,
      'display_number', o.display_number,
      'display_date', o.display_date,
      'order_type', o.order_type,
      'order_status', o.status,
      'delivery_status', o.delivery_status,
      'source_channel', o.source_channel,
      'table_name', tb.name,
      'created_at', t.created_at,
      'age_minutes', floor(extract(epoch from (now() - t.created_at)) / 60)::integer,
      'target_minutes', v_target,
      'overdue', t.status in ('new', 'preparing')
        and now() - t.created_at > make_interval(mins => v_target),
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'order_item_id', i.order_item_id,
          'product_name', i.product_name,
          'quantity', i.quantity,
          'variant', i.variant_snapshot,
          'modifiers', i.modifiers_snapshot,
          'special_instructions', i.special_instructions,
          'item_notes', i.item_notes
        ) order by i.sort_order, i.id)
        from public.restaurant_kitchen_ticket_items i
        where i.ticket_id = t.id
      ), '[]'::jsonb)
    ) order by t.created_at desc, t.sequence desc)
    from public.restaurant_kitchen_tickets t
    join public.restaurant_orders o on o.id = t.order_id
    left join public.restaurant_tables tb on tb.id = o.table_id
    where t.company_id = v_company_id
      and t.branch_id = p_branch_id
      and t.status in ('new', 'preparing', 'ready', 'served', 'out_for_delivery')
      and o.status not in ('cancelled', 'completed')
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.restaurant_kitchen_queue(uuid) from public, anon;
grant execute on function public.restaurant_kitchen_queue(uuid) to authenticated, service_role;

create or replace function public.restaurant_pos_order_board(
  p_branch_id uuid,
  p_limit integer default 100
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 100);
  v_rows jsonb;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if p_branch_id is null then
    raise exception 'branch_required';
  end if;
  if not internal.super_admin_cross_company()
     and not internal.company_has_permission(v_company_id, 'restaurant.pos.manage')
     and not internal.company_has_permission(v_company_id, 'restaurant.orders.view')
     and not internal.company_has_permission(v_company_id, 'restaurant.orders.manage') then
    raise exception 'restaurant_orders_forbidden';
  end if;
  if not internal.super_admin_cross_company()
     and not internal.restaurant_branch_in_scope(p_branch_id) then
    raise exception 'restaurant_orders_forbidden';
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
        'order_type', coalesce(o.order_type, case when o.fulfillment_method = 'delivery' then 'delivery' else 'takeaway' end),
        'status', o.status,
        'payment_status', o.payment_status,
        'subtotal', o.subtotal,
        'discount_amount', coalesce((o.pricing_breakdown->>'discount_amount')::numeric, 0),
        'service_amount', coalesce((o.pricing_breakdown->>'service_amount')::numeric, 0),
        'delivery_fee', o.delivery_fee,
        'tax_amount', o.tax_amount,
        'total', o.total,
        'currency', btrim(o.currency),
        'created_at', o.created_at,
        'guest_name', coalesce(nullif(btrim(o.guest_contact->>'name'), ''), ''),
        'guest_phone', coalesce(nullif(btrim(o.guest_contact->>'phone'), ''), ''),
        'table_name', coalesce(tbl.name, ''),
        'items', coalesce((
          select jsonb_agg(jsonb_build_object(
            'name', i.product_name,
            'quantity', i.quantity,
            'unit_price', i.unit_price,
            'line_subtotal', i.line_subtotal,
            'size', coalesce(i.variant_snapshot->>'name', ''),
            'extras', coalesce((
              select jsonb_agg(btrim(mod->>'name') order by ord)
              from jsonb_array_elements(coalesce(i.modifiers_snapshot, '[]'::jsonb)) with ordinality as extra(mod, ord)
              where btrim(coalesce(mod->>'name', '')) <> ''
            ), '[]'::jsonb),
            'image_url', coalesce(
              (
                select img
                from public.catalog_products p
                cross join lateral unnest(coalesce(p.image_urls, '{}'::text[])) as img
                where p.id = coalesce(internal.restaurant_menu_current_published_product_id(i.product_id), i.product_id)
                  and btrim(img) <> ''
                limit 1
              ),
              (
                select img
                from public.catalog_products p
                cross join lateral unnest(coalesce(p.image_urls, '{}'::text[])) as img
                where p.id = i.product_id
                  and btrim(img) <> ''
                limit 1
              )
            )
          ) order by i.sort_order, i.created_at, i.id)
          from public.restaurant_order_items i
          where i.order_id = o.id
            and i.company_id = o.company_id
        ), '[]'::jsonb)
      ) as row_data
    from public.restaurant_orders o
    left join public.restaurant_tables tbl on tbl.id = o.table_id
    where o.company_id = v_company_id
      and o.branch_id = p_branch_id
    order by o.created_at desc
    limit v_limit
  ) listed;

  return coalesce(v_rows, '[]'::jsonb);
end;
$$;

revoke all on function public.restaurant_pos_order_board(uuid, integer) from public, anon;
grant execute on function public.restaurant_pos_order_board(uuid, integer) to authenticated, service_role;
