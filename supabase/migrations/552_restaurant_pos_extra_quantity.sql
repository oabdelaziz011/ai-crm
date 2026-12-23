-- POS extras can be ordered more than once. Repeated modifier ids mean quantity.
-- Group min/max still count distinct extras, so Cheese x2 stays one extra type.

alter table public.restaurant_cart_item_modifiers
  add column if not exists quantity integer not null default 1;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'restaurant_cart_item_modifiers_quantity_check'
  ) then
    alter table public.restaurant_cart_item_modifiers
      add constraint restaurant_cart_item_modifiers_quantity_check
      check (quantity >= 1 and quantity <= 99);
  end if;
end;
$$;

create or replace function internal.restaurant_cart_item_modifier_ids(
  p_cart_item_id uuid,
  p_company_id uuid
)
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(expanded.modifier_id order by expanded.modifier_id, expanded.n), '{}'::uuid[])
  from (
    select cm.modifier_id, gs as n
    from public.restaurant_cart_item_modifiers cm
    cross join generate_series(1, cm.quantity) as gs
    where cm.cart_item_id = p_cart_item_id
      and cm.company_id = p_company_id
  ) expanded;
$$;

revoke all on function internal.restaurant_cart_item_modifier_ids(uuid, uuid) from public, anon;

create or replace function internal.restaurant_price_line(
  p_company_id uuid,
  p_branch_id uuid,
  p_product_id uuid,
  p_variant_id uuid,
  p_modifier_ids uuid[],
  p_quantity integer,
  p_currency text,
  p_cart_item_id uuid default null,
  p_special_instructions text default null,
  p_item_notes text default null,
  p_sort_order integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_product public.catalog_products;
  v_profile public.restaurant_item_profiles;
  v_version public.restaurant_menu_versions;
  v_override public.restaurant_branch_item_overrides;
  v_variant public.restaurant_variants;
  v_base numeric(12,2);
  v_delta numeric(12,2) := 0;
  v_mods numeric(12,2) := 0;
  v_unit numeric(12,2);
  v_line numeric(12,2);
  v_snapshot jsonb := '[]'::jsonb;
  v_variant_snapshot jsonb;
  v_ids uuid[] := coalesce(p_modifier_ids, '{}'::uuid[]);
  v_currency text := upper(btrim(coalesce(p_currency, '')));
begin
  if p_quantity is null or p_quantity <= 0 or p_quantity > 99 then
    raise exception 'invalid_quantity';
  end if;
  if v_currency !~ '^[A-Z]{3}$' then
    raise exception 'invalid_currency';
  end if;

  select * into v_product
  from public.catalog_products p
  where p.id = p_product_id
    and p.company_id = p_company_id;

  if v_product.id is null or v_product.product_type is distinct from 'restaurant_menu' then
    raise exception 'not_restaurant_menu';
  end if;
  if v_product.deleted_at is not null or v_product.is_active is not true then
    raise exception 'item_unavailable';
  end if;
  if upper(btrim(v_product.currency)) <> v_currency then
    raise exception 'currency_mismatch';
  end if;

  select * into v_profile
  from public.restaurant_item_profiles
  where product_id = p_product_id
    and company_id = p_company_id;
  if v_profile.product_id is null or v_profile.is_published is not true then
    raise exception 'item_not_published';
  end if;

  select * into v_version
  from public.restaurant_menu_versions
  where id = v_profile.menu_version_id
    and company_id = p_company_id;
  if v_version.id is null or v_version.status is distinct from 'published' then
    raise exception 'menu_not_published';
  end if;

  select * into v_override
  from public.restaurant_branch_item_overrides
  where branch_id = p_branch_id
    and product_id = p_product_id
    and company_id = p_company_id;
  if v_override.product_id is not null
     and (v_override.is_available is not true or v_override.is_listed is not true) then
    raise exception 'item_unavailable_at_branch';
  end if;

  v_base := round(coalesce(v_override.price_override, v_product.base_price), 2);
  if v_base < 0 then
    raise exception 'invalid_price';
  end if;

  if p_variant_id is not null then
    select v.* into v_variant
    from public.restaurant_variants v
    join public.restaurant_variant_groups g
      on g.id = v.group_id
     and g.company_id = p_company_id
     and g.product_id = p_product_id
    where v.id = p_variant_id
      and v.company_id = p_company_id;
    if v_variant.id is null then
      raise exception 'variant_forbidden';
    end if;
    if v_variant.is_available is not true then
      raise exception 'variant_unavailable';
    end if;
    if exists (
      select 1
      from public.restaurant_branch_variant_overrides o
      where o.branch_id = p_branch_id
        and o.variant_id = v_variant.id
        and o.company_id = p_company_id
        and o.is_available is not true
    ) then
      raise exception 'variant_unavailable';
    end if;
    v_delta := round(v_variant.price_delta, 2);
    v_variant_snapshot := jsonb_build_object(
      'id', v_variant.id,
      'name', v_variant.name,
      'price_delta', v_delta
    );
  end if;

  if exists (
    select 1
    from public.restaurant_variant_groups g
    where g.company_id = p_company_id
      and g.product_id = p_product_id
      and (g.required or g.min_select > 0)
      and not exists (
        select 1
        from public.restaurant_variants v
        where v.id = p_variant_id
          and v.group_id = g.id
          and v.company_id = p_company_id
      )
  ) then
    if p_variant_id is null then
      raise exception 'variant_required';
    end if;
    raise exception 'variant_selection_invalid';
  end if;

  if p_variant_id is not null and exists (
    select 1
    from public.restaurant_variants v
    join public.restaurant_variant_groups g on g.id = v.group_id
    where v.id = p_variant_id
      and v.company_id = p_company_id
      and g.company_id = p_company_id
      and g.product_id = p_product_id
      and (1 > g.max_select or 1 < g.min_select)
  ) then
    raise exception 'variant_selection_invalid';
  end if;

  if exists (
    select 1 from unnest(v_ids) as modifier_id where modifier_id is null
  ) then
    raise exception 'modifier_forbidden';
  end if;

  if exists (
    select 1
    from unnest(v_ids) as modifier_id
    group by modifier_id
    having count(*) > 99
  ) then
    raise exception 'invalid_quantity';
  end if;

  if coalesce(array_length(v_ids, 1), 0) > 0 then
    if (
      select count(distinct m.id)
      from public.restaurant_modifiers m
      join public.restaurant_modifier_groups g on g.id = m.group_id
      where m.id = any (v_ids)
        and m.company_id = p_company_id
        and g.company_id = p_company_id
        and g.product_id = p_product_id
    ) <> (
      select count(distinct modifier_id) from unnest(v_ids) as modifier_id
    ) then
      raise exception 'modifier_forbidden';
    end if;

    if exists (
      select 1
      from public.restaurant_modifiers m
      where m.id = any (v_ids)
        and m.company_id = p_company_id
        and (
          m.is_available is not true
          or exists (
            select 1
            from public.restaurant_branch_modifier_overrides o
            where o.branch_id = p_branch_id
              and o.modifier_id = m.id
              and o.company_id = p_company_id
              and o.is_available is not true
          )
        )
    ) then
      raise exception 'modifier_unavailable';
    end if;
  end if;

  if exists (
    select 1
    from public.restaurant_modifier_groups g
    left join (
      select m.group_id, count(distinct m.id)::integer as selected_count
      from public.restaurant_modifiers m
      where m.id = any (v_ids)
        and m.company_id = p_company_id
      group by m.group_id
    ) selected on selected.group_id = g.id
    where g.company_id = p_company_id
      and g.product_id = p_product_id
      and (
        coalesce(selected.selected_count, 0) < g.min_select
        or coalesce(selected.selected_count, 0) > g.max_select
      )
  ) then
    raise exception 'modifier_selection_invalid';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', m.id,
           'name', case
             when qty.quantity > 1 then m.name || ' ×' || qty.quantity::text
             else m.name
           end,
           'price', round(m.price, 2),
           'quantity', qty.quantity,
           'line_total', round(m.price * qty.quantity, 2)
         ) order by g.sort_order, m.sort_order, m.name), '[]'::jsonb),
         coalesce(round(sum(m.price * qty.quantity), 2), 0)
    into v_snapshot, v_mods
  from public.restaurant_modifiers m
  join public.restaurant_modifier_groups g on g.id = m.group_id
  join (
    select modifier_id, count(*)::integer as quantity
    from unnest(v_ids) as modifier_id
    group by modifier_id
  ) qty on qty.modifier_id = m.id
  where m.company_id = p_company_id
    and g.company_id = p_company_id
    and g.product_id = p_product_id;

  v_unit := round(v_base + v_delta + coalesce(v_mods, 0), 2);
  if v_unit < 0 then
    raise exception 'invalid_price';
  end if;
  v_line := round(v_unit * p_quantity, 2);

  return jsonb_build_object(
    'cart_item_id', p_cart_item_id,
    'product_id', p_product_id,
    'product_name', v_product.name,
    'product_description', nullif(btrim(v_product.description), ''),
    'quantity', p_quantity,
    'base_price', v_base,
    'variant_delta', v_delta,
    'modifiers_total', coalesce(v_mods, 0),
    'unit_price', v_unit,
    'line_subtotal', v_line,
    'currency', v_currency,
    'variant_snapshot', coalesce(v_variant_snapshot, 'null'::jsonb),
    'modifiers_snapshot', coalesce(v_snapshot, '[]'::jsonb),
    'special_instructions', nullif(btrim(coalesce(p_special_instructions, '')), ''),
    'item_notes', nullif(btrim(coalesce(p_item_notes, '')), ''),
    'sort_order', coalesce(p_sort_order, 0)
  );
