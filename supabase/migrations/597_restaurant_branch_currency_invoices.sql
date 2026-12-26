-- =============================================================================
-- 597 — Restaurant currency comes from branches, and issued restaurant bills
-- post to customer invoices and the financial ledger.
-- =============================================================================

create or replace function internal.restaurant_company_branch_currency(p_company_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when count(distinct upper(btrim(bs.currency))) = 1
      then min(upper(btrim(bs.currency)))
    else null
  end
  from public.restaurant_branch_settings bs
  where bs.company_id = p_company_id
    and nullif(upper(btrim(coalesce(bs.currency, ''))), '') ~ '^[A-Z]{3}$';
$$;

revoke all on function internal.restaurant_company_branch_currency(uuid) from public, anon, authenticated;

create or replace function internal.restaurant_operational_currency(p_branch_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_currency text;
begin
  if p_branch_id is null then
    return 'USD';
  end if;
  select coalesce(
           nullif(upper(btrim(coalesce(bs.currency, ''))), ''),
           internal.restaurant_company_branch_currency(b.company_id),
           nullif(upper(btrim(coalesce(s.default_currency, ''))), ''),
           'USD'
         )
    into v_currency
  from public.branches b
  left join public.restaurant_branch_settings bs on bs.branch_id = b.id
  left join public.restaurant_settings s on s.company_id = b.company_id
  where b.id = p_branch_id
    and b.deleted_at is null;
  if v_currency is null or v_currency !~ '^[A-Z]{3}$' then
    return 'USD';
  end if;
  return v_currency;
end;
$$;

revoke all on function internal.restaurant_operational_currency(uuid) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION internal.restaurant_price_line(p_company_id uuid, p_branch_id uuid, p_product_id uuid, p_variant_id uuid, p_modifier_ids uuid[], p_quantity integer, p_currency text, p_cart_item_id uuid DEFAULT NULL::uuid, p_special_instructions text DEFAULT NULL::text, p_item_notes text DEFAULT NULL::text, p_sort_order integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'internal'
AS $function$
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
$function$;;

create or replace function public.restaurant_pos_fee_settings(p_branch_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_settings public.restaurant_settings;
  v_currency text;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.pos.manage')
     and not internal.company_has_permission(v_company_id, 'restaurant.settings.view')
     and not internal.company_has_permission(v_company_id, 'restaurant.settings.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_pos_forbidden';
  end if;
  if p_branch_id is not null and not internal.restaurant_can_access_branch(p_branch_id) then
    raise exception 'branch_forbidden';
  end if;

  select * into v_settings
  from public.restaurant_settings
  where company_id = v_company_id;

  v_currency := case
    when p_branch_id is not null then internal.restaurant_operational_currency(p_branch_id)
    else coalesce(
      internal.restaurant_company_branch_currency(v_company_id),
      nullif(upper(btrim(coalesce(v_settings.default_currency, ''))), ''),
      'USD'
    )
  end;

  return jsonb_build_object(
    'currency', v_currency,
    'taxEnabled', coalesce(v_settings.tax_enabled, false),
    'taxMode', case when coalesce(v_settings.tax_enabled, false) then v_settings.tax_mode else null end,
    'taxPercent', case when coalesce(v_settings.tax_enabled, false) then coalesce(v_settings.tax_percent, 0) else 0 end,
    'serviceEnabled', coalesce(v_settings.service_enabled, false),
    'servicePercent', case when coalesce(v_settings.service_enabled, false) then coalesce(v_settings.service_percent, 0) else 0 end
  );
end;
$$;;

CREATE OR REPLACE FUNCTION public.restaurant_pos_menu(p_company_id uuid, p_branch_id uuid DEFAULT NULL::uuid, p_language text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'internal'
AS $function$
declare
  v_company_name text;
  v_settings public.restaurant_settings;
  v_language text;
  v_default_language text;
  v_currency text;
  v_branches jsonb := '[]'::jsonb;
  v_categories jsonb := '[]'::jsonb;
  v_items jsonb := '[]'::jsonb;
  v_category_ids uuid[] := '{}'::uuid[];
  v_row record;
  v_variants jsonb;
  v_modifiers jsonb;
  v_images jsonb;
  v_price numeric(12,2);
  v_category_id uuid;
  v_image_pattern text := '^(https://[^[:space:]]+|http://(localhost|127\.0\.0\.1)(:[0-9]+)?/(storage/v1/object/public/company-branding|api/storage/object/company-branding)/[^[:space:]]+)$';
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
    if p_branch_id is not null
       and not internal.restaurant_branch_in_scope(p_branch_id) then
      raise exception 'branch_forbidden';
    end if;
  end if;

  if not public.is_feature_enabled(p_company_id, 'restaurants') then
    return null;
  end if;
  if not internal.restaurant_module_enabled(p_company_id) then
    return null;
  end if;

  select * into v_settings
  from public.restaurant_settings s
  where s.company_id = p_company_id;
  if not found then
    return null;
  end if;

  select c.name into v_company_name
  from public.companies c
  where c.id = p_company_id;

  v_default_language := v_settings.default_content_language;
  v_language := nullif(lower(btrim(coalesce(p_language, ''))), '');
  if v_language is not null and v_language not in ('ar', 'en', 'de') then
    v_language := null;
  end if;
  v_currency := case
    when p_branch_id is not null then internal.restaurant_operational_currency(p_branch_id)
    else coalesce(
      internal.restaurant_company_branch_currency(p_company_id),
      nullif(upper(btrim(coalesce(v_settings.default_currency, ''))), ''),
      'USD'
    )
  end;

  if p_branch_id is not null and not exists (
    select 1
    from public.branches b
    where b.id = p_branch_id
      and b.company_id = p_company_id
      and b.deleted_at is null
      and b.status = 'active'
  ) then
    return null;
  end if;

  select coalesce(jsonb_agg(branch.payload order by branch.name), '[]'::jsonb)
    into v_branches
  from (
    select
      b.name,
      jsonb_strip_nulls(jsonb_build_object(
        'id', b.id,
        'name', b.name,
        'address', nullif(concat_ws(', ',
          nullif(btrim(coalesce(b.address_line1, '')), ''),
          nullif(btrim(coalesce(b.address_line2, '')), ''),
          nullif(btrim(coalesce(b.city, '')), ''),
          nullif(btrim(coalesce(b.country, '')), '')
        ), ''),
        'hours', coalesce(bs.hours, '{}'::jsonb),
        'pickupEnabled', bs.pickup_enabled,
        'deliveryEnabled', bs.delivery_enabled,
        'acceptingOrders', bs.accepting_orders,
        'deliveryZones', case
          when bs.delivery_enabled then coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', z.id,
              'name', z.name,
              'fee', z.delivery_fee
            ) order by z.sort_order, z.name)
            from public.restaurant_delivery_zones z
            where z.company_id = p_company_id
              and z.branch_id = b.id
              and z.is_active
          ), '[]'::jsonb)
          else '[]'::jsonb
        end
      )) as payload
    from public.branches b
    join public.restaurant_branch_settings bs
      on bs.branch_id = b.id
     and bs.company_id = p_company_id
    where b.company_id = p_company_id
      and b.deleted_at is null
      and b.status = 'active'
  ) branch;

  for v_row in
    select
      p.id,
      p.name,
      p.description,
      p.base_price,
      p.currency,
      p.image_urls,
      ip.sort_order,
      c.id as category_id
    from public.catalog_products p
    join public.restaurant_item_profiles ip
      on ip.product_id = p.id
     and ip.company_id = p.company_id
    join public.restaurant_menu_versions mv
      on mv.id = ip.menu_version_id
     and mv.company_id = p.company_id
     and mv.status = 'published'
    left join public.product_categories c
      on c.id = p.category_id
     and c.company_id = p.company_id
     and c.deleted_at is null
     and c.is_active
    left join public.restaurant_branch_item_overrides o
      on p_branch_id is not null
     and o.branch_id = p_branch_id
     and o.product_id = p.id
     and o.company_id = p.company_id
    where p.company_id = p_company_id
      and p.product_type = 'restaurant_menu'
      and p.deleted_at is null
      and p.is_active
      and ip.is_published
      and (
        p_branch_id is null
        or o.product_id is null
        or (o.is_available and o.is_listed)
      )
    order by ip.sort_order, p.name, p.id
  loop
    if p_branch_id is null then
      v_price := round(v_row.base_price, 2);
    else
      select round(coalesce(o.price_override, v_row.base_price), 2)
        into v_price
      from public.restaurant_branch_item_overrides o
      where o.branch_id = p_branch_id
        and o.product_id = v_row.id
        and o.company_id = p_company_id;
      if not found then
        v_price := round(v_row.base_price, 2);
      end if;
    end if;

    v_category_id := v_row.category_id;
    if v_category_id is not null and not (v_category_id = any (v_category_ids)) then
      v_category_ids := v_category_ids || v_category_id;
    end if;

    select coalesce(jsonb_agg(jsonb_build_object(
      'id', grouped.id,
      'name', grouped.group_name,
      'required', grouped.required,
      'minSelect', grouped.min_select,
      'maxSelect', grouped.max_select,
      'options', grouped.options
    ) order by grouped.sort_order, grouped.group_name), '[]'::jsonb)
      into v_variants
    from (
      select
        g.id,
        g.sort_order,
        g.required,
        g.min_select,
        g.max_select,
        internal.restaurant_resolve_text(
          p_company_id, 'restaurant_variant_group', g.id, 'name',
          v_language, v_default_language, g.name
        ) as group_name,
        coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', opt.id,
            'name', opt.option_name,
            'priceDelta', opt.price_delta,
            'imageUrl', opt.image_url
          ) order by opt.sort_order, opt.option_name)
          from (
            select
              v.id,
              v.sort_order,
              round(v.price_delta, 2) as price_delta,
              case
                when v.image_url ~ v_image_pattern then v.image_url
                else null
              end as image_url,
              internal.restaurant_resolve_text(
                p_company_id, 'restaurant_variant', v.id, 'name',
                v_language, v_default_language, v.name
              ) as option_name
            from public.restaurant_variants v
            where v.group_id = g.id
              and v.company_id = p_company_id
              and v.is_available
              and (
                p_branch_id is null
                or not exists (
                  select 1
                  from public.restaurant_branch_variant_overrides bo
                  where bo.branch_id = p_branch_id
                    and bo.variant_id = v.id
                    and bo.company_id = p_company_id
                    and bo.is_available is not true
                )
              )
          ) opt
        ), '[]'::jsonb) as options
      from public.restaurant_variant_groups g
      where g.product_id = v_row.id
        and g.company_id = p_company_id
    ) grouped;

    select coalesce(jsonb_agg(jsonb_build_object(
      'id', grouped.id,
      'name', grouped.group_name,
      'minSelect', grouped.min_select,
      'maxSelect', grouped.max_select,
      'options', grouped.options
    ) order by grouped.sort_order, grouped.group_name), '[]'::jsonb)
      into v_modifiers
    from (
      select
        g.id,
        g.sort_order,
        g.min_select,
        g.max_select,
        internal.restaurant_resolve_text(
          p_company_id, 'restaurant_modifier_group', g.id, 'name',
          v_language, v_default_language, g.name
        ) as group_name,
        coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', opt.id,
            'name', opt.option_name,
            'price', opt.price
          ) order by opt.sort_order, opt.option_name)
          from (
            select
              m.id,
              m.sort_order,
              round(m.price, 2) as price,
              internal.restaurant_resolve_text(
                p_company_id, 'restaurant_modifier', m.id, 'name',
                v_language, v_default_language, m.name
              ) as option_name
            from public.restaurant_modifiers m
            where m.group_id = g.id
              and m.company_id = p_company_id
              and m.is_available
              and (
                p_branch_id is null
                or not exists (
                  select 1
                  from public.restaurant_branch_modifier_overrides bo
                  where bo.branch_id = p_branch_id
                    and bo.modifier_id = m.id
                    and bo.company_id = p_company_id
                    and bo.is_available is not true
                )
              )
          ) opt
        ), '[]'::jsonb) as options
      from public.restaurant_modifier_groups g
      where g.product_id = v_row.id
        and g.company_id = p_company_id
    ) grouped;

    select coalesce(jsonb_agg(photo.img order by photo.ord), '[]'::jsonb)
      into v_images
    from (
      select img, ord
      from unnest(coalesce(v_row.image_urls, '{}'::text[])) with ordinality as listed(img, ord)
      where img ~ v_image_pattern
      limit 5
    ) photo;

    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'id', v_row.id,
      'categoryId', v_category_id,
      'name', internal.restaurant_resolve_text(
        p_company_id, 'catalog_product', v_row.id, 'name',
        v_language, v_default_language, v_row.name
      ),
      'description', internal.restaurant_resolve_text(
        p_company_id, 'catalog_product', v_row.id, 'description',
        v_language, v_default_language, v_row.description
      ),
      'price', v_price,
      'currency', coalesce(nullif(btrim(v_row.currency), ''), v_currency),
      'imageUrls', coalesce(v_images, '[]'::jsonb),
      'variants', coalesce(v_variants, '[]'::jsonb),
      'modifiers', coalesce(v_modifiers, '[]'::jsonb),
      'availableAtBranch', case when p_branch_id is null then null else true end
    ));
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id,
    'name', internal.restaurant_resolve_text(
      p_company_id, 'product_category', c.id, 'name',
      v_language, v_default_language, c.name
    ),
    'description', internal.restaurant_resolve_text(
      p_company_id, 'product_category', c.id, 'description',
      v_language, v_default_language, c.description
    ),
    'sortOrder', c.sort_order
  ) order by c.sort_order, c.name), '[]'::jsonb)
    into v_categories
  from public.product_categories c
  where c.company_id = p_company_id
    and c.id = any (v_category_ids)
    and c.deleted_at is null
    and c.is_active;

  return jsonb_build_object(
    'companyName', v_company_name,
    'defaultLanguage', v_default_language,
    'currency', v_currency,
    'taxMode', v_settings.tax_mode,
    'taxPercent', v_settings.tax_percent,
    'branches', coalesce(v_branches, '[]'::jsonb),
    'categories', coalesce(v_categories, '[]'::jsonb),
    'items', coalesce(v_items, '[]'::jsonb)
  );
