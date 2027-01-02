-- Product-level offers for restaurant menu items and general catalog products.
-- base_price is never rewritten. Effective selling price is computed at read and checkout time.

alter table public.catalog_products
  add column if not exists offer_enabled boolean not null default false,
  add column if not exists offer_original_price numeric(12, 2),
  add column if not exists offer_price numeric(12, 2);

alter table public.catalog_products
  drop constraint if exists catalog_products_offer_prices_check;

alter table public.catalog_products
  add constraint catalog_products_offer_prices_check check (
    (offer_original_price is null or offer_original_price >= 0)
    and (offer_price is null or offer_price >= 0)
    and (
      offer_enabled is not true
      or (
        offer_original_price is not null
        and offer_price is not null
        and offer_price < offer_original_price
      )
    )
  );

create or replace function public.catalog_offer_active(p_product_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select p.offer_enabled
      and p.offer_original_price is not null
      and p.offer_price is not null
      and p.offer_price < p.offer_original_price
    from public.catalog_products p
    where p.id = p_product_id
  ), false);
$$;

create or replace function public.catalog_offer_discount_percent(p_product_id uuid)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select case
    when public.catalog_offer_active(p_product_id) then
      round(((p.offer_original_price - p.offer_price) / p.offer_original_price) * 100, 2)
    else null
  end
  from public.catalog_products p
  where p.id = p_product_id;
$$;

create or replace function public.catalog_offer_selling_price(p_product_id uuid, p_regular numeric)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_product public.catalog_products;
  v_regular numeric(12, 2) := round(coalesce(p_regular, 0), 2);
begin
  select * into v_product from public.catalog_products where id = p_product_id;
  if not found or not public.catalog_offer_active(p_product_id) then
    return v_regular;
  end if;
  if v_regular = round(v_product.base_price, 2) then
    return round(v_product.offer_price, 2);
  end if;
  if v_product.offer_original_price is null or v_product.offer_original_price <= 0 then
    return round(v_product.offer_price, 2);
  end if;
  return round(v_regular * v_product.offer_price / v_product.offer_original_price, 2);
end;
$$;

create or replace function public.catalog_offer_original_for_regular(p_product_id uuid, p_regular numeric)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_product public.catalog_products;
  v_regular numeric(12, 2) := round(coalesce(p_regular, 0), 2);
begin
  if not public.catalog_offer_active(p_product_id) then
    return null;
  end if;
  select * into v_product from public.catalog_products where id = p_product_id;
  if v_regular = round(v_product.base_price, 2) then
    return round(v_product.offer_original_price, 2);
  end if;
  return v_regular;
end;
$$;

create or replace function public.catalog_customer_unit_price(p_product_id uuid)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_product public.catalog_products;
  v_entered numeric(12, 2);
begin
  select * into v_product from public.catalog_products where id = p_product_id;
  if not found then
    return null;
  end if;
  if v_product.subscription_price is not null and v_product.subscription_interval is not null
     and not public.catalog_offer_active(p_product_id) then
    v_entered := round(v_product.subscription_price, 2);
  else
    v_entered := public.catalog_offer_selling_price(p_product_id, v_product.base_price);
  end if;
  if coalesce(v_product.tax_percent, 0) <= 0 then
    return v_entered;
  end if;
  if coalesce(v_product.price_tax_mode, 'inclusive') = 'exclusive' then
    return round(v_entered * (1 + v_product.tax_percent / 100.0), 2);
  end if;
  return v_entered;
end;
$$;

create or replace function public.catalog_customer_original_price(p_product_id uuid)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_product public.catalog_products;
  v_entered numeric(12, 2);
begin
  if not public.catalog_offer_active(p_product_id) then
    return null;
  end if;
  select * into v_product from public.catalog_products where id = p_product_id;
  v_entered := round(v_product.offer_original_price, 2);
  if coalesce(v_product.tax_percent, 0) <= 0 then
    return v_entered;
  end if;
  if coalesce(v_product.price_tax_mode, 'inclusive') = 'exclusive' then
    return round(v_entered * (1 + v_product.tax_percent / 100.0), 2);
  end if;
  return v_entered;
end;
$$;

