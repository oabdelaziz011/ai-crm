-- Super admin tenant reads stay inside the active company.
-- Platform company administration keeps a separate platform scope.
-- Menu photos copy by product lineage, not by item name.

create or replace function internal.super_admin_platform_scope()
returns boolean
language sql
stable
security definer
set search_path to internal, public
as $$
  select internal.is_super_admin() and not internal.company_workspace_active();
$$;

revoke all on function internal.super_admin_platform_scope() from public, anon;
grant execute on function internal.super_admin_platform_scope() to authenticated, service_role;

do $$
declare
  policy_row record;
  using_sql text;
  check_sql text;
  platform_tables text[] := array[
    'companies',
    'profiles',
    'roles',
    'permissions',
    'role_permissions',
    'company_subscriptions',
    'subscription_plans',
    'platform_admin_contexts',
    'communication_channels'
  ];
begin
  perform set_config('search_path', 'public, extensions', true);

  for policy_row in
    select
      n.nspname as schema_name,
      c.relname as table_name,
      p.polname as policy_name,
      pg_get_expr(p.polqual, p.polrelid) as using_expr,
      pg_get_expr(p.polwithcheck, p.polrelid) as check_expr
    from pg_policy p
    join pg_class c on c.oid = p.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and (
        coalesce(pg_get_expr(p.polqual, p.polrelid), '') like '%super_admin_cross_company%'
        or coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') like '%super_admin_cross_company%'
        or coalesce(pg_get_expr(p.polqual, p.polrelid), '') like '%is_super_admin%'
        or coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') like '%is_super_admin%'
      )
  loop
    using_sql := policy_row.using_expr;
    check_sql := policy_row.check_expr;

    if policy_row.table_name = any(platform_tables) or policy_row.table_name like 'platform_%' then
      if using_sql is not null then
        using_sql := replace(using_sql, 'internal.super_admin_cross_company()', 'internal.super_admin_platform_scope()');
        using_sql := replace(using_sql, 'super_admin_cross_company()', 'internal.super_admin_platform_scope()');
        using_sql := replace(using_sql, 'internal.is_super_admin()', 'internal.super_admin_platform_scope()');
        using_sql := replace(using_sql, 'public.is_super_admin()', 'internal.super_admin_platform_scope()');
        using_sql := replace(using_sql, 'is_super_admin()', 'internal.super_admin_platform_scope()');
      end if;
      if check_sql is not null then
        check_sql := replace(check_sql, 'internal.super_admin_cross_company()', 'internal.super_admin_platform_scope()');
        check_sql := replace(check_sql, 'super_admin_cross_company()', 'internal.super_admin_platform_scope()');
        check_sql := replace(check_sql, 'internal.is_super_admin()', 'internal.super_admin_platform_scope()');
        check_sql := replace(check_sql, 'public.is_super_admin()', 'internal.super_admin_platform_scope()');
        check_sql := replace(check_sql, 'is_super_admin()', 'internal.super_admin_platform_scope()');
      end if;
    else
      if using_sql is not null then
        using_sql := replace(using_sql, 'internal.super_admin_cross_company()', 'false');
        using_sql := replace(using_sql, 'super_admin_cross_company()', 'false');
        using_sql := replace(using_sql, 'internal.is_super_admin()', 'false');
        using_sql := replace(using_sql, 'public.is_super_admin()', 'false');
        using_sql := replace(using_sql, 'is_super_admin()', 'false');
      end if;
      if check_sql is not null then
        check_sql := replace(check_sql, 'internal.super_admin_cross_company()', 'false');
        check_sql := replace(check_sql, 'super_admin_cross_company()', 'false');
        check_sql := replace(check_sql, 'internal.is_super_admin()', 'false');
        check_sql := replace(check_sql, 'public.is_super_admin()', 'false');
        check_sql := replace(check_sql, 'is_super_admin()', 'false');
      end if;
    end if;

    if using_sql is not distinct from policy_row.using_expr
       and check_sql is not distinct from policy_row.check_expr then
      continue;
    end if;

    if using_sql is not null and check_sql is not null then
      execute format(
        'alter policy %I on %I.%I using (%s) with check (%s)',
        policy_row.policy_name,
        policy_row.schema_name,
        policy_row.table_name,
        using_sql,
        check_sql
      );
    elsif using_sql is not null then
      execute format(
        'alter policy %I on %I.%I using (%s)',
        policy_row.policy_name,
        policy_row.schema_name,
        policy_row.table_name,
        using_sql
      );
    elsif check_sql is not null then
      execute format(
        'alter policy %I on %I.%I with check (%s)',
        policy_row.policy_name,
        policy_row.schema_name,
        policy_row.table_name,
        check_sql
      );
    end if;
  end loop;
end $$;

create or replace function internal.super_admin_cross_company()
returns boolean
language sql
stable
security definer
set search_path to internal, public
as $$
  select false;
$$;

create or replace function internal.company_has_permission(
  p_company_id uuid,
  p_permission text
)
returns boolean
language sql
stable
security definer
set search_path to internal, public
as $$
  select
    auth.role() = 'authenticated'
    and p_company_id is not null
    and p_company_id = public.current_company_id()
    and (
      internal.is_super_admin()
      or (
        public.user_has_permission(p_permission)
        and public.permission_available_to_company(p_company_id, p_permission)
      )
    );
