-- Proposed only. Do not apply without explicit approval.
-- Caps restaurant cart lifetime at 60 minutes.
-- Legacy cart_ttl_minutes values above 60 are clamped to 60 before the new check.
-- Expiry refreshes only during customer cart, fulfillment, and contact mutations.
-- Historical restaurant_orders rows are not updated.

update public.restaurant_settings
set cart_ttl_minutes = 60,
    updated_at = now()
where cart_ttl_minutes > 60;

alter table public.restaurant_settings
  drop constraint if exists restaurant_settings_cart_ttl_minutes_check;

alter table public.restaurant_settings
  add constraint restaurant_settings_cart_ttl_minutes_check
  check (cart_ttl_minutes is null or (cart_ttl_minutes >= 1 and cart_ttl_minutes <= 60));

create or replace function internal.restaurant_cart_effective_ttl_minutes(p_company_id uuid)
returns integer
language sql
stable
security definer
set search_path = public, internal
as $$
  select least(
    60,
    greatest(
      1,
      coalesce(
        (select s.cart_ttl_minutes from public.restaurant_settings s where s.company_id = p_company_id),
        internal.restaurant_cart_default_ttl_minutes()
      )
    )
  );
$$;

create or replace function internal.restaurant_cart_cap_ttl()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  if new.status = 'open' then
    new.expires_at := least(
      new.expires_at,
      now() + make_interval(mins => internal.restaurant_cart_effective_ttl_minutes(new.company_id))
    );
  end if;
  return new;
end;
$$;

drop trigger if exists restaurant_cart_cap_ttl on public.restaurant_carts;
create trigger restaurant_cart_cap_ttl
before insert or update of expires_at, status on public.restaurant_carts
for each row
execute function internal.restaurant_cart_cap_ttl();

create or replace function internal.restaurant_cart_refresh_activity()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart_id uuid;
  v_company_id uuid;
begin
  if current_setting('restaurant.cart_customer_activity', true) is distinct from 'on' then
    return coalesce(new, old);
  end if;
  if tg_table_name = 'restaurant_carts' then
    v_cart_id := coalesce(new.id, old.id);
  else
    v_cart_id := coalesce(new.cart_id, old.cart_id);
  end if;
  select c.company_id into v_company_id
  from public.restaurant_carts c
  where c.id = v_cart_id
    and c.status = 'open'
    and c.expires_at > now();
  if v_company_id is null then
    return coalesce(new, old);
  end if;
  update public.restaurant_carts
  set expires_at = now() + make_interval(mins => internal.restaurant_cart_effective_ttl_minutes(v_company_id))
  where id = v_cart_id
    and status = 'open'
    and expires_at > now();
  return coalesce(new, old);
end;
$$;

drop trigger if exists restaurant_cart_items_refresh_activity on public.restaurant_cart_items;
create trigger restaurant_cart_items_refresh_activity
after insert or update or delete on public.restaurant_cart_items
for each row
execute function internal.restaurant_cart_refresh_activity();

