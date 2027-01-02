-- Local website checkout: selected delivery zone, address inside that zone,
-- zone fee, and CRM customer details with the order source.
-- Do not apply to production without explicit approval.

create or replace function public.restaurant_website_assign_fulfillment(
  p_cart_id uuid,
  p_session_key text,
  p_method text,
  p_delivery_zone_id uuid,
  p_delivery_address jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_method text := nullif(btrim(coalesce(p_method, '')), '');
  v_zone public.restaurant_delivery_zones;
  v_branch_id uuid;
  v_lat double precision;
  v_lng double precision;
  v_line text;
  v_city text;
  v_hay text;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'restaurant_website_forbidden';
  end if;
  v_cart := internal.restaurant_cart_assert_open(
    internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate')
  );
  if v_cart.source_channel is distinct from 'website' then
    raise exception 'cart_forbidden';
  end if;
  if v_method is null or v_method not in ('pickup', 'delivery') then
    raise exception 'invalid_fulfillment_method';
  end if;

  if v_method = 'pickup' then
    select b.id into v_branch_id
    from public.branches b
    join public.restaurant_branch_settings bs
      on bs.branch_id = b.id
     and bs.company_id = v_cart.company_id
    where b.company_id = v_cart.company_id
      and b.deleted_at is null
      and b.status = 'active'
      and bs.accepting_orders
      and bs.pickup_enabled
    order by case when b.id = v_cart.branch_id then 0 else 1 end, b.name
    limit 1;
    if v_branch_id is null then
      raise exception 'pickup_disabled';
    end if;
    v_cart := internal.restaurant_website_replace_holding_cart(v_cart, v_branch_id);
    perform public.restaurant_cart_set_fulfillment(v_cart.id, 'pickup', null, null, p_session_key);
  else
    if p_delivery_zone_id is null then
      raise exception 'delivery_zone_required';
    end if;
    if p_delivery_address is null or jsonb_typeof(p_delivery_address) <> 'object' then
      raise exception 'invalid_delivery_address';
    end if;
    v_line := nullif(btrim(coalesce(p_delivery_address->>'line1', '')), '');
    v_city := nullif(btrim(coalesce(p_delivery_address->>'city', '')), '');
    if v_line is null then
      raise exception 'invalid_delivery_address';
    end if;

    select z.* into v_zone
    from public.restaurant_delivery_zones z
    join public.restaurant_branch_settings bs
      on bs.branch_id = z.branch_id
     and bs.company_id = z.company_id
    join public.branches b
      on b.id = z.branch_id
    where z.id = p_delivery_zone_id
      and z.company_id = v_cart.company_id
      and z.is_active
      and bs.delivery_enabled
      and bs.accepting_orders
      and b.deleted_at is null
      and b.status = 'active';
    if v_zone.id is null then
      raise exception 'delivery_zone_inactive';
    end if;

    if v_zone.coverage_kind is not null then
      begin
        v_lat := nullif(p_delivery_address->>'latitude', '')::double precision;
        v_lng := nullif(p_delivery_address->>'longitude', '')::double precision;
      exception when others then
        raise exception 'invalid_coordinates';
      end;
      if v_lat is null or v_lng is null then
        raise exception 'delivery_location_required';
      end if;
      if not internal.restaurant_coverage_contains(v_zone.coverage_kind, v_zone.coverage, v_lat, v_lng) then
        raise exception 'delivery_area_uncovered';
      end if;
    else
      v_hay := lower(concat_ws(' ', v_line, v_city));
      if position(lower(v_zone.name) in v_hay) = 0 then
        raise exception 'delivery_area_uncovered';
      end if;
    end if;

    v_cart := internal.restaurant_website_replace_holding_cart(v_cart, v_zone.branch_id);
    perform public.restaurant_cart_set_fulfillment(
      v_cart.id,
      'delivery',
      v_zone.id,
      p_delivery_address,
      p_session_key
    );
    select * into v_cart from public.restaurant_carts where id = v_cart.id;
    if v_cart.delivery_zone_id is distinct from v_zone.id then
      raise exception 'delivery_area_uncovered';
    end if;
  end if;

  select * into v_cart from public.restaurant_carts where id = v_cart.id;
  return jsonb_build_object(
    'cartId', v_cart.id,
    'branchId', v_cart.branch_id,
    'zoneId', v_cart.delivery_zone_id
  );
end;
$$;

revoke all on function public.restaurant_website_assign_fulfillment(uuid, text, text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.restaurant_website_assign_fulfillment(uuid, text, text, uuid, jsonb) to service_role;

create or replace function public.restaurant_website_attach_customer(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_attempt public.restaurant_crm_attach_attempts;
  v_customer_id uuid;
  v_owner uuid;
  v_name text;
  v_phone text;
  v_email text;
  v_address text;
  v_created boolean := false;
  v_link jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'restaurant_website_forbidden';
  end if;

  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
  for update;
  if v_order.id is null or v_order.source_channel <> 'website' then
    raise exception 'order_not_found';
  end if;

  perform internal.restaurant_crm_record_website_attach(
    v_order.id, v_order.company_id, 'pending', v_order.customer_id, 'attach_started', null
  );

  if v_order.customer_id is not null then
    if not exists (
      select 1 from public.customers c
      where c.id = v_order.customer_id and c.company_id = v_order.company_id
    ) then
      perform internal.restaurant_crm_record_website_attach(
        v_order.id, v_order.company_id, 'failed', null, 'customer_company_mismatch', null
      );
      return jsonb_build_object('linked', false, 'reason', 'customer_company_mismatch', 'customerId', null);
    end if;
    v_customer_id := v_order.customer_id;
  else
    select * into v_attempt
    from public.restaurant_crm_attach_attempts
    where order_id = v_order.id;

    if v_attempt.customer_id is not null then
      if exists (
        select 1 from public.customers c
        where c.id = v_attempt.customer_id and c.company_id = v_order.company_id
      ) then
        v_customer_id := v_attempt.customer_id;
      end if;
    end if;

    if v_customer_id is null then
      select p.user_id into v_owner
      from public.profiles p
      where p.company_id = v_order.company_id
        and coalesce(p.is_active, true)
        and p.user_id is not null
      order by p.created_at
      limit 1;
      if v_owner is null then
        perform internal.restaurant_crm_record_website_attach(
          v_order.id, v_order.company_id, 'failed', null, 'customer_owner_missing', null
        );
        return jsonb_build_object('linked', false, 'reason', 'customer_owner_missing', 'customerId', null);
      end if;

      v_name := nullif(btrim(coalesce(v_order.guest_contact->>'name', '')), '');
      if v_name is null then
        v_name := 'Website customer';
      end if;
      v_phone := nullif(btrim(coalesce(v_order.guest_contact->>'phone', '')), '');
      v_email := nullif(lower(btrim(coalesce(v_order.guest_contact->>'email', ''))), '');
      v_address := nullif(btrim(concat_ws(', ',
        nullif(btrim(coalesce(v_order.delivery_address_snapshot->>'line1', '')), ''),
        nullif(btrim(coalesce(v_order.delivery_address_snapshot->>'city', '')), '')
      )), '');

      insert into public.customers (
        user_id, company_id, name, phone, email, delivery_address, source, status, notes
      ) values (
        v_owner,
        v_order.company_id,
        left(v_name, 200),
        left(v_phone, 40),
        left(v_email, 200),
        left(v_address, 300),
        'website',
        'active',
        'website'
      )
      returning id into v_customer_id;
      v_created := true;

      perform internal.restaurant_crm_record_website_attach(
        v_order.id, v_order.company_id, 'pending', v_customer_id, 'customer_created', null
      );
    end if;
  end if;

  v_phone := nullif(btrim(coalesce(v_order.guest_contact->>'phone', '')), '');
  v_email := nullif(lower(btrim(coalesce(v_order.guest_contact->>'email', ''))), '');
  v_address := nullif(btrim(concat_ws(', ',
    nullif(btrim(coalesce(v_order.delivery_address_snapshot->>'line1', '')), ''),
    nullif(btrim(coalesce(v_order.delivery_address_snapshot->>'city', '')), '')
  )), '');
  update public.customers
  set phone = coalesce(nullif(phone, ''), left(v_phone, 40)),
      email = coalesce(nullif(email, ''), left(v_email, 200)),
      delivery_address = coalesce(nullif(delivery_address, ''), left(v_address, 300)),
      source = coalesce(nullif(source, ''), 'website'),
      notes = coalesce(nullif(notes, ''), 'website'),
      updated_at = now()
  where id = v_customer_id
    and company_id = v_order.company_id;

  v_link := internal.restaurant_crm_link_order_customer(
    v_order.company_id,
    v_order.id,
    v_customer_id,
    null,
    null,
    'website'
  );

  if coalesce((v_link->>'linked')::boolean, false) then
    perform internal.restaurant_crm_record_website_attach(
      v_order.id, v_order.company_id, 'linked', v_customer_id, 'linked', null
    );
    return v_link || jsonb_build_object('created', v_created, 'sourceChannel', 'website');
  end if;

  perform internal.restaurant_crm_record_website_attach(
    v_order.id,
    v_order.company_id,
    'failed',
    v_customer_id,
    coalesce(v_link->>'reason', 'link_failed'),
    null
  );
  return v_link || jsonb_build_object('created', v_created);
exception
  when others then
    if v_order.id is not null then
      perform internal.restaurant_crm_record_website_attach(
        v_order.id,
        v_order.company_id,
        'failed',
        v_customer_id,
        'attach_failed',
        SQLERRM
      );
      return jsonb_build_object(
        'linked', false,
        'reason', 'attach_failed',
        'customerId', v_customer_id,
        'orderId', v_order.id
      );
    end if;
    raise;
end;
$$;

revoke all on function public.restaurant_website_attach_customer(uuid) from public, anon, authenticated;
grant execute on function public.restaurant_website_attach_customer(uuid) to service_role;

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
      'fee', z.delivery_fee,
      'aliases', to_jsonb(z.aliases)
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
  v_zone_count integer := 0;
  v_hay text;
  v_alias text;
  v_matched boolean := false;
  v_owner uuid;
  v_customer_id uuid;
  v_order_id uuid;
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
  if char_length(v_address) < 3 then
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

  select count(*)::int into v_zone_count
  from public.company_delivery_zones z
  where z.company_id = v_ctx.company_id
    and z.enabled is true;

  if v_zone_count > 0 and p_zone_id is null then
    raise exception 'website_shop_zone_invalid';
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
    v_hay := lower(v_address);
    if position(lower(v_zone.zone_name) in v_hay) > 0 or position(lower(v_zone.governorate) in v_hay) > 0 then
      v_matched := true;
    else
      foreach v_alias in array coalesce(v_zone.aliases, '{}'::text[])
      loop
        if nullif(btrim(v_alias), '') is not null and position(lower(btrim(v_alias)) in v_hay) > 0 then
          v_matched := true;
          exit;
        end if;
      end loop;
    end if;
    if not v_matched then
      raise exception 'website_shop_zone_invalid';
    end if;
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

  v_order_id := nullif(v_result->>'order_id', '')::uuid;
  if v_order_id is not null then
    select p.user_id into v_owner
    from public.profiles p
    where p.company_id = v_ctx.company_id
      and coalesce(p.is_active, true)
      and p.user_id is not null
    order by p.created_at
    limit 1;
    if v_owner is not null then
      insert into public.customers (
        user_id, company_id, name, phone, email, delivery_address, delivery_governorate, delivery_city_area, source, status, notes
      ) values (
        v_owner,
        v_ctx.company_id,
        v_name,
        v_phone,
        v_email,
        v_address,
        nullif(v_zone.governorate, ''),
        nullif(v_zone.zone_name, ''),
        'website',
        'active',
        'website'
      )
      returning id into v_customer_id;
      update public.sales_orders
      set customer_id = v_customer_id
      where id = v_order_id
        and company_id = v_ctx.company_id;
    end if;
  end if;

  return jsonb_build_object(
    'orderId', v_result->>'order_id',
    'orderNumber', v_result->>'order_number',
    'status', v_result->>'status',
    'alreadyExisted', coalesce((v_result->>'already_existed')::boolean, false),
    'sourceChannel', 'website',
    'customerId', v_customer_id
  );
end;
$$;

create or replace function public.website_public_commerce_access(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
begin
  select s.company_id into v_company_id
  from public.customer_portal_settings s
  where s.slug = lower(btrim(coalesce(p_slug, '')))
  limit 1;
  if v_company_id is null then
    return jsonb_build_object('restaurants', false, 'products', false, 'bookings', false);
  end if;
  return jsonb_build_object(
    'restaurants', public.is_feature_enabled(v_company_id, 'restaurants'),
    'products', public.is_feature_enabled(v_company_id, 'opportunities'),
    'bookings', public.is_feature_enabled(v_company_id, 'bookings')
  );
end;
$$;

revoke all on function public.website_public_commerce_access(text) from public;
grant execute on function public.website_public_commerce_access(text) to anon, authenticated, service_role;

revoke all on function public.website_public_shop_zones(text) from public;
grant execute on function public.website_public_shop_zones(text) to anon, authenticated, service_role;
revoke all on function public.website_public_shop_order(text, text, text, text, text, uuid, jsonb, text) from public;
grant execute on function public.website_public_shop_order(text, text, text, text, text, uuid, jsonb, text) to anon, authenticated, service_role;
