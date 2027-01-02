-- Proposed only. Do not apply without explicit approval.
-- Freezes original, selling/offer, discount, quantity, and line total on each
-- confirmed order line. Historical restaurant_order_items rows stay unchanged.
-- Receipts must read these snapshot columns, not the live catalog.

alter table public.restaurant_order_items
  add column if not exists original_unit_price numeric(12, 2),
  add column if not exists discount_amount numeric(12, 2);

alter table public.restaurant_order_items
  drop constraint if exists restaurant_order_items_original_unit_price_check;

alter table public.restaurant_order_items
  add constraint restaurant_order_items_original_unit_price_check
  check (original_unit_price is null or original_unit_price >= 0);

alter table public.restaurant_order_items
  drop constraint if exists restaurant_order_items_discount_amount_check;

alter table public.restaurant_order_items
  add constraint restaurant_order_items_discount_amount_check
  check (discount_amount is null or discount_amount >= 0);

create or replace function internal.restaurant_order_item_freeze_price_snapshot()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  if tg_op = 'UPDATE' then
    new.original_unit_price := old.original_unit_price;
    new.discount_amount := old.discount_amount;
    new.unit_price := old.unit_price;
    new.line_subtotal := old.line_subtotal;
    new.quantity := old.quantity;
    new.variant_snapshot := old.variant_snapshot;
    new.modifiers_snapshot := old.modifiers_snapshot;
    new.product_name := old.product_name;
  end if;
  return new;
end;
$$;

