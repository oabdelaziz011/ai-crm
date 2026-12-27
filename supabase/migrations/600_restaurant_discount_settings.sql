-- =============================================================================
-- 600 — Configure restaurant discount beside tax and service
-- =============================================================================
-- POS no longer accepts a free-typed discount. The restaurant sets a percent
-- or amount, chooses whether POS may use it, then the cashier applies it.

alter table public.restaurant_settings
  add column if not exists discount_enabled boolean not null default false,
  add column if not exists discount_type text not null default 'percent',
  add column if not exists discount_value numeric(12,3) not null default 0,
  add column if not exists discount_pos_enabled boolean not null default false;

alter table public.restaurant_carts
  add column if not exists pos_discount_applied boolean not null default false;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'restaurant_settings_discount_type_check'
  ) then
    alter table public.restaurant_settings
      add constraint restaurant_settings_discount_type_check
      check (discount_type in ('percent', 'amount'));
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'restaurant_settings_discount_value_check'
  ) then
    alter table public.restaurant_settings
      add constraint restaurant_settings_discount_value_check
      check (discount_value >= 0);
  end if;
end;
$$;

create or replace function public.restaurant_settings_save_discount(
  p_discount_enabled boolean,
  p_discount_type text,
  p_discount_value numeric,
  p_discount_pos_enabled boolean
)
returns public.restaurant_settings
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.restaurant_settings;
  v_type text := lower(btrim(coalesce(p_discount_type, 'percent')));
  v_value numeric(12,3) := round(coalesce(p_discount_value, 0), 3);
  v_enabled boolean := coalesce(p_discount_enabled, false);
  v_pos boolean := coalesce(p_discount_pos_enabled, false);
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.settings.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_settings_forbidden';
  end if;
  if v_type not in ('percent', 'amount') then
    raise exception 'invalid_discount';
  end if;
  if v_enabled and v_value <= 0 then
    raise exception 'invalid_discount';
  end if;
  if v_type = 'percent' and v_value > 100 then
    raise exception 'invalid_discount';
  end if;
  if not v_enabled then
    v_value := 0;
    v_pos := false;
  end if;

  update public.restaurant_settings
  set discount_enabled = v_enabled,
      discount_type = v_type,
      discount_value = v_value,
      discount_pos_enabled = v_pos,
      updated_at = now()
  where company_id = v_company_id
  returning * into v_row;

  if v_row.company_id is null then
    raise exception 'restaurant_settings_required';
  end if;
  return v_row;
end;
$$;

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
    'servicePercent', case when coalesce(v_settings.service_enabled, false) then coalesce(v_settings.service_percent, 0) else 0 end,
    'discountEnabled', coalesce(v_settings.discount_enabled, false),
    'discountType', case when coalesce(v_settings.discount_enabled, false) then coalesce(v_settings.discount_type, 'percent') else 'percent' end,
    'discountValue', case when coalesce(v_settings.discount_enabled, false) then coalesce(v_settings.discount_value, 0) else 0 end,
    'discountPosEnabled', coalesce(v_settings.discount_enabled, false) and coalesce(v_settings.discount_pos_enabled, false)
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
  v_discount numeric(12,2) := 0;
  v_taxable numeric(14,2) := 0;
  v_delivery numeric(12,2) := 0;
  v_tax numeric(12,2) := 0;
  v_total numeric(14,2) := 0;
  v_tax_mode text;
  v_tax_percent numeric(6,3) := 0;
  v_tax_enabled boolean := false;
  v_service_enabled boolean := false;
  v_service_percent numeric(6,3) := 0;
  v_service numeric(12,2) := 0;
  v_currency text;
  v_discount_enabled boolean := false;
  v_discount_type text := 'percent';
  v_discount_value numeric(12,3) := 0;
  v_discount_pos boolean := false;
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

  select
    s.tax_mode,
    coalesce(s.tax_percent, 0),
    coalesce(s.tax_enabled, false),
    coalesce(s.service_enabled, false),
    coalesce(s.service_percent, 0),
    nullif(upper(btrim(coalesce(s.default_currency, ''))), ''),
    coalesce(s.discount_enabled, false),
    coalesce(s.discount_type, 'percent'),
    coalesce(s.discount_value, 0),
    coalesce(s.discount_pos_enabled, false)
    into v_tax_mode, v_tax_percent, v_tax_enabled, v_service_enabled, v_service_percent, v_currency,
         v_discount_enabled, v_discount_type, v_discount_value, v_discount_pos
  from public.restaurant_settings s
  where s.company_id = p_cart.company_id;

  if not coalesce(v_tax_enabled, false) then
    v_tax_mode := null;
    v_tax_percent := 0;
  end if;
  v_tax_percent := coalesce(v_tax_percent, 0);
  v_currency := coalesce(
    case when p_cart.branch_id is not null then internal.restaurant_operational_currency(p_cart.branch_id) end,
    v_currency,
    nullif(btrim(p_cart.currency), ''),
    'USD'
  );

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
      v_currency,
      v_item.id,
      v_item.special_instructions,
      v_item.item_notes,
      v_item.sort_order
    );
    v_items := v_items || jsonb_build_array(v_line);
    v_subtotal := v_subtotal + (v_line->>'line_subtotal')::numeric;
  end loop;

  v_subtotal := round(v_subtotal, 2);
  if p_cart.source_channel = 'pos'
     and coalesce(p_cart.pos_discount_applied, false)
     and coalesce(v_discount_enabled, false)
     and coalesce(v_discount_pos, false)
     and coalesce(v_discount_value, 0) > 0 then
    if v_discount_type = 'amount' then
      v_discount := round(least(v_discount_value, v_subtotal), 2);
    else
      v_discount := round(least(v_subtotal * least(v_discount_value, 100) / 100, v_subtotal), 2);
    end if;
  end if;
  v_taxable := round(v_subtotal - v_discount, 2);
  if p_cart.fulfillment_method = 'dine_in' and coalesce(v_service_enabled, false) then
    v_service_percent := least(greatest(coalesce(v_service_percent, 0), 0), 100);
    v_service := round(v_taxable * v_service_percent / 100, 2);
  else
    v_service_percent := 0;
    v_service := 0;
  end if;
  v_taxable := round(v_taxable + v_service, 2);

  if v_tax_mode is null or v_tax_percent = 0 then
    v_tax := 0;
    v_total := round(v_taxable + v_delivery, 2);
  elsif v_tax_mode = 'inclusive' then
    v_tax := round(v_taxable - (v_taxable / (1 + (v_tax_percent / 100))), 2);
    v_total := round(v_taxable + v_delivery, 2);
  elsif v_tax_mode = 'exclusive' then
    v_tax := round(v_taxable * v_tax_percent / 100, 2);
    v_total := round(v_taxable + v_delivery + v_tax, 2);
  else
    v_tax := 0;
    v_total := round(v_taxable + v_delivery, 2);
  end if;

  return jsonb_build_object(
    'currency', v_currency,
    'items', v_items,
    'subtotal', v_subtotal,
    'discount_amount', v_discount,
    'service_percent', v_service_percent,
    'service_amount', v_service,
    'delivery_fee', v_delivery,
    'tax_mode', v_tax_mode,
    'tax_percent', v_tax_percent,
    'tax_amount', v_tax,
    'total', v_total
  );
