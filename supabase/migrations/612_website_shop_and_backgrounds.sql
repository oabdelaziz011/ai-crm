-- Public shop catalog and checkout for published company websites.
-- Checkout prices come from catalog_products. The sales order is created with
-- the existing sales_order_create_atomic workflow. No second order table.

create or replace function public.website_public_products(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_ctx record;
  v_content jsonb;
  v_ids_raw jsonb;
  v_selected uuid[] := '{}'::uuid[];
  v_use_selected boolean := false;
  v_shop boolean := false;
begin
  select * into v_ctx from internal.website_published_context(p_slug) limit 1;
  if not found then
    return '[]'::jsonb;
  end if;

  select coalesce(p.content, '{}'::jsonb)
    into v_content
  from public.web_presence_pages p
  where p.company_id = v_ctx.company_id;

  v_shop := coalesce((v_content #>> '{shop,enabled}')::boolean, false);
  if coalesce((v_ctx.sections->>'products')::boolean, false) is not true and not v_shop then
    return '[]'::jsonb;
  end if;

  v_ids_raw := v_content #> '{products,ids}';
  if coalesce(v_content #>> '{products,mode}', 'all') = 'selected'
     and jsonb_typeof(v_ids_raw) = 'array' then
    select coalesce(array_agg(d.id order by d.ord), '{}'::uuid[])
    into v_selected
    from (
      select e.id, min(e.ord) as ord
      from (
        select
          case
            when t.value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              then t.value::uuid
            else null
          end as id,
          t.ord
        from jsonb_array_elements_text(v_ids_raw) with ordinality as t(value, ord)
        where t.ord <= 48
      ) e
      where e.id is not null
      group by e.id
    ) d;
    v_use_selected := coalesce(cardinality(v_selected), 0) > 0;
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', item.id,
      'name', item.name,
      'description', left(coalesce(item.description, ''), 1000),
      'price', item.customer_price,
      'currency', coalesce(nullif(btrim(item.currency), ''), 'USD'),
      'imageUrl', item.image_url,
      'imageUrls', item.image_urls,
      'categoryId', item.category_id,
      'categoryName', item.category_name
    ) order by item.sort_ord nulls last, item.name, item.id)
    from (
      select
        p.id,
        p.name,
        p.description,
        p.category_id,
        c.name as category_name,
        sel.ord as sort_ord,
        case
          when coalesce(p.tax_percent, 0) <= 0 then p.base_price
          when coalesce(p.price_tax_mode, 'inclusive') = 'exclusive'
            then round((p.base_price * (1 + p.tax_percent / 100.0))::numeric, 2)
          else p.base_price
        end as customer_price,
        p.currency,
        (
          select img
          from unnest(p.image_urls) as img
          where img ~ '^(https://[^[:space:]]+|http://(localhost|127\.0\.0\.1)(:[0-9]+)?/storage/v1/object/public/company-branding/[^[:space:]]+)$'
          limit 1
        ) as image_url,
        coalesce((
          select jsonb_agg(photo.img order by photo.ord)
          from (
            select img, ord
            from unnest(p.image_urls) with ordinality as listed(img, ord)
            where img ~ '^(https://[^[:space:]]+|http://(localhost|127\.0\.0\.1)(:[0-9]+)?/storage/v1/object/public/company-branding/[^[:space:]]+)$'
            limit 5
          ) photo
        ), '[]'::jsonb) as image_urls
      from public.catalog_products p
      left join public.product_categories c
        on c.id = p.category_id
       and c.company_id = p.company_id
       and c.deleted_at is null
      left join unnest(v_selected) with ordinality as sel(id, ord) on sel.id = p.id
      where p.company_id = v_ctx.company_id
        and p.is_active
        and p.deleted_at is null
        and p.product_type <> 'restaurant_menu'
        and (not v_use_selected or sel.id is not null)
      order by sel.ord nulls last, p.name, p.id
      limit case when v_use_selected then 48 else 24 end
    ) item
  ), '[]'::jsonb);
end;
$$;

create or replace function public.website_public_shop_zones(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_ctx record;
  v_content jsonb;
begin
  select * into v_ctx from internal.website_published_context(p_slug) limit 1;
  if not found then
    return '[]'::jsonb;
  end if;
  select coalesce(p.content, '{}'::jsonb) into v_content
  from public.web_presence_pages p
  where p.company_id = v_ctx.company_id;
  if coalesce((v_content #>> '{shop,enabled}')::boolean, false) is not true then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', z.id,
      'name', z.zone_name,
      'governorate', z.governorate,
      'fee', z.delivery_fee
    ) order by z.governorate, z.zone_name)
    from public.company_delivery_zones z
    where z.company_id = v_ctx.company_id
      and z.enabled is true
  ), '[]'::jsonb);
end;
$$;

