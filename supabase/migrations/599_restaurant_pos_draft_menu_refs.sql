-- =============================================================================
-- 599 — Keep POS draft item names after the menu is published again
-- =============================================================================
-- Publishing clones menu items, so open carts still hold the previous product
-- ids. POS then shows those ids instead of the item name.

create or replace function internal.restaurant_menu_current_published_product_id(p_product_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_status text;
  v_id uuid := p_product_id;
  v_next uuid;
  v_name text;
  v_category uuid;
  v_sort integer;
  v_hops integer := 0;
  v_live uuid;
begin
  if p_product_id is null then
    return null;
  end if;

  select p.company_id, v.status, c.name, c.category_id, p.sort_order
    into v_company_id, v_status, v_name, v_category, v_sort
  from public.restaurant_item_profiles p
  join public.restaurant_menu_versions v on v.id = p.menu_version_id
  join public.catalog_products c on c.id = p.product_id
  where p.product_id = p_product_id;

  if v_company_id is null then
    return null;
  end if;
  if v_status = 'published' then
    return p_product_id;
  end if;
  if v_status in ('draft', 'review') then
    return internal.restaurant_menu_live_product_id(p_product_id);
  end if;

  loop
    v_hops := v_hops + 1;
    exit when v_hops > 40;

    select c.id into v_next
    from public.catalog_products c
    join public.restaurant_item_profiles p on p.product_id = c.id
    join public.restaurant_menu_versions v on v.id = p.menu_version_id
    where c.company_id = v_company_id
      and c.deleted_at is null
      and c.metadata->>'restaurant_menu_cloned_from' = v_id::text
    order by
      case v.status when 'published' then 0 when 'draft' then 1 when 'review' then 2 else 3 end,
      v.version_number desc
    limit 1;

    exit when v_next is null;
    v_id := v_next;

    select v.status into v_status
    from public.restaurant_item_profiles p
    join public.restaurant_menu_versions v on v.id = p.menu_version_id
    where p.product_id = v_id;

    if v_status = 'published' then
      return v_id;
    end if;
    if v_status in ('draft', 'review') then
      return internal.restaurant_menu_live_product_id(v_id);
    end if;
  end loop;

  select c.id into v_live
  from public.restaurant_item_profiles p
  join public.restaurant_menu_versions v
    on v.id = p.menu_version_id
   and v.company_id = p.company_id
   and v.status = 'published'
  join public.catalog_products c on c.id = p.product_id
  where p.company_id = v_company_id
    and c.deleted_at is null
    and c.name = v_name
    and c.category_id is not distinct from v_category
    and p.sort_order = v_sort
    and p.is_published = true
  order by c.created_at
  limit 1;
  if v_live is not null then
    return v_live;
  end if;

  if (
    select count(*)
    from public.restaurant_item_profiles p
    join public.restaurant_menu_versions v
      on v.id = p.menu_version_id
     and v.company_id = p.company_id
     and v.status = 'published'
    join public.catalog_products c on c.id = p.product_id
    where p.company_id = v_company_id
      and c.deleted_at is null
      and c.name = v_name
      and p.is_published = true
  ) = 1 then
    select c.id into v_live
    from public.restaurant_item_profiles p
    join public.restaurant_menu_versions v
      on v.id = p.menu_version_id
     and v.company_id = p.company_id
     and v.status = 'published'
    join public.catalog_products c on c.id = p.product_id
    where p.company_id = v_company_id
      and c.deleted_at is null
      and c.name = v_name
      and p.is_published = true
    limit 1;
  end if;

  return v_live;
end;
$$;

create or replace function internal.restaurant_menu_current_published_variant_id(p_variant_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_product_id uuid;
  v_live_product uuid;
  v_name text;
  v_group text;
  v_live uuid;
begin
  if p_variant_id is null then
    return null;
  end if;

  select v.company_id, g.product_id, v.name, g.name
    into v_company_id, v_product_id, v_name, v_group
  from public.restaurant_variants v
  join public.restaurant_variant_groups g on g.id = v.group_id
  where v.id = p_variant_id;

  if v_product_id is null then
    return null;
  end if;

  v_live_product := internal.restaurant_menu_current_published_product_id(v_product_id);
  if v_live_product is null then
    return p_variant_id;
  end if;
  if v_live_product = v_product_id then
    return p_variant_id;
  end if;

  select live.id into v_live
  from public.restaurant_variants live
  join public.restaurant_variant_groups live_group on live_group.id = live.group_id
  where live.company_id = v_company_id
    and live_group.company_id = v_company_id
    and live_group.product_id = v_live_product
    and live.name = v_name
    and live_group.name = v_group
  order by live.sort_order
  limit 1;

  return coalesce(v_live, p_variant_id);
end;
$$;

create or replace function internal.restaurant_menu_current_published_modifier_id(p_modifier_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_product_id uuid;
  v_live_product uuid;
  v_name text;
  v_group text;
  v_live uuid;
begin
  if p_modifier_id is null then
    return null;
  end if;

  select m.company_id, g.product_id, m.name, g.name
    into v_company_id, v_product_id, v_name, v_group
  from public.restaurant_modifiers m
  join public.restaurant_modifier_groups g on g.id = m.group_id
  where m.id = p_modifier_id;

  if v_product_id is null then
    return null;
  end if;

  v_live_product := internal.restaurant_menu_current_published_product_id(v_product_id);
  if v_live_product is null or v_live_product = v_product_id then
    return p_modifier_id;
  end if;

  select live.id into v_live
  from public.restaurant_modifiers live
  join public.restaurant_modifier_groups live_group on live_group.id = live.group_id
  where live.company_id = v_company_id
    and live_group.company_id = v_company_id
    and live_group.product_id = v_live_product
    and live.name = v_name
    and live_group.name = v_group
  order by live.sort_order
  limit 1;

  return coalesce(v_live, p_modifier_id);
end;
$$;

create or replace function internal.restaurant_menu_current_published_modifier_ids(p_modifier_ids uuid[])
returns uuid[]
language sql
stable
security definer
set search_path = public, internal
as $$
  select coalesce(array_agg(mapped.modifier_id order by mapped.ord), '{}'::uuid[])
  from (
    select
      coalesce(internal.restaurant_menu_current_published_modifier_id(src.modifier_id), src.modifier_id) as modifier_id,
      src.ord
    from unnest(coalesce(p_modifier_ids, '{}'::uuid[])) with ordinality as src(modifier_id, ord)
  ) mapped;
$$;

create or replace function internal.restaurant_cart_item_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company_id uuid;
begin
  select c.company_id into v_company_id
  from public.restaurant_carts c
  where c.id = new.cart_id;
  if v_company_id is null then
    raise exception 'cart_not_found';
  end if;
  if tg_op = 'UPDATE' and (
    new.cart_id is distinct from old.cart_id
    or new.company_id is distinct from old.company_id
    or (
      new.product_id is distinct from old.product_id
      and current_setting('internal.restaurant_cart_remap', true) is distinct from '1'
    )
  ) then
    raise exception 'cart_item_identity_immutable';
  end if;
  new.company_id := v_company_id;
  return new;
end;
$$;

create or replace function internal.restaurant_menu_remap_cart(p_cart_id uuid)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_item public.restaurant_cart_items;
  v_product uuid;
  v_variant uuid;
  v_modifier_ids uuid[];
  v_modifier_qtys integer[];
begin
  if p_cart_id is null then
    return;
  end if;

  perform set_config('internal.restaurant_cart_remap', '1', true);

  for v_item in
    select i.*
    from public.restaurant_cart_items i
    join public.restaurant_carts c on c.id = i.cart_id
    where i.cart_id = p_cart_id
      and c.status = 'open'
  loop
    v_product := coalesce(
      internal.restaurant_menu_current_published_product_id(v_item.product_id),
      v_item.product_id
    );
    v_variant := case
      when v_item.variant_id is null then null
      else coalesce(
        internal.restaurant_menu_current_published_variant_id(v_item.variant_id),
        v_item.variant_id
      )
    end;

    if v_product is distinct from v_item.product_id
       or v_variant is distinct from v_item.variant_id then
      update public.restaurant_cart_items
      set product_id = v_product,
          variant_id = v_variant,
          updated_at = now()
      where id = v_item.id;
    end if;

    if exists (
      select 1
      from public.restaurant_cart_item_modifiers cm
      where cm.cart_item_id = v_item.id
        and internal.restaurant_menu_current_published_modifier_id(cm.modifier_id) is distinct from cm.modifier_id
    ) then
      select
        coalesce(array_agg(mapped.modifier_id), '{}'::uuid[]),
        coalesce(array_agg(mapped.quantity), '{}'::integer[])
        into v_modifier_ids, v_modifier_qtys
      from (
        select
          coalesce(internal.restaurant_menu_current_published_modifier_id(cm.modifier_id), cm.modifier_id) as modifier_id,
          least(sum(cm.quantity), 99)::integer as quantity
        from public.restaurant_cart_item_modifiers cm
        where cm.cart_item_id = v_item.id
        group by 1
      ) mapped;

      delete from public.restaurant_cart_item_modifiers
      where cart_item_id = v_item.id;

      insert into public.restaurant_cart_item_modifiers (cart_item_id, modifier_id, company_id, quantity)
      select v_item.id, mapped.modifier_id, v_item.company_id, mapped.quantity
      from unnest(v_modifier_ids, v_modifier_qtys) as mapped(modifier_id, quantity);
    end if;
  end loop;

  perform set_config('internal.restaurant_cart_remap', '0', true);
end;
$$;

create or replace function internal.restaurant_menu_remap_open_carts(p_company_id uuid)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart_id uuid;
begin
  if p_company_id is null then
    return;
  end if;
  for v_cart_id in
    select id from public.restaurant_carts
    where company_id = p_company_id
      and status = 'open'
  loop
    perform internal.restaurant_menu_remap_cart(v_cart_id);
  end loop;
end;
$$;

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

  p_product_id := coalesce(internal.restaurant_menu_current_published_product_id(p_product_id), p_product_id);
  if p_variant_id is not null then
    p_variant_id := coalesce(internal.restaurant_menu_current_published_variant_id(p_variant_id), p_variant_id);
  end if;
  v_ids := internal.restaurant_menu_current_published_modifier_ids(v_ids);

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
  -- Menu prices are stored in the branch currency. A stale item currency must not block POS.
  if p_branch_id is not null
     and v_currency <> internal.restaurant_operational_currency(p_branch_id) then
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
  perform internal.restaurant_menu_remap_cart(v_cart.id);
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

create or replace function public.restaurant_cart_price(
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
  v_breakdown jsonb;
begin
  v_cart := internal.restaurant_cart_assert_open(
    internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate')
  );
  perform internal.restaurant_menu_remap_cart(v_cart.id);
  -- Never trusts client prices. Recomputes from the published menu.
  v_breakdown := internal.restaurant_cart_price_breakdown(v_cart);
  update public.restaurant_carts
  set last_priced_at = now(),
      last_pricing_breakdown = v_breakdown
  where id = v_cart.id;
  return v_breakdown;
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
  perform internal.restaurant_menu_remap_cart(v_cart.id);

  select * into v_item
  from public.restaurant_cart_items
  where id = p_item_id
    and cart_id = v_cart.id
    and company_id = v_cart.company_id
  for update;
  if v_item.id is null then
    raise exception 'item_not_found';
  end if;

  if p_variant_id is not null then
    p_variant_id := coalesce(internal.restaurant_menu_current_published_variant_id(p_variant_id), p_variant_id);
  end if;
  p_modifier_ids := internal.restaurant_menu_current_published_modifier_ids(p_modifier_ids);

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

create or replace function public.restaurant_menu_publish(p_version_id uuid)
returns public.restaurant_menu_versions
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_version public.restaurant_menu_versions;
  v_default_language text;
  v_missing integer;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.publish')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if not internal.restaurant_module_enabled(v_company_id)
     and not internal.super_admin_cross_company() then
    raise exception 'module_disabled';
  end if;

  select * into v_version
  from public.restaurant_menu_versions
  where id = p_version_id and company_id = v_company_id;
  if v_version.id is null then raise exception 'version_forbidden'; end if;
  if v_version.status not in ('draft', 'review') then raise exception 'version_not_publishable'; end if;

  select s.default_content_language into v_default_language
  from public.restaurant_settings s
  where s.company_id = v_company_id;
  if v_default_language is null then raise exception 'default_content_language_required'; end if;

  insert into public.restaurant_content_translations (
    company_id, entity_type, entity_id, field_name, language, value, updated_by
  )
  select
    v_company_id, 'catalog_product', c.id, 'name', v_default_language, btrim(c.name), auth.uid()
  from public.restaurant_item_profiles p
  join public.catalog_products c on c.id = p.product_id
  where p.company_id = v_company_id
    and p.menu_version_id = p_version_id
    and p.is_published = true
    and c.deleted_at is null
    and p.source_language is distinct from v_default_language
    and nullif(btrim(c.name), '') is not null
    and not exists (
      select 1 from public.restaurant_content_translations t
      where t.company_id = v_company_id
        and t.entity_type = 'catalog_product'
        and t.entity_id = c.id
        and t.field_name = 'name'
        and t.language = v_default_language
        and nullif(btrim(t.value), '') is not null
    )
  on conflict (entity_type, entity_id, field_name, language) do nothing;

  select count(*)::int into v_missing
  from public.restaurant_item_profiles p
  join public.catalog_products c on c.id = p.product_id
  where p.company_id = v_company_id
    and p.menu_version_id = p_version_id
    and p.is_published = true
    and c.deleted_at is null
    and (
      case
        when p.source_language = v_default_language then nullif(btrim(c.name), '') is null
        else not exists (
          select 1 from public.restaurant_content_translations t
          where t.company_id = v_company_id
            and t.entity_type = 'catalog_product'
            and t.entity_id = c.id
            and t.field_name = 'name'
            and t.language = v_default_language
        )
      end
    );
  if v_missing > 0 then raise exception 'default_language_name_required'; end if;

  update public.restaurant_menu_versions
  set status = 'archived', updated_at = now()
  where company_id = v_company_id
    and status = 'published'
    and id <> p_version_id;

  update public.restaurant_menu_versions
  set status = 'published',
      published_at = now(),
      published_by = auth.uid(),
      updated_at = now()
  where id = p_version_id
  returning * into v_version;

  perform internal.restaurant_menu_remap_open_carts(v_company_id);

  perform internal.restaurant_audit(v_company_id, 'UPDATE', 'restaurant_menu_versions', v_version.id::text,
    jsonb_build_object('status', 'published', 'version_number', v_version.version_number));
  return v_version;
end;
$$;

create or replace function public.restaurant_pos_resolve_menu_refs(
  p_company_id uuid,
  p_product_ids uuid[] default '{}'::uuid[],
  p_variant_ids uuid[] default '{}'::uuid[],
  p_modifier_ids uuid[] default '{}'::uuid[]
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_products jsonb := '[]'::jsonb;
  v_variants jsonb := '[]'::jsonb;
  v_modifiers jsonb := '[]'::jsonb;
begin
  if p_company_id is null then
    raise exception 'company_required';
  end if;
  if coalesce(auth.role(), '') <> 'service_role'
     and not internal.super_admin_cross_company() then
    if p_company_id is distinct from internal.current_company_id()
       or not (
         internal.company_has_permission(p_company_id, 'restaurant.pos.manage')
         or internal.company_has_permission(p_company_id, 'restaurant.menu.view')
         or internal.company_has_permission(p_company_id, 'restaurant.orders.view')
         or internal.company_has_permission(p_company_id, 'restaurant.orders.manage')
       ) then
      raise exception 'restaurant_pos_forbidden';
    end if;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'from', src.product_id,
    'id', coalesce(live.id, src.product_id),
    'name', coalesce(live.name, src.name),
    'imageUrl', coalesce(live.image_urls[1], src.image_urls[1])
  )), '[]'::jsonb)
    into v_products
  from (
    select c.id as product_id, c.name, c.image_urls
    from public.catalog_products c
    where c.company_id = p_company_id
      and c.id = any (coalesce(p_product_ids, '{}'::uuid[]))
  ) src
  left join public.catalog_products live
    on live.id = internal.restaurant_menu_current_published_product_id(src.product_id)
   and live.company_id = p_company_id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'from', src.variant_id,
    'id', coalesce(internal.restaurant_menu_current_published_variant_id(src.variant_id), src.variant_id),
    'name', src.name
  )), '[]'::jsonb)
    into v_variants
  from (
    select v.id as variant_id, v.name
    from public.restaurant_variants v
    where v.company_id = p_company_id
      and v.id = any (coalesce(p_variant_ids, '{}'::uuid[]))
  ) src;

  select coalesce(jsonb_agg(jsonb_build_object(
    'from', src.modifier_id,
    'id', coalesce(internal.restaurant_menu_current_published_modifier_id(src.modifier_id), src.modifier_id),
    'name', src.name
  )), '[]'::jsonb)
    into v_modifiers
  from (
    select m.id as modifier_id, m.name
    from public.restaurant_modifiers m
    where m.company_id = p_company_id
      and m.id = any (coalesce(p_modifier_ids, '{}'::uuid[]))
  ) src;

  return jsonb_build_object(
    'products', v_products,
    'variants', v_variants,
    'modifiers', v_modifiers
  );
