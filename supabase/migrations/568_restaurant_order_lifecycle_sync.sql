-- =============================================================================
-- 568 — Keep restaurant order, kitchen, fulfillment, and delivery in step
-- =============================================================================
-- Kitchen progress previously updated only kitchen_status. A ticket could be
-- ready, handed over, or out for delivery while the commercial order stayed
-- pending and fulfillment stayed pending. Driver assignment requires the order
-- to be ready, so the kitchen and the order disagreed.
--
-- This migration advances order status and fulfillment forward along the
-- existing legal transitions when the kitchen or the driver moves. Payment
-- stays separate: cash is still collected explicitly, and paid is not written
-- here. Existing orders and tickets are not rewritten.
-- =============================================================================

create or replace function internal.restaurant_order_status_rank(p_status text)
returns integer
language sql
immutable
as $$
  select case p_status
    when 'pending' then 1
    when 'confirmed' then 2
    when 'preparing' then 3
    when 'ready' then 4
    when 'out_for_delivery' then 5
    when 'completed' then 6
    else 0
  end;
$$;

create or replace function internal.restaurant_fulfillment_rank(p_status text)
returns integer
language sql
immutable
as $$
  select case p_status
    when 'pending' then 1
    when 'preparing' then 2
    when 'ready_for_pickup' then 3
    when 'out_for_delivery' then 3
    when 'delivered' then 4
    else 0
  end;
$$;

create or replace function internal.restaurant_advance_order_status(p_order_id uuid, p_target text)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_next text;
begin
  if p_target is null or internal.restaurant_order_status_rank(p_target) = 0 then
    return;
  end if;

  loop
    select * into v_order from public.restaurant_orders where id = p_order_id for update;
    if v_order.id is null or v_order.status in ('cancelled', 'completed') then
      return;
    end if;
    if internal.restaurant_order_status_rank(v_order.status) >= internal.restaurant_order_status_rank(p_target) then
      return;
    end if;

    v_next := case v_order.status
      when 'pending' then 'confirmed'
      when 'confirmed' then 'preparing'
      when 'preparing' then 'ready'
      when 'ready' then case
        when p_target = 'out_for_delivery' or (p_target = 'completed' and v_order.order_type = 'delivery')
          then 'out_for_delivery'
        else 'completed'
      end
      when 'out_for_delivery' then 'completed'
      else null
    end;
    if v_next is null then
      return;
    end if;
    if v_next = 'out_for_delivery' and v_order.order_type is distinct from 'delivery' then
      return;
    end if;

    perform internal.restaurant_order_assert_status_transition(v_order.status, v_next);
    update public.restaurant_orders set status = v_next where id = v_order.id;
  end loop;
end;
$$;

create or replace function internal.restaurant_advance_fulfillment(p_order_id uuid, p_target text)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_next text;
begin
  if p_target is null or internal.restaurant_fulfillment_rank(p_target) = 0 then
    return;
  end if;

  loop
    select * into v_order from public.restaurant_orders where id = p_order_id for update;
    if v_order.id is null or v_order.fulfillment_status in ('cancelled', 'delivered') then
      return;
    end if;
    if internal.restaurant_fulfillment_rank(v_order.fulfillment_status) >= internal.restaurant_fulfillment_rank(p_target)
       and not (p_target = 'delivered' and v_order.fulfillment_status is distinct from 'delivered') then
      return;
    end if;

    v_next := case v_order.fulfillment_status
      when 'pending' then 'preparing'
      when 'preparing' then case
        when v_order.fulfillment_method = 'delivery' then 'out_for_delivery'
        else 'ready_for_pickup'
      end
      when 'ready_for_pickup' then 'delivered'
      when 'out_for_delivery' then 'delivered'
      else null
    end;
    if v_next is null then
      return;
    end if;
    if p_target = 'preparing' and v_next is distinct from 'preparing' then
      return;
    end if;
    if p_target = 'ready_for_pickup' and v_next = 'delivered' then
      return;
    end if;
    if p_target = 'out_for_delivery' and v_next = 'delivered' then
      return;
    end if;

    perform internal.restaurant_order_assert_fulfillment_transition(v_order.fulfillment_status, v_next);
    update public.restaurant_orders set fulfillment_status = v_next where id = v_order.id;
  end loop;
end;
$$;

