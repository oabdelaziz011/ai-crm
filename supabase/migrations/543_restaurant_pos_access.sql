-- =============================================================================
-- 543 — Restaurant POS operational access (Phase 7)
-- =============================================================================
-- Cashiers with restaurant.pos.manage can browse the published menu, keep a POS
-- cart, list assigned branches, record an external terminal payment, and see
-- orders only for branches in their scope. Payment credentials stay hidden.
-- =============================================================================

create or replace function public.restaurant_accessible_branches()
returns table (
  id uuid,
  name text,
  timezone text,
  latitude numeric,
  longitude numeric
)
language sql
stable
security definer
set search_path = public, internal
as $$
  select b.id, b.name, b.timezone, b.latitude, b.longitude
  from public.branches b
  where b.deleted_at is null
    and b.company_id = internal.current_company_id()
    and (
      internal.restaurant_can_access_branch(b.id)
      or (
        internal.restaurant_branch_in_scope(b.id)
        and (
          internal.company_has_permission(b.company_id, 'restaurant.pos.manage')
          or internal.company_has_permission(b.company_id, 'restaurant.tables.view')
          or internal.company_has_permission(b.company_id, 'restaurant.tables.manage')
          or internal.company_has_permission(b.company_id, 'restaurant.kitchen.view')
          or internal.company_has_permission(b.company_id, 'restaurant.kitchen.manage')
          or internal.company_has_permission(b.company_id, 'restaurant.orders.view')
          or internal.company_has_permission(b.company_id, 'restaurant.orders.manage')
          or internal.company_has_permission(b.company_id, 'restaurant.delivery.assign')
          or internal.company_has_permission(b.company_id, 'restaurant.drivers.view')
          or internal.company_has_permission(b.company_id, 'restaurant.reports.view')
        )
      )
    )
  order by b.name;
$$;

create or replace function internal.restaurant_cart_load(
  p_cart_id uuid,
  p_session_key text,
  p_lock boolean,
  p_level text
)
returns public.restaurant_carts
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_company_id uuid;
  v_setting text;
  v_session_ok boolean;
  v_staff_ok boolean;
begin
  if p_level not in ('view', 'mutate') then
    raise exception 'invalid_access_level';
  end if;

  if coalesce(p_lock, false) then
    select * into v_cart
    from public.restaurant_carts
    where id = p_cart_id
    for update;
  else
    select * into v_cart
    from public.restaurant_carts
    where id = p_cart_id;
  end if;

  if v_cart.id is null then
    raise exception 'cart_not_found';
  end if;

  if auth.role() = 'service_role' then
    if p_session_key is not null
       and v_cart.session_key is not null
       and p_session_key = v_cart.session_key then
      return v_cart;
    end if;
    v_setting := nullif(current_setting('valueor.company_id', true), '');
    if v_setting ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       and v_setting::uuid = v_cart.company_id then
      return v_cart;
    end if;
    raise exception 'cart_forbidden';
  end if;

  v_company_id := internal.current_company_id();
  if not internal.super_admin_cross_company()
     and (v_company_id is null or v_cart.company_id <> v_company_id) then
    raise exception 'cart_forbidden';
  end if;

  v_session_ok := p_session_key is not null
    and v_cart.session_key is not null
    and p_session_key = v_cart.session_key;

  v_staff_ok := internal.super_admin_cross_company()
    or (
      p_level = 'view'
      and (
        internal.company_has_permission(v_cart.company_id, 'restaurant.orders.view')
        or internal.company_has_permission(v_cart.company_id, 'restaurant.orders.manage')
        or (
          v_cart.source_channel = 'pos'
          and internal.company_has_permission(v_cart.company_id, 'restaurant.pos.manage')
        )
      )
    )
    or (
      p_level = 'mutate'
      and (
        internal.company_has_permission(v_cart.company_id, 'restaurant.orders.manage')
        or (
          v_cart.source_channel = 'pos'
          and internal.company_has_permission(v_cart.company_id, 'restaurant.pos.manage')
        )
      )
    );

  if v_staff_ok and not internal.super_admin_cross_company()
     and not internal.restaurant_branch_in_scope(v_cart.branch_id) then
    v_staff_ok := false;
  end if;

  if not v_session_ok and not v_staff_ok then
    raise exception 'cart_forbidden';
  end if;

  return v_cart;
end;
$$;

