-- =============================================================================
-- 544 — Kitchen served status is dine-in only (Phase 7)
-- =============================================================================
-- Takeaway and delivery tickets go from ready to completed. Served is reserved
-- for dine-in. Kitchen status stays independent of payment and delivery.
-- =============================================================================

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
  v_order_type text;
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
  perform 1 from public.restaurant_orders where id = v_ticket.order_id for update;
  select * into v_ticket from public.restaurant_kitchen_tickets where id = p_ticket_id for update;
  select o.order_type into v_order_type
  from public.restaurant_orders o
  where o.id = v_ticket.order_id;

  if v_next = 'served' and v_order_type is distinct from 'dine_in' then
    raise exception 'invalid_kitchen_transition';
  end if;

  if v_next is null or not (
    (v_ticket.status = 'new' and v_next = 'preparing')
    or (v_ticket.status = 'preparing' and v_next = 'ready')
    or (v_ticket.status = 'ready' and v_next in ('served', 'completed'))
    or (v_ticket.status = 'served' and v_next = 'completed')
  ) then
    raise exception 'invalid_kitchen_transition';
  end if;

  update public.restaurant_kitchen_tickets
  set status = v_next,
      started_at = case when v_next = 'preparing' then now() else started_at end,
      ready_at = case when v_next = 'ready' then now() else ready_at end,
      served_at = case when v_next = 'served' then now() else served_at end,
      completed_at = case when v_next = 'completed' then now() else completed_at end
  where id = v_ticket.id
  returning * into v_ticket;

  perform internal.restaurant_kitchen_refresh_order(v_ticket.order_id);
  perform internal.restaurant_audit(
    v_ticket.company_id, 'UPDATE', 'restaurant_kitchen_tickets', v_ticket.id::text,
    jsonb_build_object('status', v_next)
  );
  return v_ticket;
end;
$$;

revoke all on function public.restaurant_kitchen_transition(uuid, text) from public, anon;
grant execute on function public.restaurant_kitchen_transition(uuid, text) to authenticated, service_role;