create or replace function internal.restaurant_sync_execution(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_stages constant text[] := array['new', 'preparing', 'ready', 'out_for_delivery', 'served', 'completed'];
  v_kitchen text;
  v_assigned boolean;
begin
  select * into v_order from public.restaurant_orders where id = p_order_id for update;
  if v_order.id is null or v_order.status = 'cancelled' then
    return;
  end if;

  select case
      when bool_or(t.status = 'preparing') then 'preparing'
      else v_stages[min(array_position(v_stages, t.status))]
    end
    into v_kitchen
  from public.restaurant_kitchen_tickets t
  where t.order_id = p_order_id
    and t.status <> 'cancelled';

  if v_kitchen is not null then
    update public.restaurant_orders
    set kitchen_status = v_kitchen
    where id = p_order_id
      and kitchen_status is distinct from v_kitchen;
  end if;

  if v_order.status = 'completed' then
    return;
  end if;

  select exists (
    select 1
    from public.restaurant_delivery_assignments a
    where a.order_id = p_order_id
      and a.status in ('assigned', 'picked_up', 'out_for_delivery', 'delivered')
  ) into v_assigned;

  if v_kitchen = 'preparing' then
    perform internal.restaurant_advance_order_status(p_order_id, 'preparing');
    perform internal.restaurant_advance_fulfillment(p_order_id, 'preparing');
  elsif v_kitchen in ('ready', 'served') then
    perform internal.restaurant_advance_order_status(p_order_id, 'ready');
    perform internal.restaurant_advance_fulfillment(p_order_id, 'preparing');
    if v_order.fulfillment_method is distinct from 'delivery' then
      perform internal.restaurant_advance_fulfillment(p_order_id, 'ready_for_pickup');
    end if;
    if v_kitchen = 'served' then
      perform internal.restaurant_advance_fulfillment(p_order_id, 'delivered');
    end if;
  elsif v_kitchen = 'out_for_delivery' then
    perform internal.restaurant_advance_order_status(p_order_id, 'ready');
    if v_assigned then
      perform internal.restaurant_advance_order_status(p_order_id, 'out_for_delivery');
      perform internal.restaurant_advance_fulfillment(p_order_id, 'out_for_delivery');
    end if;
  elsif v_kitchen = 'completed' then
    if v_order.order_type = 'delivery' then
      if v_order.delivery_status = 'delivered' then
        perform internal.restaurant_advance_order_status(p_order_id, 'completed');
        perform internal.restaurant_advance_fulfillment(p_order_id, 'delivered');
      end if;
    else
      perform internal.restaurant_advance_order_status(p_order_id, 'completed');
      perform internal.restaurant_advance_fulfillment(p_order_id, 'delivered');
    end if;
  end if;
end;
$$;

create or replace function internal.restaurant_kitchen_refresh_order(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  perform internal.restaurant_sync_execution(p_order_id);
end;
$$;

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
      and t.status in ('new', 'preparing', 'ready', 'out_for_delivery')
      and o.status not in ('cancelled', 'completed')
  ), '[]'::jsonb);
end;
$$;

create or replace function public.restaurant_kitchen_transition(
  p_ticket_id uuid,
  p_status text
)
returns public.restaurant_kitchen_tickets
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_ticket public.restaurant_kitchen_tickets;
  v_next text := nullif(btrim(coalesce(p_status, '')), '');
  v_order public.restaurant_orders;
  v_assignment public.restaurant_delivery_assignments;