create or replace function public.restaurant_order_get(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_order public.restaurant_orders;
begin
  v_company_id := internal.current_company_id();
  if v_company_id is null and not internal.super_admin_cross_company() then
    raise exception 'company_required';
  end if;
  if not internal.super_admin_cross_company()
     and not internal.company_has_permission(v_company_id, 'restaurant.orders.view')
     and not internal.company_has_permission(v_company_id, 'restaurant.orders.manage')
     and not internal.company_has_permission(v_company_id, 'restaurant.pos.manage')
     and not internal.company_has_permission(v_company_id, 'restaurant.receipts.print')
     and not internal.company_has_permission(v_company_id, 'restaurant.kitchen.view')
     and not internal.company_has_permission(v_company_id, 'restaurant.delivery.assign') then
    raise exception 'restaurant_orders_forbidden';
  end if;

  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and company_id = coalesce(v_company_id, company_id);
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;
  if not internal.super_admin_cross_company()
     and not internal.company_has_permission(v_order.company_id, 'restaurant.orders.manage')
     and not internal.restaurant_branch_in_scope(v_order.branch_id) then
    raise exception 'order_not_found';
  end if;
  return jsonb_build_object(
    'order', to_jsonb(v_order),
    'items', coalesce((
      select jsonb_agg(to_jsonb(i) order by i.sort_order, i.created_at, i.id)
      from public.restaurant_order_items i
      where i.order_id = v_order.id
        and i.company_id = v_order.company_id
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.restaurant_order_list(p_limit integer default 50)
returns setof public.restaurant_orders
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
begin
  v_company_id := internal.current_company_id();
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.super_admin_cross_company()
     and not internal.company_has_permission(v_company_id, 'restaurant.orders.view')
     and not internal.company_has_permission(v_company_id, 'restaurant.orders.manage')
     and not internal.company_has_permission(v_company_id, 'restaurant.pos.manage')
     and not internal.company_has_permission(v_company_id, 'restaurant.receipts.print') then
    raise exception 'restaurant_orders_forbidden';
  end if;
  return query
  select o.*
  from public.restaurant_orders o
  where o.company_id = v_company_id
    and (
      internal.super_admin_cross_company()
      or internal.company_has_permission(v_company_id, 'restaurant.orders.manage')
      or internal.restaurant_branch_in_scope(o.branch_id)
    )
  order by o.created_at desc
  limit v_limit;
end;
$$;

create or replace function public.restaurant_order_record_terminal_payment(
  p_order_id uuid,
  p_reference text
)
returns public.restaurant_orders
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_reference text := nullif(btrim(coalesce(p_reference, '')), '');
  v_from text;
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
    array['restaurant.payments.manage', 'restaurant.pos.manage'],
    'restaurant_payments_forbidden'
  );
  if v_reference is null or char_length(v_reference) > 120 then
    raise exception 'invalid_reference';
  end if;
  if v_order.payment_status = 'paid' and v_order.payment_method = 'terminal' and exists (
    select 1 from public.restaurant_payment_events e
    where e.order_id = v_order.id and e.event_type = 'terminal_recorded'
      and e.payload->>'reference' = v_reference
  ) then
    return v_order;
  end if;
  if v_order.status = 'cancelled' then
    raise exception 'order_cancelled';
  end if;
  if v_order.total <= 0 then
    raise exception 'nothing_to_pay';
  end if;
  if v_order.payment_status = 'processing' then
    raise exception 'online_payment_in_progress';
  end if;
  if v_order.payment_status not in ('unpaid', 'cod_pending', 'pending', 'failed', 'expired', 'cancelled') then
    raise exception 'order_already_paid';
  end if;

  v_from := v_order.payment_status;
  update public.restaurant_payment_attempts
  set status = 'cancelled'
  where order_id = v_order.id
    and status in ('pending', 'processing');

  v_order := internal.restaurant_payment_apply(v_order.id, 'paid', 'terminal');
  insert into public.restaurant_payment_events (
    company_id, order_id, event_type, from_status, to_status, amount, currency, payload, actor_id
  ) values (
    v_order.company_id, v_order.id, 'terminal_recorded', v_from, 'paid', v_order.total, v_order.currency,
    jsonb_build_object('reference', v_reference, 'provider_verified', false), auth.uid()
  );
  perform internal.restaurant_audit(
    v_order.company_id, 'UPDATE', 'restaurant_orders', v_order.id::text,
    jsonb_build_object('payment_status', 'paid', 'payment_method', 'terminal', 'provider_verified', false)
  );
  perform internal.restaurant_order_after_paid(v_order.id);
  select * into v_order from public.restaurant_orders where id = v_order.id;
  return v_order;
end;
$$;

create or replace function public.restaurant_pos_menu(
  p_company_id uuid,
  p_branch_id uuid default null,
  p_language text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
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
  v_currency := coalesce(nullif(upper(btrim(coalesce(v_settings.default_currency, ''))), ''), 'USD');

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
$$;

comment on function public.restaurant_pos_menu(uuid, uuid, text) is
  'Published restaurant menu for POS. Requires a restaurant POS, menu, or order permission. Draft versions and unpublished items are excluded. Never granted to anon.';

revoke all on function public.restaurant_pos_menu(uuid, uuid, text) from public, anon;
grant execute on function public.restaurant_pos_menu(uuid, uuid, text) to authenticated, service_role;

revoke all on function public.restaurant_accessible_branches() from public, anon;
grant execute on function public.restaurant_accessible_branches() to authenticated, service_role;

revoke all on function internal.restaurant_cart_load(uuid, text, boolean, text) from public, anon;

revoke all on function public.restaurant_order_get(uuid) from public, anon;
revoke all on function public.restaurant_order_list(integer) from public, anon;
grant execute on function public.restaurant_order_get(uuid) to authenticated, service_role;
grant execute on function public.restaurant_order_list(integer) to authenticated, service_role;

revoke all on function public.restaurant_order_record_terminal_payment(uuid, text) from public, anon;
grant execute on function public.restaurant_order_record_terminal_payment(uuid, text) to authenticated, service_role;

do $$
begin
  if has_function_privilege('anon', 'public.restaurant_pos_menu(uuid, uuid, text)', 'execute')
     or has_function_privilege('authenticated', 'internal.restaurant_cart_load(uuid, text, boolean, text)', 'execute') then
    raise exception '543 fail-closed: POS access grants are too wide';
  end if;
  if not has_function_privilege('authenticated', 'public.restaurant_pos_menu(uuid, uuid, text)', 'execute') then
    raise exception '543 fail-closed: POS menu is not executable';
  end if;
end $$;