end;
$function$;;

CREATE OR REPLACE FUNCTION public.restaurant_social_menu(p_company_id uuid, p_branch_id uuid DEFAULT NULL::uuid, p_language text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'internal'
AS $function$
declare
  v_company_name text;
  v_settings public.restaurant_settings;
  v_language text;
  v_default_language text;
  v_currency text;
  v_branches jsonb := '[]'::jsonb;
  v_categories jsonb := '[]'::jsonb;
  v_items jsonb := '[]'::jsonb;
  v_category_ids uuid[] := '{}'::uuid[];
  v_row record;
  v_variants jsonb;
  v_modifiers jsonb;
  v_images jsonb;
  v_price numeric(12,2);
  v_category_id uuid;
begin
  if p_company_id is null then
    raise exception 'company_required';
  end if;
  if coalesce(auth.role(), '') <> 'service_role'
     and not internal.super_admin_cross_company() then
    if p_company_id is distinct from internal.current_company_id()
       or not (
         internal.company_has_permission(p_company_id, 'restaurant.orders.view')
         or internal.company_has_permission(p_company_id, 'restaurant.orders.manage')
       ) then
      raise exception 'restaurant_orders_forbidden';
    end if;
  end if;

  if not public.is_feature_enabled(p_company_id, 'restaurants') then
    return null;
  end if;
  if not internal.restaurant_module_enabled(p_company_id) then
    return null;
  end if;

  select * into v_settings
  from public.restaurant_settings s
  where s.company_id = p_company_id;
  if not found then
    return null;
  end if;

  select c.name into v_company_name
  from public.companies c
  where c.id = p_company_id;

  v_default_language := v_settings.default_content_language;
  v_language := nullif(lower(btrim(coalesce(p_language, ''))), '');
  if v_language is not null and v_language not in ('ar', 'en', 'de') then
    v_language := null;
  end if;
  v_currency := case
    when p_branch_id is not null then internal.restaurant_operational_currency(p_branch_id)
    else coalesce(
      internal.restaurant_company_branch_currency(p_company_id),
      nullif(upper(btrim(coalesce(v_settings.default_currency, ''))), ''),
      'USD'
    )
  end;

  if p_branch_id is not null and not exists (
    select 1
    from public.branches b
    where b.id = p_branch_id
      and b.company_id = p_company_id
      and b.deleted_at is null
      and b.status = 'active'
  ) then
    return null;
  end if;

  select coalesce(jsonb_agg(branch.payload order by branch.name), '[]'::jsonb)
    into v_branches
  from (
    select
      b.name,
      jsonb_strip_nulls(jsonb_build_object(
        'id', b.id,
        'name', b.name,
        'address', nullif(concat_ws(', ',
          nullif(btrim(coalesce(b.address_line1, '')), ''),
          nullif(btrim(coalesce(b.address_line2, '')), ''),
          nullif(btrim(coalesce(b.city, '')), ''),
          nullif(btrim(coalesce(b.country, '')), '')
        ), ''),
        'hours', coalesce(bs.hours, '{}'::jsonb),
        'pickupEnabled', bs.pickup_enabled,
        'deliveryEnabled', bs.delivery_enabled,
        'acceptingOrders', bs.accepting_orders,
        'deliveryZones', case
          when bs.delivery_enabled then coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', z.id,
              'name', z.name,
              'fee', z.delivery_fee
            ) order by z.sort_order, z.name)
            from public.restaurant_delivery_zones z
            where z.company_id = p_company_id
              and z.branch_id = b.id
              and z.is_active
          ), '[]'::jsonb)
          else '[]'::jsonb
        end
      )) as payload
    from public.branches b
    join public.restaurant_branch_settings bs
      on bs.branch_id = b.id
     and bs.company_id = p_company_id
    where b.company_id = p_company_id
      and b.deleted_at is null
      and b.status = 'active'
  ) branch;

  for v_row in
    select
      p.id,
      p.name,
      p.description,
      p.base_price,
      p.currency,
      p.image_urls,
      ip.sort_order,
      c.id as category_id
    from public.catalog_products p
    join public.restaurant_item_profiles ip
      on ip.product_id = p.id
     and ip.company_id = p.company_id
    join public.restaurant_menu_versions mv
      on mv.id = ip.menu_version_id
     and mv.company_id = p.company_id
     and mv.status = 'published'
    left join public.product_categories c
      on c.id = p.category_id
     and c.company_id = p.company_id
     and c.deleted_at is null
     and c.is_active
    left join public.restaurant_branch_item_overrides o
      on p_branch_id is not null
     and o.branch_id = p_branch_id
     and o.product_id = p.id
     and o.company_id = p.company_id
    where p.company_id = p_company_id
      and p.product_type = 'restaurant_menu'
      and p.deleted_at is null
      and p.is_active
      and ip.is_published
      and (
        p_branch_id is null
        or o.product_id is null
        or (o.is_available and o.is_listed)
      )
    order by ip.sort_order, p.name, p.id
  loop
    if p_branch_id is null then
      v_price := round(v_row.base_price, 2);
    else
      select round(coalesce(o.price_override, v_row.base_price), 2)
        into v_price
      from public.restaurant_branch_item_overrides o
      where o.branch_id = p_branch_id
        and o.product_id = v_row.id
        and o.company_id = p_company_id;
      if not found then
        v_price := round(v_row.base_price, 2);
      end if;
    end if;

    v_category_id := v_row.category_id;
    if v_category_id is not null and not (v_category_id = any (v_category_ids)) then
      v_category_ids := v_category_ids || v_category_id;
    end if;

    select coalesce(jsonb_agg(jsonb_build_object(
      'id', grouped.id,
      'name', grouped.group_name,
      'required', grouped.required,
      'minSelect', grouped.min_select,
      'maxSelect', grouped.max_select,
      'options', grouped.options
    ) order by grouped.sort_order, grouped.group_name), '[]'::jsonb)
      into v_variants
    from (
      select
        g.id,
        g.sort_order,
        g.required,
        g.min_select,
        g.max_select,
        internal.restaurant_resolve_text(
          p_company_id, 'restaurant_variant_group', g.id, 'name',
          v_language, v_default_language, g.name
        ) as group_name,
        coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', opt.id,
            'name', opt.option_name,
            'priceDelta', opt.price_delta
          ) order by opt.sort_order, opt.option_name)
          from (
            select
              v.id,
              v.sort_order,
              round(v.price_delta, 2) as price_delta,
              internal.restaurant_resolve_text(
                p_company_id, 'restaurant_variant', v.id, 'name',
                v_language, v_default_language, v.name
              ) as option_name
            from public.restaurant_variants v
            where v.group_id = g.id
              and v.company_id = p_company_id
              and v.is_available
              and (
                p_branch_id is null
                or not exists (
                  select 1
                  from public.restaurant_branch_variant_overrides bo
                  where bo.branch_id = p_branch_id
                    and bo.variant_id = v.id
                    and bo.company_id = p_company_id
                    and bo.is_available is not true
                )
              )
          ) opt
        ), '[]'::jsonb) as options
      from public.restaurant_variant_groups g
      where g.product_id = v_row.id
        and g.company_id = p_company_id
    ) grouped;

    select coalesce(jsonb_agg(jsonb_build_object(
      'id', grouped.id,
      'name', grouped.group_name,
      'minSelect', grouped.min_select,
      'maxSelect', grouped.max_select,
      'options', grouped.options
    ) order by grouped.sort_order, grouped.group_name), '[]'::jsonb)
      into v_modifiers
    from (
      select
        g.id,
        g.sort_order,
        g.min_select,
        g.max_select,
        internal.restaurant_resolve_text(
          p_company_id, 'restaurant_modifier_group', g.id, 'name',
          v_language, v_default_language, g.name
        ) as group_name,
        coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', opt.id,
            'name', opt.option_name,
            'price', opt.price
          ) order by opt.sort_order, opt.option_name)
          from (
            select
              m.id,
              m.sort_order,
              round(m.price, 2) as price,
              internal.restaurant_resolve_text(
                p_company_id, 'restaurant_modifier', m.id, 'name',
                v_language, v_default_language, m.name
              ) as option_name
            from public.restaurant_modifiers m
            where m.group_id = g.id
              and m.company_id = p_company_id
              and m.is_available
              and (
                p_branch_id is null
                or not exists (
                  select 1
                  from public.restaurant_branch_modifier_overrides bo
                  where bo.branch_id = p_branch_id
                    and bo.modifier_id = m.id
                    and bo.company_id = p_company_id
                    and bo.is_available is not true
                )
              )
          ) opt
        ), '[]'::jsonb) as options
      from public.restaurant_modifier_groups g
      where g.product_id = v_row.id
        and g.company_id = p_company_id
    ) grouped;

    select coalesce(jsonb_agg(photo.img order by photo.ord), '[]'::jsonb)
      into v_images
    from (
      select img, ord
      from unnest(coalesce(v_row.image_urls, '{}'::text[])) with ordinality as listed(img, ord)
      where img ~ '^(https://[^[:space:]]+|http://(localhost|127\.0\.0\.1)(:[0-9]+)?/storage/v1/object/public/company-branding/[^[:space:]]+)$'
      limit 5
    ) photo;

    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'id', v_row.id,
      'categoryId', v_category_id,
      'name', internal.restaurant_resolve_text(
        p_company_id, 'catalog_product', v_row.id, 'name',
        v_language, v_default_language, v_row.name
      ),
      'description', internal.restaurant_resolve_text(
        p_company_id, 'catalog_product', v_row.id, 'description',
        v_language, v_default_language, v_row.description
      ),
      'price', v_price,
      'currency', coalesce(nullif(btrim(v_row.currency), ''), v_currency),
      'imageUrls', coalesce(v_images, '[]'::jsonb),
      'variants', coalesce(v_variants, '[]'::jsonb),
      'modifiers', coalesce(v_modifiers, '[]'::jsonb),
      'availableAtBranch', case when p_branch_id is null then null else true end
    ));
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id,
    'name', internal.restaurant_resolve_text(
      p_company_id, 'product_category', c.id, 'name',
      v_language, v_default_language, c.name
    ),
    'description', internal.restaurant_resolve_text(
      p_company_id, 'product_category', c.id, 'description',
      v_language, v_default_language, c.description
    ),
    'sortOrder', c.sort_order
  ) order by c.sort_order, c.name), '[]'::jsonb)
    into v_categories
  from public.product_categories c
  where c.company_id = p_company_id
    and c.id = any (v_category_ids)
    and c.deleted_at is null
    and c.is_active;

  return jsonb_build_object(
    'companyName', v_company_name,
    'defaultLanguage', v_default_language,
    'currency', v_currency,
    'taxMode', v_settings.tax_mode,
    'taxPercent', v_settings.tax_percent,
    'branches', coalesce(v_branches, '[]'::jsonb),
    'categories', coalesce(v_categories, '[]'::jsonb),
    'items', coalesce(v_items, '[]'::jsonb)
  );