begin
  select * into v_ticket
  from public.restaurant_kitchen_tickets
  where id = p_ticket_id
    and company_id = internal.current_company_id();
  if v_ticket.id is null then
    raise exception 'ticket_not_found';
  end if;
  perform internal.restaurant_assert_branch_permission(
    v_ticket.branch_id, array['restaurant.kitchen.manage'], 'restaurant_kitchen_forbidden'
  );
  select * into v_order from public.restaurant_orders where id = v_ticket.order_id for update;
  select * into v_ticket from public.restaurant_kitchen_tickets where id = p_ticket_id for update;

  if v_order.status in ('cancelled', 'completed') then
    raise exception 'order_closed';
  end if;
  if v_next = 'served' and v_order.order_type is distinct from 'dine_in' then
    raise exception 'invalid_kitchen_transition';
  end if;
  if v_next = 'out_for_delivery' and v_order.order_type is distinct from 'delivery' then
    raise exception 'invalid_kitchen_transition';
  end if;

  if v_next is null or not (
    (v_ticket.status = 'new' and v_next = 'preparing')
    or (v_ticket.status = 'preparing' and v_next = 'ready')
    or (v_ticket.status = 'ready' and v_next in ('served', 'completed', 'out_for_delivery'))
    or (v_ticket.status = 'served' and v_next = 'completed')
    or (v_ticket.status = 'out_for_delivery' and v_next = 'completed')
  ) then
    raise exception 'invalid_kitchen_transition';
  end if;

  if v_next = 'out_for_delivery' then
    if v_order.status not in ('ready', 'out_for_delivery') and v_ticket.status = 'ready' then
      -- The ready step below syncs the order to ready before this check is repeated.
      null;
    end if;
    select * into v_assignment
    from public.restaurant_delivery_assignments
    where order_id = v_order.id
      and status in ('assigned', 'picked_up', 'out_for_delivery')
    order by assigned_at desc, id
    limit 1;
    if v_assignment.id is null then
      raise exception 'delivery_assignment_required';
    end if;
  end if;

  if v_next = 'completed' and v_order.order_type = 'delivery' then
    select * into v_assignment
    from public.restaurant_delivery_assignments
    where order_id = v_order.id
      and status in ('out_for_delivery', 'delivered')
    order by assigned_at desc, id
    limit 1;
    if v_assignment.id is null and v_order.delivery_status is distinct from 'delivered' then
      raise exception 'delivery_not_out';
    end if;
  end if;

  update public.restaurant_kitchen_tickets
  set status = v_next,
      started_at = case when v_next = 'preparing' then now() else started_at end,
      ready_at = case when v_next = 'ready' then now() else ready_at end,
      served_at = case when v_next = 'served' then now() else served_at end,
      completed_at = case when v_next = 'completed' then now() else completed_at end
  where id = v_ticket.id
  returning * into v_ticket;

  if v_next = 'out_for_delivery' then
    update public.restaurant_delivery_assignments
    set status = 'out_for_delivery',
        picked_up_at = coalesce(picked_up_at, now()),
        out_for_delivery_at = coalesce(out_for_delivery_at, now())
    where id = v_assignment.id
      and status in ('assigned', 'picked_up');
    update public.restaurant_orders
    set delivery_status = 'out_for_delivery'
    where id = v_order.id
      and delivery_status is distinct from 'delivered';
  end if;

  if v_next = 'completed' and v_order.order_type = 'delivery' and v_order.delivery_status is distinct from 'delivered' then
    update public.restaurant_delivery_assignments
    set status = 'delivered',
        delivered_at = coalesce(delivered_at, now()),
        ended_at = coalesce(ended_at, now())
    where order_id = v_order.id
      and status = 'out_for_delivery';
    update public.restaurant_orders
    set delivery_status = 'delivered'
    where id = v_order.id;
  end if;

  perform internal.restaurant_sync_execution(v_ticket.order_id);
  perform internal.restaurant_audit(
    v_ticket.company_id, 'UPDATE', 'restaurant_kitchen_tickets', v_ticket.id::text,
    jsonb_build_object('status', v_next)
  );
  return v_ticket;
end;
$$;

create or replace function public.restaurant_cashier_transition_status(
  p_order_id uuid,
  p_status text
)
returns public.restaurant_orders
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_next text := nullif(btrim(coalesce(p_status, '')), '');
  v_assigned boolean;
begin
  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and company_id = internal.current_company_id()
  for update;
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;
  perform internal.restaurant_assert_branch_permission(
    v_order.branch_id,
    array['restaurant.pos.manage', 'restaurant.orders.manage'],
    'restaurant_orders_forbidden'
  );
  perform internal.restaurant_order_assert_status_transition(v_order.status, v_next);

  if v_next = 'out_for_delivery' then
    if v_order.order_type is distinct from 'delivery' then
      raise exception 'invalid_status_transition';
    end if;
    select exists (
      select 1 from public.restaurant_delivery_assignments a
      where a.order_id = v_order.id
        and a.status in ('assigned', 'picked_up', 'out_for_delivery')
    ) into v_assigned;
    if not v_assigned then
      raise exception 'delivery_assignment_required';
    end if;
  end if;

  if v_next = 'completed' and v_order.order_type = 'delivery' and v_order.delivery_status is distinct from 'delivered' then
    raise exception 'delivery_not_delivered';
  end if;

  update public.restaurant_orders
  set status = v_next
  where id = v_order.id
  returning * into v_order;

  if v_next = 'cancelled' then
    perform internal.restaurant_advance_fulfillment(v_order.id, 'preparing');
    update public.restaurant_orders
    set fulfillment_status = 'cancelled'
    where id = v_order.id
      and fulfillment_status not in ('delivered', 'cancelled');
  elsif v_next = 'preparing' then
    perform internal.restaurant_advance_fulfillment(v_order.id, 'preparing');
  elsif v_next = 'ready' then
    perform internal.restaurant_advance_fulfillment(v_order.id, 'preparing');
    if v_order.fulfillment_method is distinct from 'delivery' then
      perform internal.restaurant_advance_fulfillment(v_order.id, 'ready_for_pickup');
    end if;
  elsif v_next = 'out_for_delivery' then
    perform internal.restaurant_advance_fulfillment(v_order.id, 'out_for_delivery');
    update public.restaurant_orders
    set delivery_status = 'out_for_delivery'
    where id = v_order.id
      and delivery_status in ('assigned', 'picked_up');
  elsif v_next = 'completed' then
    perform internal.restaurant_advance_fulfillment(v_order.id, 'delivered');
  end if;

  perform internal.restaurant_kitchen_sync_delivery(v_order.id, v_order.status);
  if v_next = 'completed' then
    update public.restaurant_kitchen_tickets
    set status = 'completed',
        completed_at = coalesce(completed_at, now())
    where order_id = v_order.id
      and status in ('new', 'preparing', 'ready', 'served', 'out_for_delivery');
    perform internal.restaurant_kitchen_refresh_order(v_order.id);
  end if;

  select * into v_order from public.restaurant_orders where id = v_order.id;
  return v_order;