$$;

create or replace function public.has_company_permission(
  p_company_id uuid,
  p_code text
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    p_company_id is not null
    and p_company_id = public.current_company_id()
    and nullif(trim(p_code), '') is not null
    and (
      public.is_super_admin()
      or (
        public.user_has_permission(p_code)
        and public.permission_available_to_company(p_company_id, p_code)
      )
    );
$$;

create or replace function public.restaurant_pos_customer_search(
  p_company_id uuid,
  p_query text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_rows jsonb;
begin
  if p_company_id is null then
    raise exception 'company_required';
  end if;
  if coalesce(auth.role(), '') <> 'service_role' then
    if p_company_id is distinct from internal.current_company_id()
       or not internal.company_has_permission(p_company_id, 'restaurant.pos.manage') then
      raise exception 'restaurant_pos_forbidden';
    end if;
  end if;
  if not public.is_feature_enabled(p_company_id, 'restaurants') then
    return '[]'::jsonb;
  end if;
  if v_query is null or char_length(v_query) < 2 then
    return '[]'::jsonb;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', matched.id,
    'name', matched.name,
    'phone', matched.phone,
    'governorate', matched.governorate,
    'city_area', matched.city_area,
    'address', matched.address,
    'notes', matched.notes
  ) order by matched.name), '[]'::jsonb)
    into v_rows
  from (
    select
      c.id,
      c.name,
      coalesce(nullif(btrim(c.phone), ''), nullif(btrim(c.phone_e164), ''), nullif(btrim(c.phone_national), '')) as phone,
      coalesce(nullif(btrim(c.delivery_governorate), ''), '') as governorate,
      coalesce(nullif(btrim(c.delivery_city_area), ''), '') as city_area,
      coalesce(nullif(btrim(c.delivery_address), ''), '') as address,
      coalesce(nullif(btrim(c.notes), ''), '') as notes
    from public.customers c
    where c.company_id = p_company_id
      and (
        c.name ilike '%' || replace(replace(v_query, '%', ''), '_', '') || '%'
        or coalesce(c.phone, '') ilike '%' || replace(replace(v_query, '%', ''), '_', '') || '%'
        or coalesce(c.phone_e164, '') ilike '%' || replace(replace(v_query, '%', ''), '_', '') || '%'
        or coalesce(c.phone_national, '') ilike '%' || replace(replace(v_query, '%', ''), '_', '') || '%'
      )
    order by c.name
    limit 8
  ) matched;

  return coalesce(v_rows, '[]'::jsonb);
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
  v_table_name text;