drop trigger if exists restaurant_cart_checkout_refresh_activity on public.restaurant_carts;
create trigger restaurant_cart_checkout_refresh_activity
after update of fulfillment_method, delivery_zone_id, delivery_address, guest_contact on public.restaurant_carts
for each row
when (
  old.fulfillment_method is distinct from new.fulfillment_method
  or old.delivery_zone_id is distinct from new.delivery_zone_id
  or old.delivery_address is distinct from new.delivery_address
  or old.guest_contact is distinct from new.guest_contact
)
execute function internal.restaurant_cart_refresh_activity();
CREATE OR REPLACE FUNCTION public.restaurant_settings_save(p_enabled boolean, p_business_type text, p_default_currency text, p_default_content_language text, p_tax_mode text, p_tax_percent numeric, p_cart_ttl_minutes integer, p_description text, p_ordering_instructions text, p_tax_enabled boolean DEFAULT NULL::boolean, p_service_enabled boolean DEFAULT NULL::boolean, p_service_percent numeric DEFAULT NULL::numeric)
 RETURNS restaurant_settings
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'internal'
AS $function$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.restaurant_settings;
  v_currency text := nullif(upper(btrim(coalesce(p_default_currency, ''))), '');
  v_language text := nullif(btrim(coalesce(p_default_content_language, '')), '');
  v_tax_mode text := nullif(btrim(coalesce(p_tax_mode, '')), '');
  v_tax_enabled boolean;
  v_service_enabled boolean;
  v_service_percent numeric(6,3);
  v_existing public.restaurant_settings;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.settings.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_settings_forbidden';
  end if;
  if coalesce(p_business_type, '') not in ('restaurant', 'cafe') then
    raise exception 'invalid_business_type';
  end if;
  if v_language is not null and v_language not in ('ar', 'en', 'de') then
    raise exception 'unsupported_language';
  end if;
  if v_tax_mode is not null and v_tax_mode not in ('inclusive', 'exclusive') then
    raise exception 'invalid_tax_mode';
  end if;
  if p_tax_percent is null or p_tax_percent < 0 or p_tax_percent > 100 then
    raise exception 'invalid_tax_percent';
  end if;
  if p_cart_ttl_minutes is not null and (p_cart_ttl_minutes <= 0 or p_cart_ttl_minutes > 60) then
    raise exception 'invalid_cart_ttl';
  end if;
  if v_currency is not null and v_currency !~ '^[A-Z]{3}$' then
    raise exception 'invalid_currency';
  end if;
  if p_service_percent is not null and (p_service_percent < 0 or p_service_percent > 100) then
    raise exception 'invalid_service_percent';
  end if;

  select * into v_existing
  from public.restaurant_settings
  where company_id = v_company_id;

  v_tax_enabled := coalesce(p_tax_enabled, v_existing.tax_enabled, false);
  v_service_enabled := coalesce(p_service_enabled, v_existing.service_enabled, false);
  v_service_percent := coalesce(p_service_percent, v_existing.service_percent, 0);

  if v_tax_enabled and (v_tax_mode is null or p_tax_percent <= 0) then
    raise exception 'invalid_tax_percent';
  end if;
  if not v_tax_enabled then
    v_tax_mode := null;
  end if;

  insert into public.restaurant_settings (
    company_id, enabled, business_type, default_currency, default_content_language,
    tax_mode, tax_percent, tax_enabled, service_enabled, service_percent,
    cart_ttl_minutes, description, ordering_instructions, status
  ) values (
    v_company_id,
    coalesce(p_enabled, false),
    p_business_type,
    v_currency,
    v_language,
    v_tax_mode,
    case when v_tax_enabled then p_tax_percent else 0 end,
    v_tax_enabled,
    v_service_enabled,
    case when v_service_enabled then v_service_percent else 0 end,
    p_cart_ttl_minutes,
    nullif(btrim(coalesce(p_description, '')), ''),
    nullif(btrim(coalesce(p_ordering_instructions, '')), ''),
    case when coalesce(p_enabled, false) then 'active' else 'disabled' end
  )
  on conflict (company_id) do update
  set enabled = excluded.enabled,
      business_type = excluded.business_type,
      default_currency = excluded.default_currency,
      default_content_language = excluded.default_content_language,
      tax_mode = excluded.tax_mode,
      tax_percent = excluded.tax_percent,
      tax_enabled = excluded.tax_enabled,
      service_enabled = excluded.service_enabled,
      service_percent = excluded.service_percent,
      cart_ttl_minutes = excluded.cart_ttl_minutes,
      description = excluded.description,
      ordering_instructions = excluded.ordering_instructions,
      status = excluded.status,
      updated_at = now()
  returning * into v_row;

  perform internal.restaurant_apply_currency(v_company_id, v_row.default_currency);

  if v_row.enabled then
    perform internal.restaurant_ensure_restaurants_grant(v_company_id);
    if not public.is_feature_enabled(v_company_id, 'restaurants') then
      raise exception 'feature_not_entitled:restaurants';
    end if;
  end if;

  return v_row;
end;
$function$;

CREATE OR REPLACE FUNCTION public.restaurant_cart_create(p_branch_id uuid, p_source_channel text, p_session_key text, p_content_language text)
 RETURNS restaurant_carts
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'internal'
AS $function$
declare
  v_company_id uuid;
  v_channel text := coalesce(nullif(btrim(coalesce(p_source_channel, '')), ''), 'internal');
  v_session text := nullif(btrim(coalesce(p_session_key, '')), '');
  v_language text := nullif(btrim(coalesce(p_content_language, '')), '');
  v_ttl integer;
  v_currency text;
  v_cart public.restaurant_carts;
