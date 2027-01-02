-- 626 - Keep a presented order summary when confirmation re-routes the same
-- covered point. A no-op delivery zone write must not clear the summary.
-- Coverage geometry, fees, and branch settings are unchanged.

create or replace function internal.restaurant_social_clear_summary()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cart_id uuid;
begin
  if tg_table_name = 'restaurant_carts' then
    if tg_op = 'UPDATE'
       and new.branch_id is not distinct from old.branch_id
       and new.fulfillment_method is not distinct from old.fulfillment_method
       and new.delivery_zone_id is not distinct from old.delivery_zone_id
       and new.delivery_address is not distinct from old.delivery_address
       and new.guest_contact is not distinct from old.guest_contact then
      return new;
    end if;
    v_cart_id := coalesce(new.id, old.id);
  else
    v_cart_id := coalesce(new.cart_id, old.cart_id);
  end if;
  update public.restaurant_social_order_contexts
  set summary_fingerprint = null,
      summary_payment_method = null,
      summary_presented_at = null,
      updated_at = now()
  where cart_id = v_cart_id
    and summary_fingerprint is not null;
  return coalesce(new, old);
end;
$$;

create or replace function internal.restaurant_social_replace_holding_cart(
  p_context public.restaurant_social_order_contexts,
  p_branch_id uuid,
  p_zone_id uuid,
  p_clear_delivery_zone boolean,
  p_latitude double precision,
  p_longitude double precision
)
returns uuid
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_old public.restaurant_carts;
  v_new public.restaurant_carts;
  v_item public.restaurant_cart_items;
  v_address jsonb;
  v_old_count integer;
  v_new_count integer;
  v_zone_id uuid;
begin
  if p_context.cart_id is null then
    return null;
  end if;

  select * into v_old
  from public.restaurant_carts
  where id = p_context.cart_id
    and company_id = p_context.company_id
  for update;

  if v_old.id is null then
    return null;
  end if;

  -- Confirmed or closed carts stay on their original branch. Detach them when
  -- the serving branch changes so the conversation can open a new cart.
  if v_old.status is distinct from 'open' then
    if v_old.branch_id is distinct from p_branch_id then
      return null;
    end if;
    return v_old.id;
  end if;

  if v_old.branch_id is not distinct from p_branch_id then
    v_zone_id := case when p_clear_delivery_zone then null else p_zone_id end;
    if v_old.delivery_zone_id is distinct from v_zone_id then
      update public.restaurant_carts
      set delivery_zone_id = v_zone_id,
          updated_at = now()
      where id = v_old.id
        and company_id = p_context.company_id
        and branch_id = p_branch_id
        and status = 'open';
    end if;
    return v_old.id;
  end if;

  perform internal.restaurant_social_as_service_role();

  v_new := public.restaurant_cart_create(
    p_branch_id,
    p_context.source_channel,
    p_context.session_key,
    coalesce(v_old.content_language, p_context.content_language)
  );

  update public.restaurant_carts
  set customer_id = v_old.customer_id,
      guest_contact = v_old.guest_contact,
      payment_method = v_old.payment_method,
      content_language = coalesce(v_old.content_language, content_language),
      updated_at = now()
  where id = v_new.id
    and company_id = p_context.company_id
    and branch_id = p_branch_id;

  for v_item in
    select *
    from public.restaurant_cart_items
    where cart_id = v_old.id
      and company_id = p_context.company_id
    order by sort_order, created_at, id
  loop
    perform public.restaurant_cart_add_item(
      v_new.id,
      v_item.product_id,
      v_item.quantity,
      v_item.variant_id,
      internal.restaurant_cart_item_modifier_ids(v_item.id, v_item.company_id),
      v_item.special_instructions,
      v_item.item_notes,
      p_context.session_key
    );
  end loop;

  select count(*)::integer into v_old_count
  from public.restaurant_cart_items
  where cart_id = v_old.id;
  select count(*)::integer into v_new_count
  from public.restaurant_cart_items
  where cart_id = v_new.id;
  if v_old_count is distinct from v_new_count then
    raise exception 'cart_forbidden';
  end if;

  if v_old.fulfillment_method = 'pickup' or (p_clear_delivery_zone and v_old.fulfillment_method is null) then
    if v_old.fulfillment_method = 'pickup' then
      perform public.restaurant_cart_set_fulfillment(
        v_new.id, 'pickup', null, null, p_context.session_key
      );
    end if;
  elsif v_old.fulfillment_method = 'delivery' or (not p_clear_delivery_zone and v_old.delivery_address is not null) then
    v_address := coalesce(v_old.delivery_address, '{}'::jsonb);
    if p_latitude is not null and p_longitude is not null then
      v_address := v_address || jsonb_build_object(
        'latitude', p_latitude::text,
        'longitude', p_longitude::text
      );
    end if;
    if v_old.fulfillment_method = 'delivery' then
      perform public.restaurant_cart_set_fulfillment(
        v_new.id, 'delivery', p_zone_id, v_address, p_context.session_key
      );
    end if;
  end if;

  update public.restaurant_carts
  set delivery_zone_id = case when p_clear_delivery_zone then null else p_zone_id end,
      updated_at = now()
  where id = v_new.id
    and company_id = p_context.company_id
    and branch_id = p_branch_id
    and status = 'open';

  perform public.restaurant_cart_price(v_new.id, p_context.session_key);

  update public.restaurant_carts
  set status = 'abandoned',
      updated_at = now()
  where id = v_old.id
    and company_id = p_context.company_id
    and branch_id = v_old.branch_id
    and status = 'open';

  return v_new.id;
end;
$$;

revoke all on function internal.restaurant_social_clear_summary() from public, anon, authenticated;
revoke all on function internal.restaurant_social_replace_holding_cart(public.restaurant_social_order_contexts, uuid, uuid, boolean, double precision, double precision) from public, anon, authenticated;
