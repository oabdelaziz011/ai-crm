-- =============================================================================
-- 637 — Adding the same cart line increases quantity instead of repeating it
-- =============================================================================
-- Same published dish, size, extras, and notes stay one line. A different size
-- or add-on set stays a separate line.

create or replace function public.restaurant_cart_add_item(
  p_cart_id uuid,
  p_product_id uuid,
  p_quantity integer,
  p_variant_id uuid,
  p_modifier_ids uuid[],
  p_special_instructions text,
  p_item_notes text,
  p_session_key text
)
returns public.restaurant_cart_items
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_item public.restaurant_cart_items;
  v_sort integer;
  v_notes text := nullif(btrim(coalesce(p_special_instructions, '')), '');
  v_item_notes text := nullif(btrim(coalesce(p_item_notes, '')), '');
  v_match_ids uuid[];
  v_merged_quantity integer;
begin
  v_cart := internal.restaurant_cart_assert_open(
    internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate')
  );

  p_product_id := coalesce(internal.restaurant_menu_current_published_product_id(p_product_id), p_product_id);
  if p_variant_id is not null then
    p_variant_id := coalesce(internal.restaurant_menu_current_published_variant_id(p_variant_id), p_variant_id);
  end if;
  p_modifier_ids := internal.restaurant_menu_current_published_modifier_ids(p_modifier_ids);

  perform internal.restaurant_price_line(
    v_cart.company_id,
    v_cart.branch_id,
    p_product_id,
    p_variant_id,
    coalesce(p_modifier_ids, '{}'::uuid[]),
    p_quantity,
    btrim(v_cart.currency)
  );

  select coalesce(array_agg(candidate.id order by candidate.sort_order, candidate.id), '{}'::uuid[])
    into v_match_ids
  from public.restaurant_cart_items candidate
  where candidate.cart_id = v_cart.id
    and candidate.company_id = v_cart.company_id
    and candidate.product_id = p_product_id
    and candidate.variant_id is not distinct from p_variant_id
    and candidate.special_instructions is not distinct from v_notes
    and candidate.item_notes is not distinct from v_item_notes
    and not exists (
      select 1
      from (
        select modifier_id, count(*)::integer as quantity
        from unnest(coalesce(p_modifier_ids, '{}'::uuid[])) as modifier_id
        group by modifier_id
      ) requested
      full join (
        select modifier_id, quantity
        from public.restaurant_cart_item_modifiers
        where cart_item_id = candidate.id
      ) existing
        on existing.modifier_id = requested.modifier_id
      where requested.modifier_id is null
         or existing.modifier_id is null
         or requested.quantity is distinct from existing.quantity
    );

  if coalesce(array_length(v_match_ids, 1), 0) > 0 then
    select coalesce(sum(quantity), 0) + p_quantity
      into v_merged_quantity
    from public.restaurant_cart_items
    where id = any(v_match_ids);

    if v_merged_quantity > 99 then
      raise exception 'invalid_quantity';
    end if;

    update public.restaurant_cart_items
    set quantity = v_merged_quantity
    where id = v_match_ids[1]
    returning * into v_item;

    delete from public.restaurant_cart_items
    where id = any(v_match_ids[2:array_length(v_match_ids, 1)]);

    update public.restaurant_carts
    set last_priced_at = null,
        last_pricing_breakdown = null
    where id = v_cart.id;

    return v_item;
  end if;

  select coalesce(max(sort_order), 0) + 1 into v_sort
  from public.restaurant_cart_items
  where cart_id = v_cart.id;

  insert into public.restaurant_cart_items (
    cart_id, company_id, product_id, quantity, variant_id,
    special_instructions, item_notes, sort_order
  ) values (
    v_cart.id,
    v_cart.company_id,
    p_product_id,
    p_quantity,
    p_variant_id,
    v_notes,
    v_item_notes,
    v_sort
  )
  returning * into v_item;

  insert into public.restaurant_cart_item_modifiers (cart_item_id, modifier_id, company_id, quantity)
  select v_item.id, counted.modifier_id, v_cart.company_id, counted.quantity
  from (
    select modifier_id, count(*)::integer as quantity
    from unnest(coalesce(p_modifier_ids, '{}'::uuid[])) as modifier_id
    group by modifier_id
  ) counted;

  update public.restaurant_carts
  set last_priced_at = null,
      last_pricing_breakdown = null
  where id = v_cart.id;

  return v_item;
end;
$$;

revoke all on function public.restaurant_cart_add_item(uuid, uuid, integer, uuid, uuid[], text, text, text) from public, anon;
grant execute on function public.restaurant_cart_add_item(uuid, uuid, integer, uuid, uuid[], text, text, text) to authenticated, service_role;