create or replace function public.catalog_product_offer_save(
  p_product_id uuid,
  p_enabled boolean,
  p_original_price numeric,
  p_offer_price numeric
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_product public.catalog_products;
  v_original numeric(12, 2);
  v_offer numeric(12, 2);
begin
  if v_company_id is null and not internal.super_admin_cross_company() then
    raise exception 'company_required';
  end if;

  select * into v_product
  from public.catalog_products
  where id = p_product_id
    and deleted_at is null;
  if not found then
    raise exception 'product_not_found';
  end if;
  if v_company_id is not null and v_product.company_id is distinct from v_company_id
     and not internal.super_admin_cross_company() then
    raise exception 'product_forbidden';
  end if;

  if v_product.product_type = 'restaurant_menu' then
    if not internal.company_has_permission(v_product.company_id, 'restaurant.menu.edit')
       and not internal.super_admin_cross_company() then
      raise exception 'restaurant_menu_forbidden';
    end if;
  elsif not public.company_has_permission(v_product.company_id, 'products.pricing')
     and not internal.super_admin_cross_company() then
    raise exception 'product_permission_denied: products.pricing' using errcode = '42501';
  end if;

  v_original := case when p_original_price is null then null else round(p_original_price, 2) end;
  v_offer := case when p_offer_price is null then null else round(p_offer_price, 2) end;

  if coalesce(p_enabled, false) then
    if v_original is null then
      v_original := round(v_product.base_price, 2);
    end if;
    if v_original < 0 or v_offer is null or v_offer < 0 or v_offer >= v_original then
      raise exception 'invalid_offer';
    end if;
  end if;

  update public.catalog_products
  set offer_enabled = coalesce(p_enabled, false),
      offer_original_price = v_original,
      offer_price = v_offer,
      updated_at = now()
  where id = v_product.id
    and company_id = v_product.company_id;

  return jsonb_build_object(
    'id', v_product.id,
    'offerEnabled', coalesce(p_enabled, false),
    'offerOriginalPrice', v_original,
    'offerPrice', v_offer,
    'discountPercent', public.catalog_offer_discount_percent(v_product.id),
    'basePrice', v_product.base_price
  );
end;
$$;

revoke all on function public.catalog_offer_active(uuid) from public;
revoke all on function public.catalog_offer_discount_percent(uuid) from public;
revoke all on function public.catalog_offer_selling_price(uuid, numeric) from public;
revoke all on function public.catalog_offer_original_for_regular(uuid, numeric) from public;
revoke all on function public.catalog_customer_unit_price(uuid) from public;
revoke all on function public.catalog_customer_original_price(uuid) from public;
revoke all on function public.catalog_product_offer_save(uuid, boolean, numeric, numeric) from public;

grant execute on function public.catalog_offer_active(uuid) to authenticated, service_role;
grant execute on function public.catalog_offer_discount_percent(uuid) to authenticated, service_role;
grant execute on function public.catalog_offer_selling_price(uuid, numeric) to authenticated, service_role;
grant execute on function public.catalog_offer_original_for_regular(uuid, numeric) to authenticated, service_role;
grant execute on function public.catalog_customer_unit_price(uuid) to authenticated, service_role;
grant execute on function public.catalog_customer_original_price(uuid) to authenticated, service_role;
grant execute on function public.catalog_product_offer_save(uuid, boolean, numeric, numeric) to authenticated, service_role;

create or replace function public.catalog_products_enforce_sensitive_update()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_archive boolean;
  v_content_changed boolean;
  v_price_changed boolean;
begin
  if auth.role() is distinct from 'authenticated' then
    return new;
  end if;

  if old.product_type = 'restaurant_menu'
     and new.product_type = 'restaurant_menu'
     and new.company_id is not distinct from old.company_id
     and public.company_has_permission(old.company_id, 'restaurant.menu.edit') then
    return new;
  end if;

  v_archive := new.deleted_at is distinct from old.deleted_at and new.deleted_at is not null;
  v_price_changed :=
    new.base_price is distinct from old.base_price
    or new.cost is distinct from old.cost
    or new.margin_percent is distinct from old.margin_percent
    or new.subscription_price is distinct from old.subscription_price
    or new.currency is distinct from old.currency
    or new.subscription_interval is distinct from old.subscription_interval
    or new.price_tax_mode is distinct from old.price_tax_mode
    or new.tax_percent is distinct from old.tax_percent
    or new.offer_enabled is distinct from old.offer_enabled
    or new.offer_original_price is distinct from old.offer_original_price
    or new.offer_price is distinct from old.offer_price;
  v_content_changed :=
    new.company_id is distinct from old.company_id
    or new.category_id is distinct from old.category_id
    or new.product_type is distinct from old.product_type
    or new.name is distinct from old.name
    or new.sku is distinct from old.sku
    or new.brand is distinct from old.brand
    or new.description is distinct from old.description
    or new.tax_class is distinct from old.tax_class
    or new.track_inventory is distinct from old.track_inventory
    or new.stock_quantity is distinct from old.stock_quantity
    or new.unit is distinct from old.unit
    or new.tags is distinct from old.tags
    or new.image_urls is distinct from old.image_urls
    or new.document_urls is distinct from old.document_urls
    or new.metadata is distinct from old.metadata
    or new.created_by is distinct from old.created_by
    or new.created_at is distinct from old.created_at
    or (new.is_active is distinct from old.is_active and not v_archive);

  if v_archive and not public.company_has_permission(old.company_id, 'products.delete') then
    raise exception 'product_permission_denied: products.delete' using errcode = '42501';
  end if;
  if v_content_changed and not public.company_has_permission(old.company_id, 'products.edit') then
    raise exception 'product_permission_denied: products.edit' using errcode = '42501';
  end if;
  if v_price_changed and not public.company_has_permission(old.company_id, 'products.pricing') then
    raise exception 'product_permission_denied: products.pricing' using errcode = '42501';
  end if;
  return new;
end;
$function$;

do $$
declare
  def text;
  proc regprocedure;
begin
  foreach proc in array array[
    'internal.restaurant_price_line(uuid,uuid,uuid,uuid,uuid[],integer,text,uuid,text,text,integer)'::regprocedure
  ]
  loop
    def := pg_get_functiondef(proc);
    def := replace(
      def,
      'v_base := round(coalesce(v_override.price_override, v_product.base_price), 2);',
      'v_base := public.catalog_offer_selling_price(v_product.id, round(coalesce(v_override.price_override, v_product.base_price), 2));'
    );
    if position('catalog_offer_selling_price' in def) = 0 then
      raise exception 'restaurant_price_line offer rewrite failed';
    end if;
    execute def;
  end loop;

  foreach proc in array array[
    'public.restaurant_pos_menu(uuid,uuid,text)'::regprocedure,
    'public.restaurant_social_menu(uuid,uuid,text)'::regprocedure,
    'public.website_public_restaurant_menu(text,text,uuid)'::regprocedure
  ]
  loop
    def := pg_get_functiondef(proc);
    def := replace(def, 'v_price := round(v_row.base_price, 2);', 'v_price := public.catalog_offer_selling_price(v_row.id, round(v_row.base_price, 2));');
    def := replace(
      def,
      'select round(coalesce(o.price_override, v_row.base_price), 2)',
      'select public.catalog_offer_selling_price(v_row.id, round(coalesce(o.price_override, v_row.base_price), 2))'
    );
    def := replace(
      def,
      '''price'', v_price,',
      '''price'', v_price, ''offerEnabled'', public.catalog_offer_active(v_row.id), ''originalPrice'', public.catalog_menu_offer_original(v_row.id, ' || case when proc::text like 'website_public_restaurant_menu%' then 'v_ctx.company_id' else 'p_company_id' end || ', p_branch_id, v_row.base_price), ''discountPercent'', public.catalog_offer_discount_percent(v_row.id),'
    );
    if position('catalog_offer_selling_price' in def) = 0 or position('offerEnabled' in def) = 0 then
      raise exception 'menu offer rewrite failed for %', proc;
    end if;
    execute def;
  end loop;
end;
$$;

create or replace function public.catalog_menu_offer_original(
  p_product_id uuid,
  p_company_id uuid,
  p_branch_id uuid,
  p_base_price numeric
)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_regular numeric(12, 2) := round(coalesce(p_base_price, 0), 2);
  v_override numeric(12, 2);
begin
  if not public.catalog_offer_active(p_product_id) then
    return null;
  end if;
  if p_branch_id is not null then
    select round(o.price_override, 2)
      into v_override
    from public.restaurant_branch_item_overrides o
    where o.branch_id = p_branch_id
      and o.product_id = p_product_id
      and o.company_id = p_company_id
      and o.price_override is not null;
    if found then
      v_regular := v_override;
    end if;
  end if;
  return public.catalog_offer_original_for_regular(p_product_id, v_regular);
end;
$$;

revoke all on function public.catalog_menu_offer_original(uuid, uuid, uuid, numeric) from public;
grant execute on function public.catalog_menu_offer_original(uuid, uuid, uuid, numeric) to authenticated, service_role;

do $$
declare
  def text;
begin
  def := pg_get_functiondef('public.website_public_products(text)'::regprocedure);
  def := replace(def, 'then p.base_price', 'then public.catalog_offer_selling_price(p.id, p.base_price)');
  def := replace(def, 'round((p.base_price * (1 + p.tax_percent / 100.0))::numeric, 2)', 'round((public.catalog_offer_selling_price(p.id, p.base_price) * (1 + p.tax_percent / 100.0))::numeric, 2)');
  def := replace(def, 'else p.base_price', 'else public.catalog_offer_selling_price(p.id, p.base_price)');
  def := replace(
    def,
    '''price'', item.customer_price,',
    '''price'', item.customer_price, ''offerEnabled'', item.offer_enabled, ''originalPrice'', item.original_price, ''discountPercent'', item.discount_percent,'
  );
  def := replace(
    def,
    'end as customer_price,',
    E'end as customer_price,\n        public.catalog_offer_active(p.id) as offer_enabled,\n        public.catalog_customer_original_price(p.id) as original_price,\n        public.catalog_offer_discount_percent(p.id) as discount_percent,'
  );
  if position('catalog_offer_selling_price' in def) = 0 or position('offer_enabled' in def) = 0 then
    raise exception 'website_public_products offer rewrite failed';
  end if;
  execute def;

  def := pg_get_functiondef('public.website_public_shop_order(text,text,text,text,text,uuid,jsonb,text)'::regprocedure);
  def := replace(def, 'then v_product.base_price', 'then public.catalog_offer_selling_price(v_product.id, v_product.base_price)');
  def := replace(def, 'round((v_product.base_price * (1 + v_product.tax_percent / 100.0))::numeric, 2)', 'round((public.catalog_offer_selling_price(v_product.id, v_product.base_price) * (1 + v_product.tax_percent / 100.0))::numeric, 2)');
  def := replace(def, 'else v_product.base_price', 'else public.catalog_offer_selling_price(v_product.id, v_product.base_price)');
  if position('catalog_offer_selling_price' in def) = 0 then
    raise exception 'website_public_shop_order offer rewrite failed';
  end if;
  execute def;
end;
$$;

do $$
declare
  def text;
begin
  def := pg_get_functiondef('public.sales_order_create_atomic(jsonb,jsonb)'::regprocedure);
  if position('catalog_customer_unit_price' in def) > 0 then
    return;
  end if;
  def := replace(
    def,
    'coalesce((v_item->>''unit_price'')::numeric, 0),',
    $new$case
        when nullif(v_item->>'product_id', '') is not null
          and exists (
            select 1 from public.catalog_products p
            where p.id = nullif(v_item->>'product_id', '')::uuid
              and p.company_id = v_company_id
              and p.deleted_at is null
          )
        then public.catalog_customer_unit_price(nullif(v_item->>'product_id', '')::uuid)
        else coalesce((v_item->>'unit_price')::numeric, 0)
      end,$new$
  );
  def := replace(
    def,
    'coalesce((v_item->>''line_total'')::numeric, 0),',
    $new$case
        when nullif(v_item->>'product_id', '') is not null
          and exists (
            select 1 from public.catalog_products p
            where p.id = nullif(v_item->>'product_id', '')::uuid
              and p.company_id = v_company_id
              and p.deleted_at is null
          )
        then round(public.catalog_customer_unit_price(nullif(v_item->>'product_id', '')::uuid) * coalesce((v_item->>'quantity')::numeric, 1), 2)
        else coalesce((v_item->>'line_total')::numeric, 0)
      end,$new$
  );
  if position('catalog_customer_unit_price' in def) = 0 then
    raise exception 'sales_order_create_atomic offer rewrite failed';
  end if;
  execute def;
end;
$$;

do $$
declare
  def text;
begin
  def := pg_get_functiondef('public.sales_order_create_atomic(jsonb,jsonb)'::regprocedure);
  if position('offer_enforced_sales_totals' in def) > 0 then
    return;
  end if;
  def := replace(
    def,
    E'v_sort := v_sort + 1;\n  end loop;',
    E'v_sort := v_sort + 1;\n  end loop;\n\n  -- offer_enforced_sales_totals: catalog lines ignore client unit prices.\n  if not exists (\n    select 1\n    from public.sales_order_items i\n    where i.order_id = v_order.id\n      and i.product_id is null\n  ) then\n    update public.sales_orders o\n    set subtotal = coalesce((\n          select sum(i.line_total)\n          from public.sales_order_items i\n          where i.order_id = o.id\n        ), 0),\n        total_amount = coalesce((\n          select sum(i.line_total)\n          from public.sales_order_items i\n          where i.order_id = o.id\n        ), 0) + coalesce(o.delivery_fee, 0)\n    where o.id = v_order.id;\n  end if;'
  );
  if position('offer_enforced_sales_totals' in def) = 0 then
    raise exception 'sales order total rewrite failed';
  end if;
  execute def;
end;
$$;