end;
$$;

create or replace function internal.restaurant_cart_price_breakdown(p_cart public.restaurant_carts)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_item public.restaurant_cart_items;
  v_modifier_ids uuid[];
  v_line jsonb;
  v_items jsonb := '[]'::jsonb;
  v_subtotal numeric(14,2) := 0;
  v_delivery numeric(12,2) := 0;
  v_tax numeric(12,2) := 0;
  v_total numeric(14,2) := 0;
  v_tax_mode text;
  v_tax_percent numeric(6,3) := 0;
begin
  if p_cart.fulfillment_method = 'delivery' then
    if not exists (
      select 1
      from public.restaurant_branch_settings bs
      where bs.branch_id = p_cart.branch_id
        and bs.company_id = p_cart.company_id
        and bs.delivery_enabled = true
    ) then
      raise exception 'delivery_disabled';
    end if;
    if p_cart.delivery_zone_id is null then
      raise exception 'delivery_zone_required';
    end if;
    select z.delivery_fee into v_delivery
    from public.restaurant_delivery_zones z
    where z.id = p_cart.delivery_zone_id
      and z.company_id = p_cart.company_id
      and z.branch_id = p_cart.branch_id
      and z.is_active = true;
    if not found then
      raise exception 'delivery_zone_inactive';
    end if;
  elsif p_cart.fulfillment_method = 'pickup' then
    if not exists (
      select 1
      from public.restaurant_branch_settings bs
      where bs.branch_id = p_cart.branch_id
        and bs.company_id = p_cart.company_id
        and bs.pickup_enabled = true
    ) then
      raise exception 'pickup_disabled';
    end if;
    v_delivery := 0;
  else
    v_delivery := 0;
  end if;

  select s.tax_mode, coalesce(s.tax_percent, 0)
    into v_tax_mode, v_tax_percent
  from public.restaurant_settings s
  where s.company_id = p_cart.company_id;
  v_tax_percent := coalesce(v_tax_percent, 0);

  for v_item in
    select i.*
    from public.restaurant_cart_items i
    where i.cart_id = p_cart.id
      and i.company_id = p_cart.company_id
    order by i.sort_order, i.created_at, i.id
  loop
    v_modifier_ids := internal.restaurant_cart_item_modifier_ids(v_item.id, p_cart.company_id);

    v_line := internal.restaurant_price_line(
      p_cart.company_id,
      p_cart.branch_id,
      v_item.product_id,
      v_item.variant_id,
      v_modifier_ids,
      v_item.quantity,
      btrim(p_cart.currency),
      v_item.id,
      v_item.special_instructions,
      v_item.item_notes,
      v_item.sort_order
    );
    v_items := v_items || jsonb_build_array(v_line);
    v_subtotal := v_subtotal + (v_line->>'line_subtotal')::numeric;
  end loop;

  v_subtotal := round(v_subtotal, 2);

  if v_tax_mode is null or v_tax_percent = 0 then
    v_tax := 0;
    v_total := round(v_subtotal + v_delivery, 2);
  elsif v_tax_mode = 'inclusive' then
    v_tax := round(v_subtotal - (v_subtotal / (1 + (v_tax_percent / 100))), 2);
    v_total := round(v_subtotal + v_delivery, 2);
  elsif v_tax_mode = 'exclusive' then
    v_tax := round(v_subtotal * v_tax_percent / 100, 2);
    v_total := round(v_subtotal + v_delivery + v_tax, 2);
  else
    v_tax := 0;
    v_total := round(v_subtotal + v_delivery, 2);
  end if;

  return jsonb_build_object(
    'currency', btrim(p_cart.currency),
    'items', v_items,
    'subtotal', v_subtotal,
    'delivery_fee', v_delivery,
    'tax_mode', v_tax_mode,
    'tax_percent', v_tax_percent,
    'tax_amount', v_tax,
    'total', v_total
  );
