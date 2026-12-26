-- =============================================================================
-- 570 — Keep served dine-in tickets on the kitchen queue
-- =============================================================================
-- A dine-in ticket moves from ready to served, then to completed when the table
-- is handed over. The queue previously dropped served tickets, so the kitchen
-- could not finish the handoff and the order stayed open. Completed and
-- cancelled orders stay hidden. Existing tickets are not rewritten.
-- =============================================================================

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
    ) order by t.created_at, t.sequence)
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