end;
$$;

drop function if exists public.restaurant_pos_cart_set_adjustments(uuid, numeric, numeric, text);

create or replace function public.restaurant_pos_cart_set_adjustments(
  p_cart_id uuid,
  p_discount_applied boolean,
  p_tax_percent numeric,
  p_session_key text
)
returns public.restaurant_carts
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_settings public.restaurant_settings;
  v_applied boolean := coalesce(p_discount_applied, false);
  v_amount numeric(12,2) := 0;
begin
  v_cart := internal.restaurant_cart_assert_open(
    internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate')
  );
  if v_cart.source_channel is distinct from 'pos' then
    raise exception 'cart_forbidden';
  end if;
  if auth.role() is distinct from 'service_role'
     and not internal.super_admin_cross_company()
     and not internal.company_has_permission(v_cart.company_id, 'restaurant.pos.adjust') then
    raise exception 'restaurant_pos_adjust_forbidden';
  end if;
  if p_tax_percent is not null and (p_tax_percent < 0 or p_tax_percent > 100) then
    raise exception 'invalid_tax';
  end if;

  select * into v_settings
  from public.restaurant_settings
  where company_id = v_cart.company_id;

  if v_applied then
    if coalesce(v_settings.discount_enabled, false) is not true
       or coalesce(v_settings.discount_pos_enabled, false) is not true
       or coalesce(v_settings.discount_value, 0) <= 0 then
      raise exception 'invalid_discount';
    end if;
  end if;

  update public.restaurant_carts
  set pos_discount_applied = v_applied,
      pos_discount_amount = v_amount,
      pos_tax_percent = p_tax_percent,
      last_priced_at = null,
      last_pricing_breakdown = null
  where id = v_cart.id
  returning * into v_cart;

  return v_cart;
end;
$$;

revoke all on function public.restaurant_settings_save_discount(boolean, text, numeric, boolean) from public, anon;
revoke all on function public.restaurant_pos_cart_set_adjustments(uuid, boolean, numeric, text) from public, anon;
grant execute on function public.restaurant_settings_save_discount(boolean, text, numeric, boolean) to authenticated, service_role;
grant execute on function public.restaurant_pos_fee_settings(uuid) to authenticated, service_role;
grant execute on function public.restaurant_pos_cart_set_adjustments(uuid, boolean, numeric, text) to authenticated, service_role;

comment on function public.restaurant_settings_save_discount(boolean, text, numeric, boolean) is
  'Saves the restaurant discount type, value, and whether POS may apply it.';

notify pgrst, 'reload schema';