end;
$$;

revoke all on function internal.restaurant_menu_current_published_product_id(uuid) from public, anon;
revoke all on function internal.restaurant_menu_current_published_variant_id(uuid) from public, anon;
revoke all on function internal.restaurant_menu_current_published_modifier_id(uuid) from public, anon;
revoke all on function internal.restaurant_menu_current_published_modifier_ids(uuid[]) from public, anon;
revoke all on function internal.restaurant_menu_remap_cart(uuid) from public, anon;
revoke all on function internal.restaurant_menu_remap_open_carts(uuid) from public, anon;
revoke all on function public.restaurant_pos_resolve_menu_refs(uuid, uuid[], uuid[], uuid[]) from public, anon;
grant execute on function public.restaurant_pos_resolve_menu_refs(uuid, uuid[], uuid[], uuid[]) to authenticated, service_role;
grant execute on function public.restaurant_cart_get(uuid, text) to authenticated, service_role;
grant execute on function public.restaurant_cart_price(uuid, text) to authenticated, service_role;
grant execute on function public.restaurant_cart_add_item(uuid, uuid, integer, uuid, uuid[], text, text, text) to authenticated, service_role;
grant execute on function public.restaurant_cart_update_item(uuid, uuid, integer, uuid, uuid[], text, text, text) to authenticated, service_role;
grant execute on function public.restaurant_menu_publish(uuid) to authenticated, service_role;

comment on function public.restaurant_pos_resolve_menu_refs(uuid, uuid[], uuid[], uuid[]) is
  'Maps POS draft product, size, and extra ids onto the current published menu and returns their names.';

do $$
declare
  v_company_id uuid;
begin
  for v_company_id in
    select distinct company_id from public.restaurant_carts where status = 'open'
  loop
    perform internal.restaurant_menu_remap_open_carts(v_company_id);
  end loop;
end;
$$;