begin
  v_company_id := internal.restaurant_ordering_assert_branch(p_branch_id, 'manage');
  if not internal.restaurant_module_enabled(v_company_id) then
    raise exception 'module_disabled';
  end if;
  if v_channel not in ('internal', 'website', 'whatsapp', 'messenger', 'instagram', 'api') then
    raise exception 'invalid_source_channel';
  end if;
  if v_language is not null and v_language not in ('ar', 'en', 'de') then
    raise exception 'invalid_language';
  end if;
  if not exists (
    select 1
    from public.restaurant_branch_settings bs
    where bs.branch_id = p_branch_id
      and bs.company_id = v_company_id
      and bs.accepting_orders = true
  ) then
    raise exception 'branch_not_accepting';
  end if;

  v_ttl := internal.restaurant_cart_effective_ttl_minutes(v_company_id);
  v_currency := internal.restaurant_operational_currency(p_branch_id);
  if v_currency !~ '^[A-Z]{3}$' then
    raise exception 'invalid_currency';
  end if;

  insert into public.restaurant_carts (
    company_id, branch_id, session_key, source_channel, currency,
    content_language, status, expires_at, created_by
  ) values (
    v_company_id,
    p_branch_id,
    v_session,
    v_channel,
    v_currency,
    v_language,
    'open',
    now() + make_interval(mins => v_ttl),
    auth.uid()
  )
  returning * into v_cart;

  perform internal.restaurant_audit(
    v_company_id, 'CREATE', 'restaurant_carts', v_cart.id::text,
    jsonb_build_object('branch_id', p_branch_id, 'source_channel', v_channel)
  );
  return v_cart;
end;
$function$;

CREATE OR REPLACE FUNCTION public.restaurant_cart_add_item(p_cart_id uuid, p_product_id uuid, p_quantity integer, p_variant_id uuid, p_modifier_ids uuid[], p_special_instructions text, p_item_notes text, p_session_key text)
 RETURNS restaurant_cart_items
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'internal'
AS $function$
declare
  v_cart public.restaurant_carts;
  v_item public.restaurant_cart_items;
  v_sort integer;
  v_notes text := nullif(btrim(coalesce(p_special_instructions, '')), '');
  v_item_notes text := nullif(btrim(coalesce(p_item_notes, '')), '');
  v_match_ids uuid[];
  v_merged_quantity integer;
begin
  v_cart := internal.restaurant_cart_assert_open(
    internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate')
  );
  perform set_config('restaurant.cart_customer_activity', 'on', true);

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

  select coalesce(array_agg(candidate.id order by candidate.sort_order, candidate.id), '{}'::uuid[])
    into v_match_ids
  from public.restaurant_cart_items candidate
  where candidate.cart_id = v_cart.id
    and candidate.company_id = v_cart.company_id
    and candidate.product_id = p_product_id
    and candidate.variant_id is not distinct from p_variant_id
    and candidate.special_instructions is not distinct from v_notes
    and candidate.item_notes is not distinct from v_item_notes
    and not exists (
      select 1
      from (
        select modifier_id, count(*)::integer as quantity
        from unnest(coalesce(p_modifier_ids, '{}'::uuid[])) as modifier_id
        group by modifier_id
      ) requested
      full join (
        select modifier_id, quantity
        from public.restaurant_cart_item_modifiers
        where cart_item_id = candidate.id
      ) existing
        on existing.modifier_id = requested.modifier_id
      where requested.modifier_id is null
         or existing.modifier_id is null
         or requested.quantity is distinct from existing.quantity
    );

  if coalesce(array_length(v_match_ids, 1), 0) > 0 then
    select coalesce(sum(quantity), 0) + p_quantity
      into v_merged_quantity
    from public.restaurant_cart_items
    where id = any(v_match_ids);

    if v_merged_quantity > 99 then
      raise exception 'invalid_quantity';
    end if;

    update public.restaurant_cart_items
    set quantity = v_merged_quantity
    where id = v_match_ids[1]
    returning * into v_item;

    delete from public.restaurant_cart_items
    where id = any(v_match_ids[2:array_length(v_match_ids, 1)]);

    update public.restaurant_carts
    set last_priced_at = null,
        last_pricing_breakdown = null
    where id = v_cart.id;

    return v_item;
  end if;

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
    v_notes,
    v_item_notes,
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
$function$;