drop trigger if exists restaurant_order_item_freeze_price_snapshot on public.restaurant_order_items;
create trigger restaurant_order_item_freeze_price_snapshot
before update on public.restaurant_order_items
for each row
execute function internal.restaurant_order_item_freeze_price_snapshot();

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
  v_regular numeric(12,2);
  v_base numeric(12,2);
  v_original_base numeric(12,2);
  v_delta numeric(12,2) := 0;
  v_mods numeric(12,2) := 0;
  v_unit numeric(12,2);
  v_original_unit numeric(12,2);
  v_line numeric(12,2);
  v_discount numeric(12,2);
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

  v_regular := round(coalesce(v_override.price_override, v_product.base_price), 2);
  v_base := public.catalog_offer_selling_price(v_product.id, v_regular);
  v_original_base := coalesce(public.catalog_offer_original_for_regular(v_product.id, v_regular), v_regular);
  if v_base < 0 or v_original_base < 0 then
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
  v_original_unit := round(v_original_base + v_delta + coalesce(v_mods, 0), 2);
  if v_unit < 0 or v_original_unit < 0 then
    raise exception 'invalid_price';
  end if;
  v_line := round(v_unit * p_quantity, 2);
  v_discount := round(greatest(v_original_unit - v_unit, 0) * p_quantity, 2);

  return jsonb_build_object(
    'cart_item_id', p_cart_item_id,
    'product_id', p_product_id,
    'product_name', v_product.name,
    'product_description', nullif(btrim(v_product.description), ''),
    'quantity', p_quantity,
    'base_price', v_base,
    'original_base_price', v_original_base,
    'original_unit_price', v_original_unit,
    'offer_price', v_unit,
    'discount_amount', v_discount,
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

create or replace function internal.restaurant_order_confirm_core(
  p_cart_id uuid,
  p_idempotency_key text,
  p_session_key text,
  p_payment_method text
)
returns public.restaurant_orders
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_existing public.restaurant_orders;
  v_order public.restaurant_orders;
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_method text := coalesce(p_payment_method, 'cash');
  v_breakdown jsonb;
  v_item jsonb;
  v_subtotal numeric(12,2);
  v_discount numeric(12,2);
  v_service numeric(12,2);
  v_delivery_fee numeric(12,2);
  v_tax numeric(12,2);
  v_total numeric(12,2);
  v_tax_mode text;
  v_tax_percent numeric(6,3);
  v_payment_status text;
  v_cod boolean := false;
  v_online boolean := false;
  v_accepting boolean := false;
  v_order_number text;
begin
  if v_key is null or char_length(v_key) > 200 then
    raise exception 'invalid_idempotency_key';
  end if;
  if v_method not in ('cash', 'online', 'terminal') then
    raise exception 'invalid_payment_method';
  end if;

  v_cart := internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate');
  perform pg_advisory_xact_lock(hashtextextended(v_cart.company_id::text || ':' || v_key, 0));

  select * into v_existing
  from public.restaurant_orders
  where company_id = v_cart.company_id
    and idempotency_key = v_key
  for update;

  if v_existing.id is not null then
    if v_existing.cart_id is distinct from v_cart.id then
      raise exception 'idempotency_key_reused';
    end if;
    return v_existing;
  end if;

  v_cart := internal.restaurant_cart_assert_open(v_cart);

  select coalesce(bs.accepting_orders, false),
         coalesce(bs.cod_enabled, false),
         coalesce(bs.online_payment_enabled, false)
    into v_accepting, v_cod, v_online
  from public.restaurant_branch_settings bs
  where bs.branch_id = v_cart.branch_id
    and bs.company_id = v_cart.company_id;

  if not coalesce(v_accepting, false) then
    raise exception 'branch_not_accepting';
  end if;
  if v_cart.fulfillment_method is null
     or v_cart.fulfillment_method not in ('pickup', 'delivery', 'dine_in') then
    raise exception 'fulfillment_required';
  end if;
  if not exists (
    select 1 from public.restaurant_cart_items i where i.cart_id = v_cart.id
  ) then
    raise exception 'cart_empty';
  end if;

  v_breakdown := internal.restaurant_cart_price_breakdown(v_cart);
  if jsonb_array_length(coalesce(v_breakdown->'items', '[]'::jsonb)) = 0 then
    raise exception 'cart_empty';
  end if;

  v_subtotal := round((v_breakdown->>'subtotal')::numeric, 2);
  v_discount := round(coalesce((v_breakdown->>'discount_amount')::numeric, 0), 2);
  v_service := round(coalesce((v_breakdown->>'service_amount')::numeric, 0), 2);
  v_delivery_fee := round((v_breakdown->>'delivery_fee')::numeric, 2);
  v_tax := round((v_breakdown->>'tax_amount')::numeric, 2);
  v_total := round((v_breakdown->>'total')::numeric, 2);
  v_tax_mode := nullif(v_breakdown->>'tax_mode', '');
  v_tax_percent := coalesce((v_breakdown->>'tax_percent')::numeric, 0);

  if v_tax_mode = 'exclusive' then
    if v_total <> round(v_subtotal - v_discount + v_service + v_delivery_fee + v_tax, 2) then
      raise exception 'invalid_price';
    end if;
  elsif v_total <> round(v_subtotal - v_discount + v_service + v_delivery_fee, 2) then
    raise exception 'invalid_price';
  end if;

  if v_total <= 0 then
    v_payment_status := 'unpaid';
  elsif v_method = 'cash' then
    if not coalesce(v_cod, false) and v_cart.source_channel <> 'pos' then
      raise exception 'payment_unavailable';
    end if;
    v_payment_status := 'cod_pending';
  elsif v_method = 'online' then
    if not coalesce(v_online, false)
       or not internal.restaurant_merchant_verified(v_cart.company_id)
       or not internal.company_payment_module_enabled(v_cart.company_id, 'restaurant') then
      raise exception 'payment_unavailable';
    end if;
    v_payment_status := 'pending';
  else
    if v_cart.source_channel <> 'pos' then
      raise exception 'payment_unavailable';
    end if;
    v_payment_status := 'unpaid';
  end if;

  v_order_number := 'R-' || to_char(now() at time zone 'utc', 'YYYYMMDD') || '-'
    || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));

  insert into public.restaurant_orders (
    company_id, branch_id, order_number, cart_id, customer_id, guest_contact,
    source_channel, fulfillment_method, delivery_zone_id, delivery_address_snapshot,
    currency, subtotal, delivery_fee, tax_amount, total, tax_mode, tax_percent,
    pricing_breakdown, status, payment_status, payment_method, fulfillment_status,
    idempotency_key, confirmed_at, created_by
  ) values (
    v_cart.company_id,
    v_cart.branch_id,
    v_order_number,
    v_cart.id,
    v_cart.customer_id,
    v_cart.guest_contact,
    v_cart.source_channel,
    v_cart.fulfillment_method,
    case when v_cart.fulfillment_method = 'delivery' then v_cart.delivery_zone_id else null end,
    case when v_cart.fulfillment_method = 'delivery' then v_cart.delivery_address else null end,
    btrim(v_cart.currency),
    v_subtotal,
    v_delivery_fee,
    v_tax,
    v_total,
    v_tax_mode,
    v_tax_percent,
    v_breakdown,
    'pending',
    v_payment_status,
    v_method,
    'pending',
    v_key,
    now(),
    auth.uid()
  )
  returning * into v_order;

  for v_item in
    select value from jsonb_array_elements(v_breakdown->'items')
  loop
    insert into public.restaurant_order_items (
      order_id, company_id, product_id, product_name, product_description,
      quantity, unit_price, original_unit_price, discount_amount, line_subtotal,
      currency, variant_snapshot, modifiers_snapshot, special_instructions,
      item_notes, sort_order
    ) values (
      v_order.id,
      v_cart.company_id,
      (v_item->>'product_id')::uuid,
      v_item->>'product_name',
      nullif(v_item->>'product_description', ''),
      (v_item->>'quantity')::integer,
      round((v_item->>'unit_price')::numeric, 2),
      round(coalesce((v_item->>'original_unit_price')::numeric, (v_item->>'unit_price')::numeric), 2),
      round(coalesce((v_item->>'discount_amount')::numeric, 0), 2),
      round((v_item->>'line_subtotal')::numeric, 2),
      btrim(v_cart.currency),
      nullif(v_item->'variant_snapshot', 'null'::jsonb),
      coalesce(v_item->'modifiers_snapshot', '[]'::jsonb),
      nullif(v_item->>'special_instructions', ''),
      nullif(v_item->>'item_notes', ''),
      coalesce((v_item->>'sort_order')::integer, 0)
    );
  end loop;

  update public.restaurant_carts
  set status = 'confirmed',
      payment_method = v_method,
      last_priced_at = now(),
      last_pricing_breakdown = v_breakdown
  where id = v_cart.id;

  perform internal.restaurant_audit(
    v_cart.company_id, 'CREATE', 'restaurant_orders', v_order.id::text,
    jsonb_build_object(
      'order_number', v_order.order_number,
      'cart_id', v_cart.id,
      'total', v_total,
      'payment_method', v_method,
      'payment_status', v_payment_status
    )
  );

  perform internal.restaurant_order_after_confirm(v_order.id);
  select * into v_order from public.restaurant_orders where id = v_order.id;

  return v_order;
exception
  when unique_violation then
    select * into v_existing
    from public.restaurant_orders
    where company_id = v_cart.company_id
      and idempotency_key = v_key;
    if v_existing.id is not null then
      if v_existing.cart_id is distinct from v_cart.id then
        raise exception 'idempotency_key_reused';
      end if;
      return v_existing;
    end if;
    raise;
end;
$$;

revoke all on function internal.restaurant_order_item_freeze_price_snapshot() from public, anon, authenticated;
revoke all on function internal.restaurant_price_line(uuid, uuid, uuid, uuid, uuid[], integer, text, uuid, text, text, integer) from public, anon, authenticated;
revoke all on function internal.restaurant_order_confirm_core(uuid, text, text, text) from public, anon, authenticated;