end;
$function$;;

CREATE OR REPLACE FUNCTION public.website_public_restaurant_menu(p_slug text, p_language text DEFAULT NULL::text, p_branch_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'internal'
AS $function$
declare
  v_ctx record;
  v_settings public.restaurant_settings;
  v_language text;
  v_default_language text;
  v_currency text;
  v_company_id uuid;
  v_branches jsonb := '[]'::jsonb;
  v_categories jsonb := '[]'::jsonb;
  v_items jsonb := '[]'::jsonb;
  v_category_ids uuid[] := '{}'::uuid[];
  v_row record;
  v_variants jsonb;
  v_modifiers jsonb;
  v_images jsonb;
  v_price numeric(12,2);
  v_category_id uuid;
begin
  select * into v_ctx from internal.website_published_context(p_slug) limit 1;
  if not found then
    return null;
  end if;
  if not internal.restaurant_website_section_enabled(v_ctx.sections) then
    return null;
  end if;
  if not public.is_feature_enabled(v_ctx.company_id, 'restaurants') then
    return null;
  end if;
  if not internal.restaurant_module_enabled(v_ctx.company_id) then
    return null;
  end if;

  select * into v_settings
  from public.restaurant_settings s
  where s.company_id = v_ctx.company_id;
  if not found then
    return null;
  end if;

  v_company_id := v_ctx.company_id;
  v_default_language := v_settings.default_content_language;
  v_language := nullif(lower(btrim(coalesce(p_language, ''))), '');
  if v_language is not null and v_language not in ('ar', 'en', 'de') then
    v_language := null;
  end if;
  v_currency := case
    when p_branch_id is not null then internal.restaurant_operational_currency(p_branch_id)
    else coalesce(
      internal.restaurant_company_branch_currency(v_company_id),
      nullif(upper(btrim(coalesce(v_settings.default_currency, ''))), ''),
      'USD'
    )
  end;

  if p_branch_id is not null and not exists (
    select 1
    from public.branches b
    where b.id = p_branch_id
      and b.company_id = v_company_id
      and b.deleted_at is null
      and b.status = 'active'
  ) then
    return null;
  end if;

  select coalesce(jsonb_agg(branch.payload order by branch.name), '[]'::jsonb)
    into v_branches
  from (
    select
      b.name,
      jsonb_strip_nulls(jsonb_build_object(
        'id', b.id,
        'name', b.name,
        'address', nullif(concat_ws(', ',
          nullif(btrim(coalesce(b.address_line1, '')), ''),
          nullif(btrim(coalesce(b.address_line2, '')), ''),
          nullif(btrim(coalesce(b.city, '')), ''),
          nullif(btrim(coalesce(b.country, '')), '')
        ), ''),
        'hours', coalesce(bs.hours, '{}'::jsonb),
        'pickupEnabled', bs.pickup_enabled,
        'deliveryEnabled', bs.delivery_enabled,
        'acceptingOrders', bs.accepting_orders,
        'latitude', b.latitude,
        'longitude', b.longitude,
        'timezone', b.timezone,
        'country', b.country,
        'deliveryZones', case
          when bs.delivery_enabled then coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', z.id,
              'name', z.name,
              'fee', z.delivery_fee,
              'coverageKind', z.coverage_kind,
              'coverage', z.coverage
            ) order by z.sort_order, z.name)
            from public.restaurant_delivery_zones z
            where z.company_id = v_company_id
              and z.branch_id = b.id
              and z.is_active
          ), '[]'::jsonb)
          else '[]'::jsonb
        end
      )) as payload
    from public.branches b
    join public.restaurant_branch_settings bs
      on bs.branch_id = b.id
     and bs.company_id = v_company_id
    where b.company_id = v_company_id
      and b.deleted_at is null
      and b.status = 'active'
  ) branch;

  for v_row in
    select
      p.id,
      p.name,
      p.description,
      p.base_price,
      p.currency,
      p.image_urls,
      ip.sort_order,
      c.id as category_id
    from public.catalog_products p
    join public.restaurant_item_profiles ip
      on ip.product_id = p.id
     and ip.company_id = p.company_id
    join public.restaurant_menu_versions mv
      on mv.id = ip.menu_version_id
     and mv.company_id = p.company_id
     and mv.status = 'published'
    left join public.product_categories c
      on c.id = p.category_id
     and c.company_id = p.company_id
     and c.deleted_at is null
     and c.is_active
    left join public.restaurant_branch_item_overrides o
      on p_branch_id is not null
     and o.branch_id = p_branch_id
     and o.product_id = p.id
     and o.company_id = p.company_id
    where p.company_id = v_company_id
      and p.product_type = 'restaurant_menu'
      and p.deleted_at is null
      and p.is_active
      and ip.is_published
      and (
        p_branch_id is null
        or o.product_id is null
        or (o.is_available and o.is_listed)
      )
    order by ip.sort_order, p.name, p.id
  loop
    if p_branch_id is null then
      v_price := round(v_row.base_price, 2);
    else
      select round(coalesce(o.price_override, v_row.base_price), 2)
        into v_price
      from public.restaurant_branch_item_overrides o
      where o.branch_id = p_branch_id
        and o.product_id = v_row.id
        and o.company_id = v_company_id;
      if not found then
        v_price := round(v_row.base_price, 2);
      end if;
    end if;

    v_category_id := v_row.category_id;
    if v_category_id is not null and not (v_category_id = any (v_category_ids)) then
      v_category_ids := v_category_ids || v_category_id;
    end if;

    select coalesce(jsonb_agg(jsonb_build_object(
      'id', grouped.id,
      'name', grouped.group_name,
      'required', grouped.required,
      'minSelect', grouped.min_select,
      'maxSelect', grouped.max_select,
      'options', grouped.options
    ) order by grouped.sort_order, grouped.group_name), '[]'::jsonb)
      into v_variants
    from (
      select
        g.id,
        g.sort_order,
        g.required,
        g.min_select,
        g.max_select,
        internal.restaurant_resolve_text(
          v_company_id, 'restaurant_variant_group', g.id, 'name',
          v_language, v_default_language, g.name
        ) as group_name,
        coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', opt.id,
            'name', opt.option_name,
            'priceDelta', opt.price_delta
          ) order by opt.sort_order, opt.option_name)
          from (
            select
              v.id,
              v.sort_order,
              round(v.price_delta, 2) as price_delta,
              internal.restaurant_resolve_text(
                v_company_id, 'restaurant_variant', v.id, 'name',
                v_language, v_default_language, v.name
              ) as option_name
            from public.restaurant_variants v
            where v.group_id = g.id
              and v.company_id = v_company_id
              and v.is_available
              and (
                p_branch_id is null
                or not exists (
                  select 1
                  from public.restaurant_branch_variant_overrides bo
                  where bo.branch_id = p_branch_id
                    and bo.variant_id = v.id
                    and bo.company_id = v_company_id
                    and bo.is_available is not true
                )
              )
          ) opt
        ), '[]'::jsonb) as options
      from public.restaurant_variant_groups g
      where g.product_id = v_row.id
        and g.company_id = v_company_id
    ) grouped;

    select coalesce(jsonb_agg(jsonb_build_object(
      'id', grouped.id,
      'name', grouped.group_name,
      'minSelect', grouped.min_select,
      'maxSelect', grouped.max_select,
      'options', grouped.options
    ) order by grouped.sort_order, grouped.group_name), '[]'::jsonb)
      into v_modifiers
    from (
      select
        g.id,
        g.sort_order,
        g.min_select,
        g.max_select,
        internal.restaurant_resolve_text(
          v_company_id, 'restaurant_modifier_group', g.id, 'name',
          v_language, v_default_language, g.name
        ) as group_name,
        coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', opt.id,
            'name', opt.option_name,
            'price', opt.price
          ) order by opt.sort_order, opt.option_name)
          from (
            select
              m.id,
              m.sort_order,
              round(m.price, 2) as price,
              internal.restaurant_resolve_text(
                v_company_id, 'restaurant_modifier', m.id, 'name',
                v_language, v_default_language, m.name
              ) as option_name
            from public.restaurant_modifiers m
            where m.group_id = g.id
              and m.company_id = v_company_id
              and m.is_available
              and (
                p_branch_id is null
                or not exists (
                  select 1
                  from public.restaurant_branch_modifier_overrides bo
                  where bo.branch_id = p_branch_id
                    and bo.modifier_id = m.id
                    and bo.company_id = v_company_id
                    and bo.is_available is not true
                )
              )
          ) opt
        ), '[]'::jsonb) as options
      from public.restaurant_modifier_groups g
      where g.product_id = v_row.id
        and g.company_id = v_company_id
    ) grouped;

    select coalesce(jsonb_agg(photo.img order by photo.ord), '[]'::jsonb)
      into v_images
    from (
      select img, ord
      from unnest(coalesce(v_row.image_urls, '{}'::text[])) with ordinality as listed(img, ord)
      where img ~ '^(https://[^[:space:]]+|http://(localhost|127\.0\.0\.1)(:[0-9]+)?/storage/v1/object/public/company-branding/[^[:space:]]+)$'
      limit 5
    ) photo;

    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'id', v_row.id,
      'categoryId', v_category_id,
      'name', internal.restaurant_resolve_text(
        v_company_id, 'catalog_product', v_row.id, 'name',
        v_language, v_default_language, v_row.name
      ),
      'description', internal.restaurant_resolve_text(
        v_company_id, 'catalog_product', v_row.id, 'description',
        v_language, v_default_language, v_row.description
      ),
      'price', v_price,
      'currency', coalesce(nullif(btrim(v_row.currency), ''), v_currency),
      'imageUrls', coalesce(v_images, '[]'::jsonb),
      'variants', coalesce(v_variants, '[]'::jsonb),
      'modifiers', coalesce(v_modifiers, '[]'::jsonb),
      'availableAtBranch', case when p_branch_id is null then null else true end
    ));
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id,
    'name', internal.restaurant_resolve_text(
      v_company_id, 'product_category', c.id, 'name',
      v_language, v_default_language, c.name
    ),
    'description', internal.restaurant_resolve_text(
      v_company_id, 'product_category', c.id, 'description',
      v_language, v_default_language, c.description
    ),
    'sortOrder', c.sort_order
  ) order by c.sort_order, c.name), '[]'::jsonb)
    into v_categories
  from public.product_categories c
  where c.company_id = v_company_id
    and c.id = any (v_category_ids)
    and c.deleted_at is null
    and c.is_active;

  return jsonb_build_object(
    'companyName', v_ctx.name,
    'defaultLanguage', v_default_language,
    'currency', v_currency,
    'taxMode', v_settings.tax_mode,
    'taxPercent', v_settings.tax_percent,
    'branches', coalesce(v_branches, '[]'::jsonb),
    'categories', coalesce(v_categories, '[]'::jsonb),
    'items', coalesce(v_items, '[]'::jsonb)
  );