CREATE OR REPLACE FUNCTION public.restaurant_cart_update_item(p_cart_id uuid, p_item_id uuid, p_quantity integer, p_variant_id uuid, p_modifier_ids uuid[], p_special_instructions text, p_item_notes text, p_session_key text)
 RETURNS restaurant_cart_items
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'internal'
AS $function$
declare
  v_cart public.restaurant_carts;
  v_item public.restaurant_cart_items;
begin
  v_cart := internal.restaurant_cart_assert_open(
    internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate')
  );
  perform internal.restaurant_menu_remap_cart(v_cart.id);
  perform set_config('restaurant.cart_customer_activity', 'on', true);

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
$function$;


CREATE OR REPLACE FUNCTION public.restaurant_cart_remove_item(p_cart_id uuid, p_item_id uuid, p_session_key text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'internal'
AS $function$
declare
  v_cart public.restaurant_carts;
  v_item_id uuid;
begin
  v_cart := internal.restaurant_cart_assert_open(
    internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate')
  );
  perform set_config('restaurant.cart_customer_activity', 'on', true);

  delete from public.restaurant_cart_items
  where id = p_item_id
    and cart_id = v_cart.id
    and company_id = v_cart.company_id
  returning id into v_item_id;

  if v_item_id is null then
    raise exception 'item_not_found';
  end if;

  update public.restaurant_carts
  set last_priced_at = null,
      last_pricing_breakdown = null
  where id = v_cart.id;
end;
$function$;


CREATE OR REPLACE FUNCTION public.restaurant_cart_set_fulfillment(p_cart_id uuid, p_method text, p_delivery_zone_id uuid, p_delivery_address jsonb, p_session_key text)
 RETURNS restaurant_carts
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'internal'
AS $function$
declare
  v_cart public.restaurant_carts;
  v_method text := nullif(btrim(coalesce(p_method, '')), '');
  v_pickup boolean := false;
  v_delivery boolean := false;
  v_lat double precision;
  v_lng double precision;
  v_zone public.restaurant_delivery_zones;
  v_zone_id uuid := p_delivery_zone_id;
begin
  v_cart := internal.restaurant_cart_assert_open(
    internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate')
  );
  perform set_config('restaurant.cart_customer_activity', 'on', true);
  if v_method is null or v_method not in ('pickup', 'delivery', 'dine_in') then
    raise exception 'invalid_fulfillment_method';
  end if;

  select coalesce(bs.pickup_enabled, false), coalesce(bs.delivery_enabled, false)
    into v_pickup, v_delivery
  from public.restaurant_branch_settings bs
  where bs.branch_id = v_cart.branch_id
    and bs.company_id = v_cart.company_id;

  if v_method = 'dine_in' then
    if v_cart.table_id is null then
      raise exception 'table_required';
    end if;
    update public.restaurant_carts
    set fulfillment_method = 'dine_in',
        delivery_zone_id = null,
        delivery_address = null,
        last_priced_at = null,
        last_pricing_breakdown = null
    where id = v_cart.id
    returning * into v_cart;
    return v_cart;
  end if;

  if v_method = 'pickup' then
    if not coalesce(v_pickup, false) then
      raise exception 'pickup_disabled';
    end if;
    update public.restaurant_carts
    set fulfillment_method = 'pickup',
        table_id = null,
        delivery_zone_id = null,
        delivery_address = null,
        last_priced_at = null,
        last_pricing_breakdown = null
    where id = v_cart.id
    returning * into v_cart;
    return v_cart;
  end if;

  if not coalesce(v_delivery, false) then
    raise exception 'delivery_disabled';
  end if;
  if p_delivery_address is not null and jsonb_typeof(p_delivery_address) <> 'object' then
    raise exception 'invalid_delivery_address';
  end if;

  if internal.restaurant_branch_has_mapped_coverage(v_cart.branch_id) then
    begin
      v_lat := nullif(p_delivery_address->>'latitude', '')::double precision;
      v_lng := nullif(p_delivery_address->>'longitude', '')::double precision;
    exception when others then
      raise exception 'invalid_coordinates';
    end;
    if v_lat is null or v_lng is null then
      raise exception 'delivery_location_required';
    end if;
    v_zone := internal.restaurant_resolve_delivery_zone(v_cart.branch_id, v_lat, v_lng);
    if v_zone.id is null then
      raise exception 'delivery_area_uncovered';
    end if;
    v_zone_id := v_zone.id;
  end if;

  if v_zone_id is null then
    raise exception 'delivery_zone_required';
  end if;
  if not exists (
    select 1
    from public.restaurant_delivery_zones z
    where z.id = v_zone_id
      and z.company_id = v_cart.company_id
      and z.branch_id = v_cart.branch_id
      and z.is_active = true
  ) then
    raise exception 'delivery_zone_inactive';
  end if;

  update public.restaurant_carts
  set fulfillment_method = 'delivery',
      table_id = null,
      delivery_zone_id = v_zone_id,
      delivery_address = p_delivery_address,
      last_priced_at = null,
      last_pricing_breakdown = null
  where id = v_cart.id
  returning * into v_cart;
  return v_cart;
end;
$function$;


CREATE OR REPLACE FUNCTION public.restaurant_cart_set_guest_contact(p_cart_id uuid, p_guest_contact jsonb, p_session_key text)
 RETURNS restaurant_carts
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'internal'
AS $function$
declare
  v_cart public.restaurant_carts;
  v_contact jsonb;
begin
  v_cart := internal.restaurant_cart_assert_open(
    internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate')
  );
  perform set_config('restaurant.cart_customer_activity', 'on', true);

  if p_guest_contact is not null and jsonb_typeof(p_guest_contact) <> 'object' then
    raise exception 'invalid_guest_contact';
  end if;

  -- Snapshot only. Does not set customer_id from phone.
  v_contact := jsonb_strip_nulls(jsonb_build_object(
    'name', nullif(btrim(coalesce(p_guest_contact->>'name', '')), ''),
    'phone', nullif(btrim(coalesce(p_guest_contact->>'phone', '')), ''),
    'email', nullif(btrim(coalesce(p_guest_contact->>'email', '')), '')
  ));
  if v_contact = '{}'::jsonb then
    v_contact := null;
  end if;

  update public.restaurant_carts
  set guest_contact = v_contact
  where id = v_cart.id
  returning * into v_cart;
  return v_cart;
end;
$function$;


CREATE OR REPLACE FUNCTION public.restaurant_social_present_summary(p_conversation_id uuid, p_payment_method text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'internal'
AS $function$
declare
  v_context public.restaurant_social_order_contexts;
  v_cart public.restaurant_carts;
  v_method text := nullif(btrim(coalesce(p_payment_method, '')), '');
  v_fingerprint text;
  v_branch_name text;
begin
  if coalesce(auth.role(), '') <> 'service_role'
     and current_user not in ('postgres', 'supabase_admin') then
    raise exception 'restaurant_social_forbidden';
  end if;
  if v_method is null or v_method not in ('cash', 'online') then
    raise exception 'payment_unavailable';
  end if;

  select * into v_context
  from public.restaurant_social_order_contexts
  where conversation_id = p_conversation_id
  for update;
  if v_context.conversation_id is null then
    raise exception 'conversation_forbidden';
  end if;

  select * into v_cart
  from public.restaurant_carts
  where id = v_context.cart_id
    and company_id = v_context.company_id;
  if v_cart.id is null then
    raise exception 'cart_not_found';
  end if;
  v_cart := internal.restaurant_cart_assert_open(v_cart);

  perform internal.restaurant_social_assert_resolved_zone(v_context, v_cart);

  select b.name into v_branch_name
  from public.branches b
  where b.id = v_cart.branch_id
    and b.company_id = v_context.company_id
    and b.deleted_at is null
    and b.status = 'active';
  if nullif(btrim(coalesce(v_branch_name, '')), '') is null then
    raise exception 'restaurant_branch_required';
  end if;

  v_fingerprint := internal.restaurant_social_cart_fingerprint(v_cart.id, v_method);
  update public.restaurant_social_order_contexts
  set summary_fingerprint = v_fingerprint,
      summary_payment_method = v_method,
      summary_presented_at = now(),
      updated_at = now()
  where conversation_id = p_conversation_id;

  return jsonb_build_object(
    'fingerprint', v_fingerprint,
    'paymentMethod', v_method,
    'branchId', v_cart.branch_id,
    'branchName', v_branch_name,
    'branchResolved', true,
    'fulfillmentZoneId', v_context.fulfillment_zone_id
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.restaurant_social_assert_summary(p_conversation_id uuid, p_payment_method text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'internal'
AS $function$
declare
  v_context public.restaurant_social_order_contexts;
  v_cart public.restaurant_carts;
  v_order public.restaurant_orders;
  v_method text := nullif(btrim(coalesce(p_payment_method, '')), '');
  v_fingerprint text;
  v_conversation_customer uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role'
     and current_user not in ('postgres', 'supabase_admin') then
    raise exception 'restaurant_social_forbidden';
  end if;

  select * into v_context
  from public.restaurant_social_order_contexts
  where conversation_id = p_conversation_id
  for update;
  if v_context.conversation_id is null then
    raise exception 'conversation_forbidden';
  end if;

  select * into v_cart
  from public.restaurant_carts
  where id = v_context.cart_id
    and company_id = v_context.company_id;

  select c.customer_id into v_conversation_customer
  from public.conversations c
  where c.id = p_conversation_id
    and c.company_id = v_context.company_id
    and c.deleted_at is null;

  -- Same cart retry: return the order only when it belongs to this company,
  -- conversation cart, and customer. A later cart ignores the stale order id.
  if v_context.last_order_id is not null and v_cart.id is not null then
    select * into v_order
    from public.restaurant_orders o
    where o.id = v_context.last_order_id
      and o.company_id = v_context.company_id
      and o.cart_id = v_cart.id;
    if v_order.id is not null
       and (
         v_conversation_customer is null
         or v_order.customer_id is null
         or v_order.customer_id = v_conversation_customer
       )
       and (
         v_cart.customer_id is null
         or v_order.customer_id is null
         or v_order.customer_id = v_cart.customer_id
       ) then
      return jsonb_build_object(
        'alreadyConfirmed', true,
        'orderId', v_order.id,
        'cartId', v_cart.id
      );
    end if;
  end if;

  if v_cart.id is null then
    raise exception 'cart_not_found';
  end if;
  if v_cart.status = 'confirmed' then
    select * into v_order
    from public.restaurant_orders o
    where o.cart_id = v_cart.id
      and o.company_id = v_context.company_id
    order by o.created_at
    limit 1;
    if v_order.id is null then
      raise exception 'cart_not_open';
    end if;
    return jsonb_build_object(
      'alreadyConfirmed', true,
      'orderId', v_order.id,
      'cartId', v_cart.id
    );
  end if;
  v_cart := internal.restaurant_cart_assert_open(v_cart);

  perform internal.restaurant_social_assert_resolved_zone(v_context, v_cart);

  if v_context.summary_fingerprint is null or v_context.summary_presented_at is null then
    raise exception 'restaurant_confirmation_required';
  end if;
  if v_method is null or v_method is distinct from v_context.summary_payment_method then
    raise exception 'restaurant_summary_changed';
  end if;

  perform internal.restaurant_cart_price_breakdown(v_cart);
  v_fingerprint := internal.restaurant_social_cart_fingerprint(v_cart.id, v_method);
  if v_fingerprint is distinct from v_context.summary_fingerprint then
    update public.restaurant_social_order_contexts
    set summary_fingerprint = null,
        summary_payment_method = null,
        summary_presented_at = null,
        updated_at = now()
    where conversation_id = p_conversation_id;
    raise exception 'restaurant_summary_changed';
  end if;

  return jsonb_build_object(
    'alreadyConfirmed', false,
    'fingerprint', v_fingerprint,
    'cartId', v_cart.id,
    'branchId', v_cart.branch_id,
    'fulfillmentMethod', v_cart.fulfillment_method,
    'fulfillmentZoneId', v_context.fulfillment_zone_id
  );
end;
$function$;

revoke all on function internal.restaurant_cart_effective_ttl_minutes(uuid) from public, anon, authenticated;
revoke all on function internal.restaurant_cart_cap_ttl() from public, anon, authenticated;
revoke all on function internal.restaurant_cart_refresh_activity() from public, anon, authenticated;
revoke all on function public.restaurant_social_present_summary(uuid, text) from public, anon, authenticated;
revoke all on function public.restaurant_social_assert_summary(uuid, text) from public, anon, authenticated;
grant execute on function public.restaurant_social_present_summary(uuid, text) to service_role;
grant execute on function public.restaurant_social_assert_summary(uuid, text) to service_role;
