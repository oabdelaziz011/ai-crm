-- Proposed only. Do not apply without explicit approval.
-- Customer-selected pickup persists the exact branch on the cart.
-- Pickup confirmation does not require or assign a delivery zone.
-- Delivery confirmation still requires the existing resolved coverage zone.
-- A branch change abandons the previous open cart. It does not reprice that cart in place.

create or replace function internal.restaurant_social_assert_resolved_zone(
  p_context public.restaurant_social_order_contexts,
  p_cart public.restaurant_carts
)
returns void
language plpgsql
stable
security definer
set search_path = public, internal
as $$
begin
  if coalesce(p_context.branch_resolved, false) is not true
     or p_context.branch_id is null
     or p_cart.branch_id is distinct from p_context.branch_id then
    raise exception 'restaurant_branch_required';
  end if;

  if p_cart.fulfillment_method = 'pickup' then
    if p_cart.delivery_zone_id is not null then
      raise exception 'restaurant_summary_changed';
    end if;
    if not exists (
      select 1
      from public.branches b
      join public.restaurant_branch_settings bs
        on bs.branch_id = b.id
       and bs.company_id = b.company_id
      where b.id = p_cart.branch_id
        and b.company_id = p_cart.company_id
        and b.deleted_at is null
        and b.status = 'active'
        and bs.pickup_enabled = true
        and bs.accepting_orders = true
    ) then
      raise exception 'branch_forbidden';
    end if;
    if internal.restaurant_branch_schedule_status(p_cart.company_id, p_cart.branch_id, now()) <> 'open' then
      raise exception 'restaurant_closed';
    end if;
    return;
  end if;

  if p_cart.fulfillment_method is distinct from 'delivery' then
    raise exception 'restaurant_branch_required';
  end if;
  if p_context.fulfillment_zone_id is null then
    raise exception 'restaurant_branch_required';
  end if;
  if not exists (
    select 1
    from public.restaurant_delivery_zones z
    where z.id = p_context.fulfillment_zone_id
      and z.company_id = p_context.company_id
      and z.branch_id = p_cart.branch_id
      and z.is_active = true
  ) then
    raise exception 'restaurant_summary_changed';
  end if;
  if p_cart.delivery_zone_id is distinct from p_context.fulfillment_zone_id then
    raise exception 'restaurant_summary_changed';
  end if;
end;
$$;

create or replace function public.restaurant_social_select_pickup_branch(
  p_conversation_id uuid,
  p_branch_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_context public.restaurant_social_order_contexts;
  v_cart public.restaurant_carts;
begin
  if coalesce(auth.role(), '') <> 'service_role'
     and current_user not in ('postgres', 'supabase_admin') then
    raise exception 'restaurant_social_forbidden';
  end if;

  select * into v_context
  from public.restaurant_social_order_contexts
  where conversation_id = p_conversation_id
  for update;
  if v_context.conversation_id is null then
    raise exception 'conversation_forbidden';
  end if;

  if not exists (
    select 1
    from public.branches b
    join public.restaurant_branch_settings bs
      on bs.branch_id = b.id
     and bs.company_id = b.company_id
    where b.id = p_branch_id
      and b.company_id = v_context.company_id
      and b.deleted_at is null
      and b.status = 'active'
      and bs.pickup_enabled = true
      and bs.accepting_orders = true
  ) then
    raise exception 'branch_forbidden';
  end if;

  if internal.restaurant_branch_schedule_status(v_context.company_id, p_branch_id, now()) <> 'open' then
    raise exception 'restaurant_closed';
  end if;

  if v_context.cart_id is not null then
    select * into v_cart
    from public.restaurant_carts
    where id = v_context.cart_id
      and company_id = v_context.company_id
    for update;
    if v_cart.id is not null and v_cart.status = 'open' then
      perform internal.restaurant_cart_assert_open(v_cart);
      if v_cart.branch_id is distinct from p_branch_id then
        update public.restaurant_carts
        set status = 'abandoned',
            updated_at = now()
        where id = v_cart.id
          and status = 'open';
        v_context.cart_id := null;
      else
        perform set_config('restaurant.cart_customer_activity', 'on', true);
        update public.restaurant_carts
        set fulfillment_method = 'pickup',
            delivery_zone_id = null,
            delivery_address = null,
            updated_at = now()
        where id = v_cart.id
          and branch_id = p_branch_id
          and status = 'open';
      end if;
    end if;
  end if;

  update public.restaurant_social_order_contexts
  set branch_id = p_branch_id,
      branch_resolved = true,
      cart_id = v_context.cart_id,
      fulfillment_zone_id = null,
      summary_fingerprint = null,
      summary_payment_method = null,
      summary_presented_at = null,
      updated_at = now()
  where conversation_id = p_conversation_id;

  return jsonb_build_object(
    'success', true,
    'branchResolved', true,
    'branchId', p_branch_id,
    'cartId', v_context.cart_id,
    'zoneId', null,
    'customerChoosesBranch', true,
    'deliveryFee', 0
  );
end;
$$;

revoke all on function internal.restaurant_social_assert_resolved_zone(public.restaurant_social_order_contexts, public.restaurant_carts) from public, anon, authenticated;
revoke all on function public.restaurant_social_select_pickup_branch(uuid, uuid) from public, anon, authenticated;
grant execute on function public.restaurant_social_select_pickup_branch(uuid, uuid) to service_role;