end;
$$;

create or replace function public.restaurant_cart_get(
  p_cart_id uuid,
  p_session_key text
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
begin
  v_cart := internal.restaurant_cart_load(p_cart_id, p_session_key, false, 'view');
  return jsonb_build_object(
    'cart', to_jsonb(v_cart),
    'items', coalesce((
      select jsonb_agg(
        to_jsonb(i) || jsonb_build_object(
          'modifier_ids', to_jsonb(internal.restaurant_cart_item_modifier_ids(i.id, i.company_id))
        )
        order by i.sort_order, i.created_at, i.id
      )
      from public.restaurant_cart_items i
      where i.cart_id = v_cart.id
        and i.company_id = v_cart.company_id
    ), '[]'::jsonb)
  );
end;
$$;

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
begin
  v_cart := internal.restaurant_cart_assert_open(
    internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate')
  );

  perform internal.restaurant_price_line(
    v_cart.company_id,
    v_cart.branch_id,
    p_product_id,
    p_variant_id,
    coalesce(p_modifier_ids, '{}'::uuid[]),
    p_quantity,
    btrim(v_cart.currency)
  );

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
    nullif(btrim(coalesce(p_special_instructions, '')), ''),
    nullif(btrim(coalesce(p_item_notes, '')), ''),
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

create or replace function public.restaurant_cart_update_item(
  p_cart_id uuid,
  p_item_id uuid,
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
begin
  v_cart := internal.restaurant_cart_assert_open(
    internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate')
  );

  select * into v_item
  from public.restaurant_cart_items
  where id = p_item_id
    and cart_id = v_cart.id
    and company_id = v_cart.company_id
  for update;
  if v_item.id is null then
    raise exception 'item_not_found';
  end if;

  perform internal.restaurant_price_line(
    v_cart.company_id,
    v_cart.branch_id,
    v_item.product_id,
    p_variant_id,
    coalesce(p_modifier_ids, '{}'::uuid[]),
    p_quantity,
    btrim(v_cart.currency),
    v_item.id,
    p_special_instructions,
    p_item_notes,
    v_item.sort_order
  );

  update public.restaurant_cart_items
  set quantity = p_quantity,
      variant_id = p_variant_id,
      special_instructions = nullif(btrim(coalesce(p_special_instructions, '')), ''),
      item_notes = nullif(btrim(coalesce(p_item_notes, '')), '')
  where id = v_item.id
  returning * into v_item;

  delete from public.restaurant_cart_item_modifiers
  where cart_item_id = v_item.id;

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

revoke all on function internal.restaurant_price_line(uuid, uuid, uuid, uuid, uuid[], integer, text, uuid, text, text, integer) from public, anon;
revoke all on function internal.restaurant_cart_price_breakdown(public.restaurant_carts) from public, anon;

grant execute on function public.restaurant_cart_get(uuid, text) to authenticated, service_role;
grant execute on function public.restaurant_cart_add_item(uuid, uuid, integer, uuid, uuid[], text, text, text) to authenticated, service_role;
grant execute on function public.restaurant_cart_update_item(uuid, uuid, integer, uuid, uuid[], text, text, text) to authenticated, service_role;