begin
  v_company_id := internal.current_company_id();
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.orders.view')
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
    and company_id = v_company_id;
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;
  if not internal.company_has_permission(v_order.company_id, 'restaurant.orders.manage')
     and not internal.restaurant_branch_in_scope(v_order.branch_id) then
    raise exception 'order_not_found';
  end if;

  select t.name into v_table_name
  from public.restaurant_tables t
  where t.id = v_order.table_id;

  return jsonb_build_object(
    'order', to_jsonb(v_order) || jsonb_build_object('table_name', coalesce(v_table_name, '')),
    'items', coalesce((
      select jsonb_agg(to_jsonb(i) order by i.sort_order, i.created_at, i.id)
      from public.restaurant_order_items i
      where i.order_id = v_order.id
        and i.company_id = v_order.company_id
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.restaurant_menu_item_image_save(
  p_product_id uuid,
  p_image_urls text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_product public.catalog_products;
  v_live uuid;
  v_urls text[] := coalesce(p_image_urls, '{}'::text[]);
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit') then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if not internal.restaurant_module_enabled(v_company_id) then
    raise exception 'module_disabled';
  end if;

  update public.catalog_products
  set image_urls = v_urls,
      metadata = case
        when coalesce(array_length(v_urls, 1), 0) = 0
          then coalesce(metadata, '{}'::jsonb) || jsonb_build_object('restaurant_menu_image', 'cleared')
        else coalesce(metadata, '{}'::jsonb) - 'restaurant_menu_image'
      end,
      updated_by = auth.uid(),
      updated_at = now()
  where id = p_product_id
    and company_id = v_company_id
    and product_type = 'restaurant_menu'
    and deleted_at is null
  returning * into v_product;
  if v_product.id is null then raise exception 'item_forbidden'; end if;

  v_live := internal.restaurant_menu_live_product_id(p_product_id);
  if v_live is not null and v_live <> p_product_id then
    update public.catalog_products
    set image_urls = v_urls,
        metadata = case
          when coalesce(array_length(v_urls, 1), 0) = 0
            then coalesce(metadata, '{}'::jsonb) || jsonb_build_object('restaurant_menu_image', 'cleared')
          else coalesce(metadata, '{}'::jsonb) - 'restaurant_menu_image'
        end,
        updated_by = auth.uid(),
        updated_at = now()
    where id = v_live
      and company_id = v_company_id
      and product_type = 'restaurant_menu'
      and deleted_at is null;
  elsif v_live = p_product_id then
    update public.catalog_products draft
    set image_urls = v_urls,
        metadata = case
          when coalesce(array_length(v_urls, 1), 0) = 0
            then coalesce(draft.metadata, '{}'::jsonb) || jsonb_build_object('restaurant_menu_image', 'cleared')
          else coalesce(draft.metadata, '{}'::jsonb) - 'restaurant_menu_image'
        end,
        updated_at = now()
    from public.restaurant_item_profiles p
    join public.restaurant_menu_versions v on v.id = p.menu_version_id
    where draft.id = p.product_id
      and draft.company_id = v_company_id
      and draft.deleted_at is null
      and v.status in ('draft', 'review')
      and draft.metadata->>'restaurant_menu_cloned_from' = p_product_id::text;
  end if;

  return jsonb_build_object('product', to_jsonb(v_product));
end;
$$;

create or replace function public.restaurant_pos_order_board(
  p_branch_id uuid,
  p_limit integer default 100
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 100);
  v_rows jsonb;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if p_branch_id is null then
    raise exception 'branch_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.pos.manage')
     and not internal.company_has_permission(v_company_id, 'restaurant.orders.view')
     and not internal.company_has_permission(v_company_id, 'restaurant.orders.manage') then
    raise exception 'restaurant_orders_forbidden';
  end if;
  if not internal.restaurant_branch_in_scope(p_branch_id) then
    raise exception 'restaurant_orders_forbidden';
  end if;

  select coalesce(jsonb_agg(row_data order by created_at desc), '[]'::jsonb)
    into v_rows
  from (
    select
      o.created_at,
      jsonb_build_object(
        'id', o.id,
        'order_number', o.order_number,
        'display_number', o.display_number,
        'display_date', o.display_date,
        'order_type', coalesce(o.order_type, case when o.fulfillment_method = 'delivery' then 'delivery' else 'takeaway' end),
        'status', o.status,
        'payment_status', o.payment_status,
        'subtotal', o.subtotal,
        'discount_amount', coalesce((o.pricing_breakdown->>'discount_amount')::numeric, 0),
        'service_amount', coalesce((o.pricing_breakdown->>'service_amount')::numeric, 0),
        'delivery_fee', o.delivery_fee,
        'tax_amount', o.tax_amount,
        'total', o.total,
        'currency', btrim(o.currency),
        'created_at', o.created_at,
        'guest_name', coalesce(nullif(btrim(o.guest_contact->>'name'), ''), ''),
        'guest_phone', coalesce(nullif(btrim(o.guest_contact->>'phone'), ''), ''),
        'table_name', coalesce(tbl.name, ''),
        'items', coalesce((
          select jsonb_agg(jsonb_build_object(
            'product_id', i.product_id,
            'name', i.product_name,
            'quantity', i.quantity,
            'unit_price', i.unit_price,
            'line_subtotal', i.line_subtotal,
            'size', coalesce(i.variant_snapshot->>'name', ''),
            'extras', coalesce((
              select jsonb_agg(btrim(mod->>'name') order by ord)
              from jsonb_array_elements(coalesce(i.modifiers_snapshot, '[]'::jsonb)) with ordinality as extra(mod, ord)
              where btrim(coalesce(mod->>'name', '')) <> ''
            ), '[]'::jsonb),
            'image_url', coalesce(
              (
                select img
                from public.catalog_products p
                cross join lateral unnest(coalesce(p.image_urls, '{}'::text[])) as img
                where p.id = coalesce(internal.restaurant_menu_current_published_product_id(i.product_id), i.product_id)
                  and btrim(img) <> ''
                limit 1
              ),
              (
                select img
                from public.catalog_products p
                cross join lateral unnest(coalesce(p.image_urls, '{}'::text[])) as img
                where p.id = i.product_id
                  and btrim(img) <> ''
                limit 1
              )
            )
          ) order by i.sort_order, i.created_at, i.id)
          from public.restaurant_order_items i
          where i.order_id = o.id
            and i.company_id = o.company_id
        ), '[]'::jsonb)
      ) as row_data
    from public.restaurant_orders o
    left join public.restaurant_tables tbl on tbl.id = o.table_id
    where o.company_id = v_company_id
      and o.branch_id = p_branch_id
    order by o.created_at desc
    limit v_limit
  ) listed;

  return coalesce(v_rows, '[]'::jsonb);
end;
$$;

revoke all on function public.restaurant_pos_order_board(uuid, integer) from public, anon;
grant execute on function public.restaurant_pos_order_board(uuid, integer) to authenticated, service_role;

revoke all on function public.restaurant_pos_customer_search(uuid, text) from public, anon;
grant execute on function public.restaurant_pos_customer_search(uuid, text) to authenticated, service_role;
revoke all on function public.restaurant_order_get(uuid) from public, anon;
grant execute on function public.restaurant_order_get(uuid) to authenticated, service_role;
revoke all on function public.restaurant_menu_item_image_save(uuid, text[]) from public, anon;
grant execute on function public.restaurant_menu_item_image_save(uuid, text[]) to authenticated, service_role;
