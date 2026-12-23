-- POS board rows include each item price and the order money breakdown.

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
            'image_url', (
              select img
              from public.catalog_products p
              cross join lateral unnest(coalesce(p.image_urls, '{}'::text[])) as img
              where p.id = i.product_id
                and btrim(img) <> ''
              limit 1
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