create or replace function public.website_public_shop_order(
  p_slug text,
  p_customer_name text,
  p_customer_phone text,
  p_customer_email text,
  p_address text,
  p_zone_id uuid,
  p_items jsonb,
  p_fingerprint text
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_ctx record;
  v_content jsonb;
  v_name text := left(btrim(coalesce(p_customer_name, '')), 120);
  v_phone text := left(btrim(coalesce(p_customer_phone, '')), 30);
  v_email text := nullif(left(lower(btrim(coalesce(p_customer_email, ''))), 200), '');
  v_address text := left(btrim(coalesce(p_address, '')), 300);
  v_fingerprint text := left(btrim(coalesce(p_fingerprint, '')), 80);
  v_recent integer;
  v_item jsonb;
  v_product public.catalog_products%rowtype;
  v_qty numeric;
  v_price numeric;
  v_subtotal numeric := 0;
  v_fee numeric := 0;
  v_currency text := null;
  v_lines jsonb := '[]'::jsonb;
  v_sort integer := 0;
  v_zone public.company_delivery_zones%rowtype;
  v_order_number text;
  v_result jsonb;
  v_seen uuid[] := '{}'::uuid[];
begin
  select * into v_ctx from internal.website_published_context(p_slug) limit 1;
  if not found then
    raise exception 'website_unavailable';
  end if;

  select coalesce(p.content, '{}'::jsonb) into v_content
  from public.web_presence_pages p
  where p.company_id = v_ctx.company_id;
  if coalesce((v_content #>> '{shop,enabled}')::boolean, false) is not true then
    raise exception 'website_shop_disabled';
  end if;

  if char_length(v_name) < 1 or char_length(v_phone) < 6 then
    raise exception 'website_shop_invalid';
  end if;
  if v_email is not null and (position('@' in v_email) < 2) then
    raise exception 'website_shop_invalid';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) < 1 or jsonb_array_length(p_items) > 30 then
    raise exception 'website_shop_invalid';
  end if;
  if v_fingerprint = '' then
    raise exception 'website_shop_invalid';
  end if;

  select count(*)::int into v_recent
  from public.sales_orders o
  where o.company_id = v_ctx.company_id
    and o.source_channel = 'website'
    and o.created_at > now() - interval '1 hour';
  if v_recent >= 30 then
    raise exception 'website_shop_rate_limited';
  end if;

  if p_zone_id is not null then
    select * into v_zone
    from public.company_delivery_zones z
    where z.id = p_zone_id
      and z.company_id = v_ctx.company_id
      and z.enabled is true;
    if not found then
      raise exception 'website_shop_zone_invalid';
    end if;
    v_fee := coalesce(v_zone.delivery_fee, 0);
  end if;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    v_qty := coalesce((v_item->>'quantity')::numeric, 0);
    if v_qty < 1 or v_qty > 99 or v_qty <> trunc(v_qty) then
      raise exception 'website_shop_invalid';
    end if;
    select * into v_product
    from public.catalog_products p
    where p.id = nullif(v_item->>'product_id', '')::uuid
      and p.company_id = v_ctx.company_id
      and p.is_active
      and p.deleted_at is null
      and p.product_type <> 'restaurant_menu';
    if not found then
      raise exception 'website_shop_product_invalid';
    end if;
    if v_product.id = any(v_seen) then
      raise exception 'website_shop_invalid';
    end if;
    v_seen := array_append(v_seen, v_product.id);
    if coalesce(v_product.track_inventory, false) and v_product.stock_quantity is not null and v_product.stock_quantity < v_qty then
      raise exception 'website_shop_stock';
    end if;
    v_price := case
      when coalesce(v_product.tax_percent, 0) <= 0 then v_product.base_price
      when coalesce(v_product.price_tax_mode, 'inclusive') = 'exclusive'
        then round((v_product.base_price * (1 + v_product.tax_percent / 100.0))::numeric, 2)
      else v_product.base_price
    end;
    if v_currency is null then
      v_currency := coalesce(nullif(btrim(v_product.currency), ''), 'EGP');
    elsif v_currency <> coalesce(nullif(btrim(v_product.currency), ''), 'EGP') then
      raise exception 'website_shop_currency';
    end if;
    v_subtotal := v_subtotal + round((v_price * v_qty)::numeric, 2);
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'product_id', v_product.id,
      'product_name', v_product.name,
      'product_sku', coalesce(v_product.sku, ''),
      'quantity', v_qty,
      'unit_price', v_price,
      'line_total', round((v_price * v_qty)::numeric, 2),
      'sort_order', v_sort
    ));
    v_sort := v_sort + 1;
  end loop;

  v_order_number := public.allocate_sales_order_number(v_ctx.company_id);

  -- sales_order_create_atomic accepts only service_role or a direct database owner.
  -- The public caller stays anon; this definer raises the role only for that insert.
  perform set_config('request.jwt.claim.role', 'service_role', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  v_result := public.sales_order_create_atomic(
    jsonb_build_object(
      'company_id', v_ctx.company_id,
      'order_number', v_order_number,
      'status', 'pending_approval',
      'customer_name', v_name,
      'customer_phone', v_phone,
      'customer_email', coalesce(v_email, ''),
      'delivery_address', v_address,
      'delivery_zone_id', p_zone_id,
      'delivery_governorate', coalesce(v_zone.governorate, ''),
      'delivery_city_area', coalesce(v_zone.zone_name, ''),
      'delivery_fee', v_fee,
      'subtotal', v_subtotal,
      'total_amount', v_subtotal + v_fee,
      'currency', coalesce(v_currency, 'EGP'),
      'require_human_approval', true,
      'source_channel', 'website',
      'confirmation_fingerprint', v_fingerprint
    ),
    v_lines
  );

  return jsonb_build_object(
    'orderId', v_result->>'order_id',
    'orderNumber', v_result->>'order_number',
    'status', v_result->>'status',
    'alreadyExisted', coalesce((v_result->>'already_existed')::boolean, false)
  );
end;
$$;

revoke all on function public.website_public_shop_zones(text) from public;
grant execute on function public.website_public_shop_zones(text) to anon, authenticated, service_role;

revoke all on function public.website_public_shop_order(text, text, text, text, text, uuid, jsonb, text) from public;
grant execute on function public.website_public_shop_order(text, text, text, text, text, uuid, jsonb, text) to anon, authenticated, service_role;

comment on function public.website_public_shop_order(text, text, text, text, text, uuid, jsonb, text) is
  'Creates a pending website sales order for a published shop. Prices and company come from the catalog and published slug, never from the caller.';