end;
$function$;;

CREATE OR REPLACE FUNCTION public.restaurant_report_summary(p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_branch_id uuid DEFAULT NULL::uuid, p_source text DEFAULT NULL::text, p_order_type text DEFAULT NULL::text, p_payment_method text DEFAULT NULL::text, p_payment_status text DEFAULT NULL::text, p_status text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'internal'
AS $function$
declare
  v_scope record;
  v_to date := coalesce(p_to, current_date);
  v_from date := coalesce(p_from, coalesce(p_to, current_date) - 29);
  v_currency text;
  v_result jsonb;
begin
  select * into v_scope from internal.restaurant_report_scope(p_branch_id);
  if v_from > v_to then
    raise exception 'invalid_date_range';
  end if;
  if p_branch_id is not null then
    v_currency := internal.restaurant_operational_currency(p_branch_id);
  else
    v_currency := coalesce(
      internal.restaurant_company_branch_currency(v_scope.o_company_id),
      (
        select nullif(upper(btrim(coalesce(s.default_currency, ''))), '')
        from public.restaurant_settings s
        where s.company_id = v_scope.o_company_id
      ),
      'USD'
    );
  end if;

  with filtered as (
    select *
    from internal.restaurant_report_orders(
      v_scope.o_company_id, v_scope.o_branch_ids, v_from, v_to,
      p_source, p_order_type, p_payment_method, p_payment_status, p_status
    )
  ),
  in_currency as (
    select * from filtered where btrim(currency) = v_currency
  ),
  captured as (
    select a.order_id, sum(a.amount) as all_amount, max(a.amount) as one_amount
    from public.restaurant_payment_attempts a
    join in_currency o on o.id = a.order_id
    where a.status in ('paid', 'partially_refunded', 'refunded')
    group by a.order_id
  ),
  refunds as (
    select f.order_id, sum(f.amount) as amount
    from public.restaurant_payment_refunds f
    join in_currency o on o.id = f.order_id
    where f.status = 'succeeded'
    group by f.order_id
  ),
  taken as (
    select
      o.id,
      case
        when o.payment_method in ('cash', 'terminal')
             and o.payment_status in ('paid', 'partially_refunded', 'refunded')
        then o.total
        else 0
      end as manual_amount,
      coalesce(c.all_amount, 0) as online_all,
      coalesce(c.one_amount, 0) as online_one,
      coalesce(r.amount, 0) as refunded
    from in_currency o
    left join captured c on c.order_id = o.id
    left join refunds r on r.order_id = o.id
  ),
  counted as (
    select
      t.id,
      t.manual_amount,
      case when t.manual_amount > 0 then t.manual_amount else t.online_one end as collected,
      t.manual_amount + t.online_all
        - case when t.manual_amount > 0 then t.manual_amount else t.online_one end as excess,
      t.refunded
    from taken t
  ),
  money as (
    select
      o.*,
      c.collected,
      greatest(c.refunded - c.excess, 0) as refunded_amount,
      greatest(c.excess - c.refunded, 0) as duplicate_unrefunded,
      case
        when c.collected = 0 then null
        when c.manual_amount > 0 then o.payment_method
        else 'online'
      end as collected_via
    from in_currency o
    join counted c on c.id = o.id
  )
  select jsonb_build_object(
    'from', v_from,
    'to', v_to,
    'currency', v_currency,
    'other_currency_orders', (select count(*) from filtered where btrim(currency) <> v_currency),
    'total_orders', (select count(*) from filtered),
    'active_orders', (select count(*) from filtered where status not in ('completed', 'cancelled')),
    'completed_orders', (select count(*) from filtered where status = 'completed'),
    'cancelled_orders', (select count(*) from filtered where status = 'cancelled'),
    'whatsapp_orders', (select count(*) from filtered where source_channel = 'whatsapp'),
    'messenger_orders', (select count(*) from filtered where source_channel = 'messenger'),
    'instagram_orders', (select count(*) from filtered where source_channel = 'instagram')
  ) || (
    select jsonb_build_object(
      'total_sales', coalesce(sum(total) filter (where status <> 'cancelled'), 0),
      'average_order_value', coalesce(round(avg(total) filter (where status <> 'cancelled'), 2), 0),
      'collected_revenue', coalesce(sum(collected), 0),
      'refunded_amount', coalesce(sum(refunded_amount), 0),
      'net_revenue', coalesce(sum(collected - refunded_amount), 0),
      'outstanding_amount', coalesce(sum(total) filter (
        where status <> 'cancelled' and collected = 0
      ), 0),
      'cash_collected', coalesce(sum(collected) filter (where collected_via = 'cash'), 0),
      'cash_on_delivery_sales', coalesce(sum(collected) filter (
        where collected_via = 'cash' and order_type = 'delivery'
      ), 0),
      'cash_pending_amount', coalesce(sum(total) filter (
        where status <> 'cancelled' and payment_status = 'cod_pending'
      ), 0),
      'online_payment_sales', coalesce(sum(collected) filter (where collected_via = 'online'), 0),
      'terminal_sales', coalesce(sum(collected) filter (where collected_via = 'terminal'), 0),
      'unrefunded_duplicate_captures', coalesce(sum(duplicate_unrefunded), 0),
      'delivery_fees', coalesce(sum(delivery_fee) filter (where status <> 'cancelled'), 0),
      'tax_amount', coalesce(sum(tax_amount) filter (where status <> 'cancelled'), 0)
    )
    from money
  ) || jsonb_build_object(
    'by_channel', coalesce((
      select jsonb_agg(to_jsonb(g) order by g.orders desc, g.source_channel)
      from (
        select source_channel,
               count(*) as orders,
               count(*) filter (where status = 'cancelled') as cancelled,
               coalesce(sum(total) filter (where status <> 'cancelled'), 0) as sales,
               coalesce(sum(collected - refunded_amount), 0) as net_revenue
        from money group by source_channel
      ) g
    ), '[]'::jsonb),
    'by_branch', coalesce((
      select jsonb_agg(to_jsonb(g) order by g.sales desc, g.branch_name)
      from (
        select m.branch_id,
               b.name as branch_name,
               count(*) as orders,
               count(*) filter (where m.status = 'cancelled') as cancelled,
               coalesce(sum(m.total) filter (where m.status <> 'cancelled'), 0) as sales,
               coalesce(sum(m.collected - m.refunded_amount), 0) as net_revenue
        from money m join public.branches b on b.id = m.branch_id
        group by m.branch_id, b.name
      ) g
    ), '[]'::jsonb),
    'by_zone', coalesce((
      select jsonb_agg(to_jsonb(g) order by g.orders desc, g.zone_name)
      from (
        select m.delivery_zone_id as zone_id,
               z.name as zone_name,
               count(*) as orders,
               coalesce(sum(m.total) filter (where m.status <> 'cancelled'), 0) as sales,
               coalesce(sum(m.delivery_fee) filter (where m.status <> 'cancelled'), 0) as delivery_fees
        from money m
        left join public.restaurant_delivery_zones z on z.id = m.delivery_zone_id
        where m.order_type = 'delivery'
        group by m.delivery_zone_id, z.name
      ) g
    ), '[]'::jsonb),
    'by_order_type', coalesce((
      select jsonb_agg(to_jsonb(g) order by g.order_type)
      from (
        select order_type, count(*) as orders,
               coalesce(sum(total) filter (where status <> 'cancelled'), 0) as sales
        from money group by order_type
      ) g
    ), '[]'::jsonb),
    'by_payment_method', coalesce((
      select jsonb_agg(to_jsonb(g) order by g.payment_method)
      from (
        select payment_method, count(*) as orders,
               coalesce(sum(total) filter (where status <> 'cancelled'), 0) as sales,
               coalesce(sum(collected - refunded_amount), 0) as net_revenue
        from money group by payment_method
      ) g
    ), '[]'::jsonb),
    'by_payment_status', coalesce((
      select jsonb_agg(to_jsonb(g) order by g.payment_status)
      from (
        select payment_status, count(*) as orders, coalesce(sum(total), 0) as total
        from money group by payment_status
      ) g
    ), '[]'::jsonb),
    'by_status', coalesce((
      select jsonb_agg(to_jsonb(g) order by g.status)
      from (
        select status, count(*) as orders, coalesce(sum(total), 0) as total
        from money group by status
      ) g
    ), '[]'::jsonb),
    'top_products', coalesce((
      select jsonb_agg(to_jsonb(g) order by g.quantity desc, g.product_name)
      from (
        select i.product_id, i.product_name,
               sum(i.quantity) as quantity,
               sum(i.line_subtotal) as gross_sales
        from public.restaurant_order_items i
        join money m on m.id = i.order_id
        where m.status <> 'cancelled'
        group by i.product_id, i.product_name
        order by sum(i.quantity) desc, i.product_name
        limit 10
      ) g
    ), '[]'::jsonb),
    'daily', coalesce((
      select jsonb_agg(to_jsonb(g) order by g.date)
      from (
        select display_date as date,
               count(*) as orders,
               coalesce(sum(total) filter (where status <> 'cancelled'), 0) as sales,
               coalesce(sum(collected - refunded_amount), 0) as net_revenue
        from money group by display_date
      ) g
    ), '[]'::jsonb)
  )
  into v_result;

  return v_result;
end;
$function$;;

create or replace function public.restaurant_menu_item_save(
  p_product_id uuid,
  p_menu_version_id uuid,
  p_category_id uuid,
  p_name text,
  p_description text,
  p_base_price numeric,
  p_currency text,
  p_image_urls text[],
  p_is_active boolean,
  p_sort_order integer,
  p_source_language text,
  p_is_published boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_language text := coalesce(nullif(btrim(coalesce(p_source_language, '')), ''), 'en');
  v_currency text;
  v_version public.restaurant_menu_versions;
  v_product public.catalog_products;
  v_profile public.restaurant_item_profiles;
  v_sku text;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if not internal.restaurant_module_enabled(v_company_id)
     and not internal.super_admin_cross_company() then
    raise exception 'module_disabled';
  end if;
  if v_name is null then raise exception 'invalid_name'; end if;
  if v_language not in ('ar', 'en', 'de') then raise exception 'unsupported_language'; end if;
  if p_base_price is null or p_base_price < 0 then raise exception 'invalid_price'; end if;

  select * into v_version
  from public.restaurant_menu_versions
  where id = p_menu_version_id
    and company_id = v_company_id;
  if v_version.id is null then raise exception 'version_forbidden'; end if;
  if v_version.status not in ('draft', 'review') then raise exception 'version_not_editable'; end if;

  if p_category_id is not null then
    if not exists (
      select 1 from public.product_categories c
      where c.id = p_category_id
        and c.company_id = v_company_id
        and c.deleted_at is null
        and coalesce(c.metadata->>'restaurant_menu', 'false') = 'true'
    ) then
      raise exception 'category_forbidden';
    end if;
  end if;

  v_currency := coalesce(
    internal.restaurant_company_branch_currency(v_company_id),
    nullif(upper(btrim(coalesce(p_currency, ''))), ''),
    (
      select nullif(upper(btrim(coalesce(s.default_currency, ''))), '')
      from public.restaurant_settings s
      where s.company_id = v_company_id
    ),
    'USD'
  );
  if v_currency !~ '^[A-Z]{3}$' then raise exception 'invalid_currency'; end if;

  if p_product_id is null then
    v_sku := 'RM-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12);
    insert into public.catalog_products (
      company_id, category_id, product_type, name, sku, description, base_price, currency,
      image_urls, metadata, is_active, created_by, updated_by
    ) values (
      v_company_id, p_category_id, 'restaurant_menu', v_name, v_sku, coalesce(p_description, ''),
      p_base_price, v_currency, coalesce(p_image_urls, '{}'::text[]),
      '{}'::jsonb, coalesce(p_is_active, true),
      auth.uid(), auth.uid()
    )
    returning * into v_product;

    insert into public.restaurant_item_profiles (
      product_id, company_id, menu_version_id, sort_order, is_published, source_language
    ) values (
      v_product.id, v_company_id, p_menu_version_id, coalesce(p_sort_order, 0),
      coalesce(p_is_published, false), v_language
    )
    returning * into v_profile;

    perform internal.restaurant_audit(v_company_id, 'CREATE', 'catalog_products', v_product.id::text,
      jsonb_build_object('restaurant_menu', true, 'menu_version_id', p_menu_version_id));
  else
    select * into v_profile
    from public.restaurant_item_profiles
    where product_id = p_product_id and company_id = v_company_id;
    if v_profile.product_id is null then raise exception 'item_forbidden'; end if;
    if v_profile.menu_version_id <> p_menu_version_id then raise exception 'version_not_editable'; end if;
    perform internal.restaurant_menu_assert_editable_product(p_product_id);

    update public.catalog_products
    set category_id = p_category_id,
        name = v_name,
        description = coalesce(p_description, description),
        base_price = p_base_price,
        currency = v_currency,
        image_urls = coalesce(p_image_urls, image_urls),
        metadata = case
          when p_image_urls is null then metadata
          when coalesce(array_length(p_image_urls, 1), 0) = 0
            then coalesce(metadata, '{}'::jsonb) || jsonb_build_object('restaurant_menu_image', 'cleared')
          else coalesce(metadata, '{}'::jsonb) - 'restaurant_menu_image'
        end,
        is_active = coalesce(p_is_active, is_active),
        updated_by = auth.uid(),
        updated_at = now()
    where id = p_product_id
      and company_id = v_company_id
      and product_type = 'restaurant_menu'
      and deleted_at is null
    returning * into v_product;
    if v_product.id is null then raise exception 'item_forbidden'; end if;

    update public.restaurant_item_profiles
    set sort_order = coalesce(p_sort_order, sort_order),
        is_published = coalesce(p_is_published, is_published),
        source_language = v_language,
        updated_at = now()
    where product_id = p_product_id
      and company_id = v_company_id
    returning * into v_profile;

    perform internal.restaurant_audit(v_company_id, 'UPDATE', 'catalog_products', v_product.id::text,
      jsonb_build_object('restaurant_menu', true, 'menu_version_id', p_menu_version_id));
  end if;

  return jsonb_build_object('product', to_jsonb(v_product), 'profile', to_jsonb(v_profile));
end;
$$;;

revoke all on function public.restaurant_menu_item_save(uuid, uuid, uuid, text, text, numeric, text, text[], boolean, integer, text, boolean) from public, anon;
grant execute on function public.restaurant_menu_item_save(uuid, uuid, uuid, text, text, numeric, text, text[], boolean, integer, text, boolean) to authenticated, service_role;

create or replace function internal.restaurant_menu_clone_version(
  p_company_id uuid,
  p_source_version_id uuid,
  p_target_version_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_src record;
  v_new_product_id uuid;
  v_group record;
  v_new_group_id uuid;
  v_opt record;
  v_new_opt_id uuid;
  v_mod_group record;
  v_new_mod_group_id uuid;
  v_mod record;
  v_new_mod_id uuid;
begin
  for v_src in
    select p.*, c.name, c.description, c.base_price, c.currency, c.image_urls, c.category_id, c.is_active, c.metadata
    from public.restaurant_item_profiles p
    join public.catalog_products c on c.id = p.product_id
    where p.company_id = p_company_id
      and p.menu_version_id = p_source_version_id
      and c.deleted_at is null
  loop
    insert into public.catalog_products (
      company_id, category_id, product_type, name, sku, description, base_price, currency,
      image_urls, metadata, is_active, created_by, updated_by
    ) values (
      p_company_id, v_src.category_id, 'restaurant_menu', v_src.name,
      'RM-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
      coalesce(v_src.description, ''), v_src.base_price, coalesce(internal.restaurant_company_branch_currency(p_company_id), v_src.currency),
      coalesce(v_src.image_urls, '{}'::text[]), coalesce(v_src.metadata, '{}'::jsonb),
      v_src.is_active, auth.uid(), auth.uid()
    )
    returning id into v_new_product_id;

    insert into public.restaurant_item_profiles (
      product_id, company_id, menu_version_id, sort_order, is_published, source_language
    ) values (
      v_new_product_id, p_company_id, p_target_version_id, v_src.sort_order, v_src.is_published, v_src.source_language
    );

    insert into public.restaurant_content_translations (
      company_id, entity_type, entity_id, field_name, language, value, updated_by
    )
    select t.company_id, t.entity_type, v_new_product_id, t.field_name, t.language, t.value, auth.uid()
    from public.restaurant_content_translations t
    where t.company_id = p_company_id
      and t.entity_type = 'catalog_product'
      and t.entity_id = v_src.product_id;

    for v_group in
      select * from public.restaurant_variant_groups
      where company_id = p_company_id and product_id = v_src.product_id
      order by sort_order
    loop
      insert into public.restaurant_variant_groups (
        company_id, product_id, name, required, min_select, max_select, sort_order
      ) values (
        p_company_id, v_new_product_id, v_group.name, v_group.required, v_group.min_select, v_group.max_select, v_group.sort_order
      ) returning id into v_new_group_id;

      insert into public.restaurant_content_translations (
        company_id, entity_type, entity_id, field_name, language, value, updated_by
      )
      select t.company_id, t.entity_type, v_new_group_id, t.field_name, t.language, t.value, auth.uid()
      from public.restaurant_content_translations t
      where t.company_id = p_company_id
        and t.entity_type = 'restaurant_variant_group'
        and t.entity_id = v_group.id;

      for v_opt in
        select * from public.restaurant_variants
        where company_id = p_company_id and group_id = v_group.id
        order by sort_order
      loop
        insert into public.restaurant_variants (
          company_id, group_id, name, price_delta, is_available, sort_order
        ) values (
          p_company_id, v_new_group_id, v_opt.name, v_opt.price_delta, v_opt.is_available, v_opt.sort_order
        ) returning id into v_new_opt_id;

        insert into public.restaurant_content_translations (
          company_id, entity_type, entity_id, field_name, language, value, updated_by
        )
        select t.company_id, t.entity_type, v_new_opt_id, t.field_name, t.language, t.value, auth.uid()
        from public.restaurant_content_translations t
        where t.company_id = p_company_id
          and t.entity_type = 'restaurant_variant'
          and t.entity_id = v_opt.id;
      end loop;
    end loop;

    for v_mod_group in
      select * from public.restaurant_modifier_groups
      where company_id = p_company_id and product_id = v_src.product_id
      order by sort_order
    loop
      insert into public.restaurant_modifier_groups (
        company_id, product_id, name, min_select, max_select, sort_order
      ) values (
        p_company_id, v_new_product_id, v_mod_group.name, v_mod_group.min_select, v_mod_group.max_select, v_mod_group.sort_order
      ) returning id into v_new_mod_group_id;

      insert into public.restaurant_content_translations (
        company_id, entity_type, entity_id, field_name, language, value, updated_by
      )
      select t.company_id, t.entity_type, v_new_mod_group_id, t.field_name, t.language, t.value, auth.uid()
      from public.restaurant_content_translations t
      where t.company_id = p_company_id
        and t.entity_type = 'restaurant_modifier_group'
        and t.entity_id = v_mod_group.id;

      for v_mod in
        select * from public.restaurant_modifiers
        where company_id = p_company_id and group_id = v_mod_group.id
        order by sort_order
      loop
        insert into public.restaurant_modifiers (
          company_id, group_id, name, price, is_available, sort_order
        ) values (
          p_company_id, v_new_mod_group_id, v_mod.name, v_mod.price, v_mod.is_available, v_mod.sort_order
        ) returning id into v_new_mod_id;

        insert into public.restaurant_content_translations (
          company_id, entity_type, entity_id, field_name, language, value, updated_by
        )
        select t.company_id, t.entity_type, v_new_mod_id, t.field_name, t.language, t.value, auth.uid()
        from public.restaurant_content_translations t
        where t.company_id = p_company_id
          and t.entity_type = 'restaurant_modifier'
          and t.entity_id = v_mod.id;
      end loop;
    end loop;

    insert into public.restaurant_branch_item_overrides (
      branch_id, product_id, company_id, price_override, is_available, is_listed
    )
    select o.branch_id, v_new_product_id, o.company_id, o.price_override, o.is_available, o.is_listed
    from public.restaurant_branch_item_overrides o
    where o.company_id = p_company_id and o.product_id = v_src.product_id;
  end loop;
end;
$$;;

update public.catalog_products p
set currency = internal.restaurant_company_branch_currency(p.company_id),
    updated_at = now()
where p.product_type = 'restaurant_menu'
  and p.deleted_at is null
  and internal.restaurant_company_branch_currency(p.company_id) is not null
  and upper(btrim(coalesce(p.currency, ''))) is distinct from internal.restaurant_company_branch_currency(p.company_id);

alter table public.invoices
  alter column amount type numeric(12,2);

alter table public.restaurant_orders
  add column if not exists invoice_id uuid references public.invoices(id) on delete set null;

create index if not exists idx_restaurant_orders_invoice
  on public.restaurant_orders(invoice_id)
  where invoice_id is not null;

create or replace function internal.restaurant_invoice_actor(p_order public.restaurant_orders)
returns uuid
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_user_id uuid;
begin
  select u.id into v_user_id
  from auth.users u
  where u.id = p_order.created_by;
  if v_user_id is not null then
    return v_user_id;
  end if;
  select p.user_id into v_user_id
  from public.profiles p
  join auth.users u on u.id = p.user_id
  where p.company_id = p_order.company_id
    and p.user_id is not null
  order by p.created_at, p.id
  limit 1;
  return v_user_id;
end;
$$;

create or replace function internal.restaurant_money_cents(p_amount numeric)
returns bigint
language sql
immutable
as $$
  select coalesce(round(coalesce(p_amount, 0) * 100), 0)::bigint;
$$;

create or replace function internal.restaurant_sync_order_invoice(p_order_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_invoice public.invoices;
  v_user_id uuid;
  v_number text;
  v_status text;
  v_total_cents bigint;
  v_subtotal_cents bigint;
  v_tax_cents bigint;
  v_discount_cents bigint;
  v_service_cents bigint;
  v_delivery_cents bigint;
  v_payment_method text;
  v_payment_id uuid;
  v_item record;
  v_sort integer := 0;
  v_lines_cents bigint := 0;
  v_currency text;
  v_tax_mode text;
  v_paid boolean;
begin
  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
  for update;
  if v_order.id is null then
    return null;
  end if;

  if v_order.status = 'cancelled' then
    if v_order.invoice_id is not null then
      update public.invoices
      set status = case
            when status in ('paid', 'partially_paid', 'refunded') then status
            else 'cancelled'
          end,
          cancelled_at = coalesce(cancelled_at, now()),
          updated_at = now()
      where id = v_order.invoice_id
        and company_id = v_order.company_id
        and status not in ('paid', 'partially_paid', 'refunded');
    end if;
    return v_order.invoice_id;
  end if;

  v_user_id := internal.restaurant_invoice_actor(v_order);
  if v_user_id is null then
    return null;
  end if;

  v_currency := btrim(v_order.currency);
  v_total_cents := internal.restaurant_money_cents(v_order.total);
  v_subtotal_cents := internal.restaurant_money_cents(v_order.subtotal);
  v_tax_cents := internal.restaurant_money_cents(v_order.tax_amount);
  v_delivery_cents := internal.restaurant_money_cents(v_order.delivery_fee);
  v_discount_cents := internal.restaurant_money_cents(coalesce((v_order.pricing_breakdown->>'discount_amount')::numeric, 0));
  v_service_cents := internal.restaurant_money_cents(coalesce((v_order.pricing_breakdown->>'service_amount')::numeric, 0));
  v_tax_mode := case
    when v_order.tax_mode in ('inclusive', 'exclusive') then v_order.tax_mode
    when v_tax_cents > 0 then 'exclusive'
    else 'exempt'
  end;
  v_paid := v_order.payment_status in ('paid', 'partially_refunded', 'refunded');
  v_status := case
    when v_order.payment_status = 'refunded' then 'refunded'
    when v_paid then 'paid'
    else 'issued'
  end;

  if v_order.invoice_id is null then
    v_number := public.financial_next_invoice_number(v_order.company_id);
    insert into public.invoices (
      user_id, company_id, customer_id, branch_id, invoice_type, status, currency,
      subtotal_cents, tax_cents, discount_cents, total_cents, paid_cents, amount,
      tax_mode, notes, invoice_number, issued_at, due_at, paid_at, invoice_date
    ) values (
      v_user_id,
      v_order.company_id,
      v_order.customer_id,
      v_order.branch_id,
      'customer',
      v_status,
      v_currency,
      v_subtotal_cents,
      v_tax_cents,
      v_discount_cents,
      v_total_cents,
      case when v_paid then v_total_cents else 0 end,
      v_order.total,
      v_tax_mode,
      'Restaurant order ' || v_order.order_number,
      v_number,
      coalesce(v_order.confirmed_at, v_order.created_at, now()),
      coalesce(v_order.confirmed_at, v_order.created_at, now()),
      case when v_paid then now() else null end,
      coalesce(v_order.confirmed_at, v_order.created_at, now())
    )
    returning * into v_invoice;

    if not exists (
      select 1
      from public.financial_ledger_entries
      where company_id = v_order.company_id
        and entry_type = 'invoice'
        and reference_type = 'invoice'
        and reference_id = v_invoice.id
    ) then
      insert into public.financial_ledger_entries (
        company_id, entry_type, direction, amount_cents, currency,
        reference_type, reference_id, description, metadata, created_by
      ) values (
        v_order.company_id, 'invoice', 'debit', v_total_cents, v_currency,
        'invoice', v_invoice.id, 'Invoice issued',
        jsonb_build_object('restaurant_order_id', v_order.id, 'order_number', v_order.order_number),
        v_user_id
      );
    end if;

    if v_tax_cents > 0 and not exists (
      select 1
      from public.financial_ledger_entries
      where company_id = v_order.company_id
        and entry_type = 'tax'
        and reference_type = 'invoice'
        and reference_id = v_invoice.id
    ) then
      insert into public.financial_ledger_entries (
        company_id, entry_type, direction, amount_cents, currency,
        reference_type, reference_id, description, metadata, created_by
      ) values (
        v_order.company_id, 'tax', 'credit', v_tax_cents, v_currency,
        'invoice', v_invoice.id, 'Tax collected',
        jsonb_build_object('restaurant_order_id', v_order.id),
        v_user_id
      );
    end if;

    update public.restaurant_orders
    set invoice_id = v_invoice.id
    where id = v_order.id
      and invoice_id is null;
  else
    select * into v_invoice
    from public.invoices
    where id = v_order.invoice_id
      and company_id = v_order.company_id
    for update;
    if v_invoice.id is null then
      update public.restaurant_orders set invoice_id = null where id = v_order.id;
      return internal.restaurant_sync_order_invoice(p_order_id);
    end if;

    if v_invoice.status not in ('paid', 'refunded', 'cancelled') then
      update public.invoices
      set subtotal_cents = v_subtotal_cents,
          tax_cents = v_tax_cents,
          discount_cents = v_discount_cents,
          total_cents = v_total_cents,
          amount = v_order.total,
          currency = v_currency,
          tax_mode = v_tax_mode,
          customer_id = coalesce(v_order.customer_id, customer_id),
          updated_at = now()
      where id = v_invoice.id;
    end if;

    if v_status = 'paid' and v_invoice.status not in ('paid', 'refunded') then
      update public.invoices
      set status = 'paid',
          paid_cents = v_total_cents,
          paid_at = coalesce(paid_at, now()),
          updated_at = now()
      where id = v_invoice.id;
    elsif v_status = 'refunded' and v_invoice.status is distinct from 'refunded' then
      update public.invoices
      set status = 'refunded',
          updated_at = now()
      where id = v_invoice.id;
    end if;
  end if;

  select * into v_invoice
  from public.invoices
  where id = coalesce(v_invoice.id, v_order.invoice_id);
  if v_invoice.id is null then
    return null;
  end if;

  if v_invoice.status not in ('paid', 'refunded') or not exists (
    select 1 from public.customer_invoice_line_items where invoice_id = v_invoice.id
  ) then
    delete from public.customer_invoice_line_items
    where invoice_id = v_invoice.id
      and company_id = v_order.company_id;

    for v_item in
      select *
      from public.restaurant_order_items
      where order_id = v_order.id
      order by sort_order, created_at, id
    loop
      v_sort := v_sort + 1;
      v_lines_cents := v_lines_cents + internal.restaurant_money_cents(v_item.line_subtotal);
      insert into public.customer_invoice_line_items (
        invoice_id, company_id, description, quantity, unit_price_cents,
        tax_cents, discount_cents, total_cents, sort_order, metadata
      ) values (
        v_invoice.id,
        v_order.company_id,
        v_item.product_name,
        v_item.quantity,
        internal.restaurant_money_cents(v_item.unit_price),
        0,
        0,
        internal.restaurant_money_cents(v_item.line_subtotal),
        v_sort,
        jsonb_build_object('restaurant_order_id', v_order.id, 'product_id', v_item.product_id)
      );
    end loop;

    if v_delivery_cents > 0 then
      v_sort := v_sort + 1;
      v_lines_cents := v_lines_cents + v_delivery_cents;
      insert into public.customer_invoice_line_items (
        invoice_id, company_id, description, quantity, unit_price_cents,
        tax_cents, discount_cents, total_cents, sort_order, metadata
      ) values (
        v_invoice.id, v_order.company_id, 'Delivery', 1,
        v_delivery_cents, 0, 0, v_delivery_cents, v_sort,
        jsonb_build_object('restaurant_order_id', v_order.id)
      );
    end if;

    if v_service_cents > 0 then
      v_sort := v_sort + 1;
      v_lines_cents := v_lines_cents + v_service_cents;
      insert into public.customer_invoice_line_items (
        invoice_id, company_id, description, quantity, unit_price_cents,
        tax_cents, discount_cents, total_cents, sort_order, metadata
      ) values (
        v_invoice.id, v_order.company_id, 'Service', 1,
        v_service_cents, 0, 0, v_service_cents, v_sort,
        jsonb_build_object('restaurant_order_id', v_order.id)
      );
    end if;

    if v_sort = 0 then
      insert into public.customer_invoice_line_items (
        invoice_id, company_id, description, quantity, unit_price_cents,
        tax_cents, discount_cents, total_cents, sort_order, metadata
      ) values (
        v_invoice.id, v_order.company_id, 'Restaurant order ' || v_order.order_number, 1,
        v_total_cents, v_tax_cents, v_discount_cents, v_total_cents, 1,
        jsonb_build_object('restaurant_order_id', v_order.id)
      );
    end if;
  end if;

  if v_paid then
    v_payment_method := case v_order.payment_method
      when 'cash' then 'cash'
      when 'terminal' then 'card'
      when 'online' then 'online'
      else 'cash'
    end;
    select id into v_payment_id
    from public.customer_payments
    where company_id = v_order.company_id
      and idempotency_key = 'restaurant-order:' || v_order.id::text;
    if v_payment_id is null then
      insert into public.customer_payments (
        company_id, invoice_id, customer_id, payment_method, amount_cents, currency,
        status, idempotency_key, metadata, paid_at, created_by
      ) values (
        v_order.company_id,
        v_invoice.id,
        v_order.customer_id,
        v_payment_method,
        v_total_cents,
        v_currency,
        case
          when v_order.payment_status = 'refunded' then 'refunded'
          when v_order.payment_status = 'partially_refunded' then 'partially_refunded'
          else 'completed'
        end,
        'restaurant-order:' || v_order.id::text,
        jsonb_build_object('restaurant_order_id', v_order.id, 'order_number', v_order.order_number),
        now(),
        v_user_id
      )
      returning id into v_payment_id;

      insert into public.financial_ledger_entries (
        company_id, entry_type, direction, amount_cents, currency,
        reference_type, reference_id, description, metadata, created_by
      ) values (
        v_order.company_id, 'payment', 'credit', v_total_cents, v_currency,
        'payment', v_payment_id, 'Payment received',
        jsonb_build_object('restaurant_order_id', v_order.id, 'invoice_id', v_invoice.id),
        v_user_id
      );
    elsif v_order.payment_status in ('refunded', 'partially_refunded') then
      update public.customer_payments
      set status = v_order.payment_status,
          updated_at = now()
      where id = v_payment_id
        and status is distinct from v_order.payment_status;
    end if;

    if v_order.payment_status = 'refunded' and not exists (
      select 1
      from public.financial_ledger_entries
      where company_id = v_order.company_id
        and entry_type = 'refund'
        and reference_type = 'payment'
        and reference_id = v_payment_id
    ) then
      insert into public.financial_ledger_entries (
        company_id, entry_type, direction, amount_cents, currency,
        reference_type, reference_id, description, metadata, created_by
      ) values (
        v_order.company_id, 'refund', 'debit', v_total_cents, v_currency,
        'payment', v_payment_id, 'Refund processed',
        jsonb_build_object('restaurant_order_id', v_order.id, 'invoice_id', v_invoice.id),
        v_user_id
      );
    end if;
  end if;

  return v_invoice.id;
end;
$$;

revoke all on function internal.restaurant_sync_order_invoice(uuid) from public, anon, authenticated;
revoke all on function internal.restaurant_invoice_actor(public.restaurant_orders) from public, anon, authenticated;
revoke all on function internal.restaurant_money_cents(numeric) from public, anon, authenticated;

create or replace function internal.restaurant_orders_sync_invoice()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  if coalesce(current_setting('valueor.restaurant_invoice_sync', true), '') = '1' then
    return new;
  end if;
  perform set_config('valueor.restaurant_invoice_sync', '1', true);
  perform internal.restaurant_sync_order_invoice(new.id);
  perform set_config('valueor.restaurant_invoice_sync', '', true);
  return new;
end;
$$;

create or replace function internal.restaurant_order_items_sync_invoice()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order_id uuid := coalesce(new.order_id, old.order_id);
begin
  if coalesce(current_setting('valueor.restaurant_invoice_sync', true), '') = '1' then
    return coalesce(new, old);
  end if;
  perform set_config('valueor.restaurant_invoice_sync', '1', true);
  perform internal.restaurant_sync_order_invoice(v_order_id);
  perform set_config('valueor.restaurant_invoice_sync', '', true);
  return coalesce(new, old);
end;
$$;

drop trigger if exists restaurant_orders_sync_invoice on public.restaurant_orders;
create trigger restaurant_orders_sync_invoice
after insert or update of status, payment_status, payment_method, subtotal, delivery_fee, tax_amount, total, customer_id, currency
on public.restaurant_orders
for each row
execute function internal.restaurant_orders_sync_invoice();

drop trigger if exists restaurant_order_items_sync_invoice on public.restaurant_order_items;
create trigger restaurant_order_items_sync_invoice
after insert or update or delete
on public.restaurant_order_items
for each row
execute function internal.restaurant_order_items_sync_invoice();

do $$
declare
  v_order_id uuid;
begin
  perform set_config('valueor.restaurant_invoice_sync', '1', true);
  for v_order_id in
    select id
    from public.restaurant_orders
    where status <> 'cancelled'
    order by created_at, id
  loop
    perform internal.restaurant_sync_order_invoice(v_order_id);
  end loop;
  perform set_config('valueor.restaurant_invoice_sync', '', true);
end;
$$;

