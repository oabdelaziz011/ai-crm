-- Phase 7: POS cashiers and delivery staff can read the branch data their
-- screens need without restaurant.orders.view.

create or replace function public.restaurant_delivery_zone_list(p_branch_id uuid)
returns setof public.restaurant_delivery_zones
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
begin
  select b.company_id into v_company_id
  from public.branches b
  where b.id = p_branch_id
    and b.deleted_at is null;

  if v_company_id is null then
    raise exception 'branch_not_found';
  end if;

  if auth.role() is distinct from 'service_role'
     and not internal.super_admin_cross_company() then
    if v_company_id is distinct from internal.current_company_id() then
      raise exception 'branch_forbidden';
    end if;
    if not (
      internal.company_has_permission(v_company_id, 'restaurant.orders.view')
      or internal.company_has_permission(v_company_id, 'restaurant.orders.manage')
      or internal.company_has_permission(v_company_id, 'restaurant.pos.manage')
      or internal.company_has_permission(v_company_id, 'restaurant.drivers.view')
      or internal.company_has_permission(v_company_id, 'restaurant.drivers.manage')
      or internal.company_has_permission(v_company_id, 'restaurant.delivery.assign')
    ) then
      raise exception 'restaurant_orders_forbidden';
    end if;
    if not internal.restaurant_branch_in_scope(p_branch_id)
       and not internal.company_has_permission(v_company_id, 'restaurant.orders.manage')
       and not internal.company_has_permission(v_company_id, 'restaurant.drivers.manage') then
      raise exception 'branch_forbidden';
    end if;
  end if;

  return query
  select z.*
  from public.restaurant_delivery_zones z
  where z.company_id = v_company_id
    and z.branch_id = p_branch_id
  order by z.sort_order, z.name;
end;
$$;

create or replace function public.restaurant_delivery_queue(
  p_branch_id uuid,
  p_limit integer default 100
)
returns setof public.restaurant_orders
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 100);
begin
  select b.company_id into v_company_id
  from public.branches b
  where b.id = p_branch_id
    and b.deleted_at is null;

  if v_company_id is null then
    raise exception 'branch_not_found';
  end if;

  if auth.role() is distinct from 'service_role'
     and not internal.super_admin_cross_company() then
    if v_company_id is distinct from internal.current_company_id() then
      raise exception 'branch_forbidden';
    end if;
    if not (
      internal.company_has_permission(v_company_id, 'restaurant.drivers.view')
      or internal.company_has_permission(v_company_id, 'restaurant.drivers.manage')
      or internal.company_has_permission(v_company_id, 'restaurant.delivery.assign')
      or internal.company_has_permission(v_company_id, 'restaurant.orders.view')
      or internal.company_has_permission(v_company_id, 'restaurant.orders.manage')
    ) then
      raise exception 'restaurant_delivery_forbidden';
    end if;
    if not internal.restaurant_branch_in_scope(p_branch_id)
       and not internal.company_has_permission(v_company_id, 'restaurant.orders.manage')
       and not internal.company_has_permission(v_company_id, 'restaurant.drivers.manage')
       and not internal.company_has_permission(v_company_id, 'restaurant.delivery.assign') then
      raise exception 'branch_forbidden';
    end if;
  end if;

  return query
  select o.*
  from public.restaurant_orders o
  where o.company_id = v_company_id
    and o.branch_id = p_branch_id
    and o.order_type = 'delivery'
    and o.status is distinct from 'cancelled'
    and o.delivery_status is distinct from 'delivered'
  order by o.created_at desc
  limit v_limit;
end;
$$;

create or replace function public.restaurant_delivery_strategy_get(p_branch_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_strategy text;
begin
  select b.company_id into v_company_id
  from public.branches b
  where b.id = p_branch_id
    and b.deleted_at is null;

  if v_company_id is null then
    raise exception 'branch_not_found';
  end if;

  if auth.role() is distinct from 'service_role'
     and not internal.super_admin_cross_company() then
    if v_company_id is distinct from internal.current_company_id() then
      raise exception 'branch_forbidden';
    end if;
    if not (
      internal.company_has_permission(v_company_id, 'restaurant.drivers.view')
      or internal.company_has_permission(v_company_id, 'restaurant.drivers.manage')
      or internal.company_has_permission(v_company_id, 'restaurant.delivery.assign')
      or internal.company_has_permission(v_company_id, 'restaurant.settings.view')
      or internal.company_has_permission(v_company_id, 'restaurant.settings.manage')
    ) then
      raise exception 'restaurant_delivery_forbidden';
    end if;
    if not internal.restaurant_branch_in_scope(p_branch_id)
       and not internal.restaurant_can_access_branch(p_branch_id)
       and not internal.company_has_permission(v_company_id, 'restaurant.drivers.manage')
       and not internal.company_has_permission(v_company_id, 'restaurant.delivery.assign')
       and not internal.company_has_permission(v_company_id, 'restaurant.settings.manage') then
      raise exception 'branch_forbidden';
    end if;
  end if;

  select bs.assignment_strategy into v_strategy
  from public.restaurant_branch_settings bs
  where bs.branch_id = p_branch_id
    and bs.company_id = v_company_id;

  return coalesce(v_strategy, 'manual');
end;
$$;

comment on function public.restaurant_delivery_zone_list(uuid) is
  'Delivery zones for a branch. Readable by order, POS, and delivery staff in branch scope.';
comment on function public.restaurant_delivery_queue(uuid, integer) is
  'Open delivery orders for driver assignment. Does not return dine-in or takeaway orders.';
comment on function public.restaurant_delivery_strategy_get(uuid) is
  'Branch delivery assignment strategy for driver and delivery staff.';

revoke all on function public.restaurant_delivery_zone_list(uuid) from public, anon;
revoke all on function public.restaurant_delivery_queue(uuid, integer) from public, anon;
revoke all on function public.restaurant_delivery_strategy_get(uuid) from public, anon;
grant execute on function public.restaurant_delivery_zone_list(uuid) to authenticated, service_role;
grant execute on function public.restaurant_delivery_queue(uuid, integer) to authenticated, service_role;
grant execute on function public.restaurant_delivery_strategy_get(uuid) to authenticated, service_role;
