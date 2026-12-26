-- =============================================================================
-- 571 — Release a dine-in table after handoff and cash collection
-- =============================================================================
-- Completing a dine-in order and collecting cash left table_released_at empty,
-- so the table stayed occupied. The table is released only when the order is
-- completed and payment is already collected. Existing rows are not rewritten.
-- =============================================================================

create or replace function internal.restaurant_release_settled_table(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
begin
  select * into v_order from public.restaurant_orders where id = p_order_id for update;
  if v_order.id is null
     or v_order.order_type is distinct from 'dine_in'
     or v_order.table_id is null
     or v_order.table_released_at is not null
     or v_order.status is distinct from 'completed'
     or v_order.payment_status not in ('paid', 'partially_refunded', 'refunded') then
    return;
  end if;

  update public.restaurant_orders
  set table_released_at = now()
  where id = v_order.id
    and table_released_at is null;

  perform internal.restaurant_table_sync_occupancy(v_order.table_id);
end;
$$;

create or replace function public.restaurant_order_mark_cod_collected(p_order_id uuid)
returns public.restaurant_orders
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_order public.restaurant_orders;
begin
  v_company_id := internal.restaurant_assert_orders_access('manage');
  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and company_id = v_company_id
  for update;
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;
  if v_order.payment_status is distinct from 'cod_pending' then
    raise exception 'payment_not_cod_pending';
  end if;

  update public.restaurant_orders
  set payment_status = 'paid'
  where id = v_order.id
    and payment_status = 'cod_pending'
  returning * into v_order;

  perform internal.restaurant_release_settled_table(v_order.id);

  perform internal.restaurant_audit(
    v_company_id, 'UPDATE', 'restaurant_orders', v_order.id::text,
    jsonb_build_object('payment_status', 'paid', 'cod_collected', true)
  );
  select * into v_order from public.restaurant_orders where id = v_order.id;
  return v_order;
end;
$$;

create or replace function internal.restaurant_release_settled_table_trigger()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  perform internal.restaurant_release_settled_table(new.id);
  return new;
end;
$$;

drop trigger if exists restaurant_orders_release_settled_table on public.restaurant_orders;
create trigger restaurant_orders_release_settled_table
after update of status, payment_status on public.restaurant_orders
for each row
execute function internal.restaurant_release_settled_table_trigger();

revoke all on function internal.restaurant_release_settled_table(uuid) from public, anon, authenticated;
revoke all on function internal.restaurant_release_settled_table_trigger() from public, anon, authenticated;
revoke all on function public.restaurant_order_mark_cod_collected(uuid) from public, anon;
grant execute on function public.restaurant_order_mark_cod_collected(uuid) to authenticated, service_role;