end;
$$;

create or replace function public.restaurant_delivery_transition(
  p_order_id uuid,
  p_status text,
  p_note text default null
)
returns public.restaurant_delivery_assignments
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_row public.restaurant_delivery_assignments;
  v_next text := nullif(btrim(coalesce(p_status, '')), '');
  v_from text;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  v_order := internal.restaurant_delivery_order_for_update(p_order_id);
  select * into v_row
  from public.restaurant_delivery_assignments
  where order_id = v_order.id
  order by assigned_at desc, id
  limit 1
  for update;
  if v_row.id is null then
    raise exception 'no_active_assignment';
  end if;
  v_from := v_row.status;
  if v_next is null or not (
    (v_from = 'assigned' and v_next in ('picked_up', 'failed', 'cancelled'))
    or (v_from = 'picked_up' and v_next in ('out_for_delivery', 'failed', 'returned'))
    or (v_from = 'out_for_delivery' and v_next in ('delivered', 'failed', 'returned'))
    or (v_from = 'failed' and v_next = 'returned')
  ) then
    raise exception 'invalid_delivery_transition';
  end if;

  update public.restaurant_delivery_assignments
  set status = v_next,
      note = coalesce(v_note, note),
      picked_up_at = case when v_next = 'picked_up' then now() else picked_up_at end,
      out_for_delivery_at = case when v_next = 'out_for_delivery' then now() else out_for_delivery_at end,
      delivered_at = case when v_next = 'delivered' then now() else delivered_at end,
      ended_at = case when v_next in ('delivered', 'failed', 'returned', 'cancelled') then now() else ended_at end
  where id = v_row.id
  returning * into v_row;

  update public.restaurant_orders
  set delivery_status = case when v_next = 'cancelled' then 'unassigned' else v_next end
  where id = v_order.id;

  if v_next = 'out_for_delivery' then
    perform internal.restaurant_advance_order_status(v_order.id, 'out_for_delivery');
    perform internal.restaurant_advance_fulfillment(v_order.id, 'out_for_delivery');
    perform internal.restaurant_kitchen_sync_delivery(v_order.id, 'out_for_delivery');
  elsif v_next = 'delivered' then
    perform internal.restaurant_advance_order_status(v_order.id, 'completed');
    perform internal.restaurant_advance_fulfillment(v_order.id, 'delivered');
    perform internal.restaurant_kitchen_sync_delivery(v_order.id, 'delivered');
  end if;

  insert into public.restaurant_delivery_events (
    company_id, order_id, assignment_id, driver_id, event_type, from_status, to_status, note, actor_id
  ) values (
    v_order.company_id, v_order.id, v_row.id, v_row.driver_id, 'status_changed', v_from, v_next, v_note, auth.uid()
  );
  perform internal.restaurant_audit(
    v_order.company_id, 'UPDATE', 'restaurant_delivery_assignments', v_row.id::text,
    jsonb_build_object('status', v_next)
  );
  return v_row;
end;
$$;

revoke all on function internal.restaurant_order_status_rank(text) from public, anon, authenticated;
revoke all on function internal.restaurant_fulfillment_rank(text) from public, anon, authenticated;
revoke all on function internal.restaurant_advance_order_status(uuid, text) from public, anon, authenticated;
revoke all on function internal.restaurant_advance_fulfillment(uuid, text) from public, anon, authenticated;
revoke all on function internal.restaurant_sync_execution(uuid) from public, anon, authenticated;
revoke all on function internal.restaurant_kitchen_refresh_order(uuid) from public, anon, authenticated;

revoke all on function public.restaurant_kitchen_queue(uuid) from public, anon;
revoke all on function public.restaurant_kitchen_transition(uuid, text) from public, anon;
revoke all on function public.restaurant_cashier_transition_status(uuid, text) from public, anon;
revoke all on function public.restaurant_delivery_transition(uuid, text, text) from public, anon;
grant execute on function public.restaurant_kitchen_queue(uuid) to authenticated, service_role;
grant execute on function public.restaurant_kitchen_transition(uuid, text) to authenticated, service_role;
grant execute on function public.restaurant_cashier_transition_status(uuid, text) to authenticated, service_role;
grant execute on function public.restaurant_delivery_transition(uuid, text, text) to authenticated, service_role;
