-- =============================================================================
-- 579 — Phase 3 defect fixes: cart replacement, current-cart confirmation,
-- pickup-zone fingerprint, and resolved branch on the customer summary.
-- =============================================================================
-- Cart branch identity stays immutable. A holding-branch cart is never moved.
-- Routing creates a replacement cart on the serving branch, copies the open
-- cart through the existing cart RPCs, and abandons the holding cart.
-- Confirmation idempotency stays on the same cart. A later cart in the same
-- conversation is not treated as the previous order.
-- =============================================================================

create or replace function internal.restaurant_social_as_service_role()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Nested cart RPCs authorize the session role. Social routing already
  -- allows service_role and the local database owner.
  if coalesce(auth.role(), '') is distinct from 'service_role' then
    perform set_config('request.jwt.claim.role', 'service_role', true);
    perform set_config(
      'request.jwt.claims',
      coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
        || jsonb_build_object('role', 'service_role'),
      true
    );
  end if;
end;
$$;

create or replace function internal.restaurant_social_replace_holding_cart(
  p_context public.restaurant_social_order_contexts,
  p_branch_id uuid,
  p_zone_id uuid,
  p_clear_delivery_zone boolean,
  p_latitude double precision,
  p_longitude double precision
)
returns uuid
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_old public.restaurant_carts;
  v_new public.restaurant_carts;
  v_item public.restaurant_cart_items;
  v_address jsonb;
  v_old_count integer;
  v_new_count integer;
begin
  if p_context.cart_id is null then
    return null;
  end if;

  select * into v_old
  from public.restaurant_carts
  where id = p_context.cart_id
    and company_id = p_context.company_id
  for update;

  if v_old.id is null then
    return null;
  end if;

  -- Confirmed or closed carts stay on their original branch. Detach them when
  -- the serving branch changes so the conversation can open a new cart.
  if v_old.status is distinct from 'open' then
    if v_old.branch_id is distinct from p_branch_id then
      return null;
    end if;
    return v_old.id;
  end if;

  if v_old.branch_id is not distinct from p_branch_id then
    update public.restaurant_carts
    set delivery_zone_id = case when p_clear_delivery_zone then null else p_zone_id end,
        updated_at = now()
    where id = v_old.id
      and company_id = p_context.company_id
      and branch_id = p_branch_id
      and status = 'open';
    return v_old.id;
  end if;

  perform internal.restaurant_social_as_service_role();

  v_new := public.restaurant_cart_create(
    p_branch_id,
    p_context.source_channel,
    p_context.session_key,
    coalesce(v_old.content_language, p_context.content_language)
  );

  update public.restaurant_carts
  set customer_id = v_old.customer_id,
      guest_contact = v_old.guest_contact,
      payment_method = v_old.payment_method,
      content_language = coalesce(v_old.content_language, content_language),
      updated_at = now()
  where id = v_new.id
    and company_id = p_context.company_id
    and branch_id = p_branch_id;

  for v_item in
    select *
    from public.restaurant_cart_items
    where cart_id = v_old.id
      and company_id = p_context.company_id
    order by sort_order, created_at, id
  loop
    perform public.restaurant_cart_add_item(
      v_new.id,
      v_item.product_id,
      v_item.quantity,
      v_item.variant_id,
      internal.restaurant_cart_item_modifier_ids(v_item.id, v_item.company_id),
      v_item.special_instructions,
      v_item.item_notes,
      p_context.session_key
    );
  end loop;

  select count(*)::integer into v_old_count
  from public.restaurant_cart_items
  where cart_id = v_old.id;
  select count(*)::integer into v_new_count
  from public.restaurant_cart_items
  where cart_id = v_new.id;
  if v_old_count is distinct from v_new_count then
    raise exception 'cart_forbidden';
  end if;

  if v_old.fulfillment_method = 'pickup' or (p_clear_delivery_zone and v_old.fulfillment_method is null) then
    if v_old.fulfillment_method = 'pickup' then
      perform public.restaurant_cart_set_fulfillment(
        v_new.id, 'pickup', null, null, p_context.session_key
      );
    end if;
  elsif v_old.fulfillment_method = 'delivery' or (not p_clear_delivery_zone and v_old.delivery_address is not null) then
    v_address := coalesce(v_old.delivery_address, '{}'::jsonb);
    if p_latitude is not null and p_longitude is not null then
      v_address := v_address || jsonb_build_object(
        'latitude', p_latitude::text,
        'longitude', p_longitude::text
      );
    end if;
    if v_old.fulfillment_method = 'delivery' then
      perform public.restaurant_cart_set_fulfillment(
        v_new.id, 'delivery', p_zone_id, v_address, p_context.session_key
      );
    end if;
  end if;

  update public.restaurant_carts
  set delivery_zone_id = case when p_clear_delivery_zone then null else p_zone_id end,
      updated_at = now()
  where id = v_new.id
    and company_id = p_context.company_id
    and branch_id = p_branch_id
    and status = 'open';

  perform public.restaurant_cart_price(v_new.id, p_context.session_key);

  update public.restaurant_carts
  set status = 'abandoned',
      updated_at = now()
  where id = v_old.id
    and company_id = p_context.company_id
    and branch_id = v_old.branch_id
    and status = 'open';

  return v_new.id;
end;
$$;

create or replace function internal.restaurant_social_store_route(
  p_conversation_id uuid,
  p_result jsonb,
  p_clear_delivery_zone boolean
)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_context public.restaurant_social_order_contexts;
  v_branch_id uuid;
  v_zone_id uuid;
  v_lat double precision;
  v_lng double precision;
  v_cart_id uuid;
begin
  perform pg_advisory_xact_lock(
    hashtextextended('restaurant_social_route:' || p_conversation_id::text, 0)
  );

  select * into v_context
  from public.restaurant_social_order_contexts
  where conversation_id = p_conversation_id
  for update;
  if v_context.conversation_id is null then
    raise exception 'conversation_forbidden';
  end if;

  v_branch_id := nullif(p_result->>'branchId', '')::uuid;
  v_zone_id := nullif(p_result->>'zoneId', '')::uuid;
  v_lat := nullif(p_result->'location'->>'latitude', '')::double precision;
  v_lng := nullif(p_result->'location'->>'longitude', '')::double precision;
  if v_branch_id is null or v_zone_id is null then
    raise exception 'delivery_location_required';
  end if;
  if not exists (
    select 1
    from public.branches b
    where b.id = v_branch_id
      and b.company_id = v_context.company_id
      and b.deleted_at is null
      and b.status = 'active'
  ) then
    raise exception 'branch_forbidden';
  end if;
  if not exists (
    select 1
    from public.restaurant_delivery_zones z
    where z.id = v_zone_id
      and z.company_id = v_context.company_id
      and z.branch_id = v_branch_id
      and z.is_active = true
  ) then
    raise exception 'delivery_zone_inactive';
  end if;

  v_cart_id := internal.restaurant_social_replace_holding_cart(
    v_context, v_branch_id, v_zone_id, p_clear_delivery_zone, v_lat, v_lng
  );

  -- Branch and cart move together. The context guard requires the cart to
  -- already belong to the serving branch. The holding cart branch is not updated.
  update public.restaurant_social_order_contexts
  set branch_id = v_branch_id,
      cart_id = v_cart_id,
      branch_resolved = true,
      fulfillment_zone_id = v_zone_id,
      last_latitude = v_lat,
      last_longitude = v_lng,
      summary_fingerprint = case
        when branch_id is distinct from v_branch_id
          or fulfillment_zone_id is distinct from v_zone_id
          or cart_id is distinct from v_cart_id
          then null
        else summary_fingerprint
      end,
      summary_payment_method = case
        when branch_id is distinct from v_branch_id
          or fulfillment_zone_id is distinct from v_zone_id
          or cart_id is distinct from v_cart_id
          then null
        else summary_payment_method
      end,
      summary_presented_at = case
        when branch_id is distinct from v_branch_id
          or fulfillment_zone_id is distinct from v_zone_id
          or cart_id is distinct from v_cart_id
          then null
        else summary_presented_at
      end,
      updated_at = now()
  where conversation_id = p_conversation_id;
end;
$$;

create or replace function internal.restaurant_social_cart_fingerprint(
  p_cart_id uuid,
  p_payment_method text
)
returns text
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_breakdown jsonb;
  v_items jsonb;
  v_fulfillment_zone uuid;
begin
  select * into v_cart from public.restaurant_carts where id = p_cart_id;
  if v_cart.id is null then
    return null;
  end if;
  select ctx.fulfillment_zone_id into v_fulfillment_zone
  from public.restaurant_social_order_contexts ctx
  where ctx.cart_id = v_cart.id
    and ctx.company_id = v_cart.company_id
  limit 1;

  v_breakdown := internal.restaurant_cart_price_breakdown(v_cart);
  select coalesce(jsonb_agg(jsonb_build_object(
    'productId', i.product_id,
    'quantity', i.quantity,
    'variantId', i.variant_id,
    'modifierIds', internal.restaurant_cart_item_modifier_ids(i.id, i.company_id),
    'specialInstructions', i.special_instructions,
    'itemNotes', i.item_notes
  ) order by i.sort_order, i.created_at, i.id), '[]'::jsonb)
  into v_items
  from public.restaurant_cart_items i
  where i.cart_id = v_cart.id;

  return encode(
    extensions.digest(
      concat_ws('|',
        v_cart.id::text,
        v_cart.branch_id::text,
        coalesce(v_cart.fulfillment_method, ''),
        coalesce(v_cart.delivery_zone_id::text, ''),
        coalesce(v_fulfillment_zone::text, ''),
        coalesce(v_cart.delivery_address::text, ''),
        coalesce(v_cart.guest_contact::text, ''),
        coalesce(p_payment_method, ''),
        coalesce(v_breakdown->>'subtotal', ''),
        coalesce(v_breakdown->>'discount_amount', ''),
        coalesce(v_breakdown->>'tax_amount', ''),
        coalesce(v_breakdown->>'delivery_fee', ''),
        coalesce(v_breakdown->>'total', ''),
        coalesce(v_breakdown->>'currency', ''),
        v_items::text
      ),
      'sha256'
    ),
    'hex'
  );
end;
$$;

create or replace function internal.restaurant_social_assert_resolved_zone(
  p_context public.restaurant_social_order_contexts,
  p_cart public.restaurant_carts
)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if coalesce(p_context.branch_resolved, false) is not true
     or p_context.branch_id is null
     or p_cart.branch_id is distinct from p_context.branch_id then
    raise exception 'restaurant_branch_required';
  end if;
  if p_context.fulfillment_zone_id is null then
    raise exception 'restaurant_branch_required';
  end if;
  if not exists (
    select 1
    from public.restaurant_delivery_zones z
    where z.id = p_context.fulfillment_zone_id
      and z.company_id = p_context.company_id
      and z.branch_id = p_cart.branch_id
      and z.is_active = true
  ) then
    raise exception 'restaurant_summary_changed';
  end if;
  if p_cart.fulfillment_method = 'delivery'
     and p_cart.delivery_zone_id is distinct from p_context.fulfillment_zone_id then
    raise exception 'restaurant_summary_changed';
  end if;
  if p_cart.fulfillment_method = 'pickup' and p_cart.delivery_zone_id is not null then
    raise exception 'restaurant_summary_changed';
  end if;
end;
$$;

create or replace function public.restaurant_social_present_summary(
  p_conversation_id uuid,
  p_payment_method text
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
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
  if v_cart.id is null or v_cart.status <> 'open' then
    raise exception 'cart_not_found';
  end if;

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
$$;

create or replace function public.restaurant_social_assert_summary(
  p_conversation_id uuid,
  p_payment_method text
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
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
  if v_cart.status <> 'open' then
    raise exception 'cart_not_open';
  end if;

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
$$;

create or replace function internal.restaurant_social_clear_context_summary()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.fulfillment_zone_id is distinct from old.fulfillment_zone_id
     or new.cart_id is distinct from old.cart_id then
    new.summary_fingerprint := null;
    new.summary_payment_method := null;
    new.summary_presented_at := null;
  end if;
  return new;
end;
$$;

drop trigger if exists restaurant_social_contexts_clear_summary
  on public.restaurant_social_order_contexts;
create trigger restaurant_social_contexts_clear_summary
before update of fulfillment_zone_id, cart_id
on public.restaurant_social_order_contexts
for each row
execute function internal.restaurant_social_clear_context_summary();

create or replace function public.restaurant_social_context_upsert(
  p_conversation_id uuid,
  p_company_id uuid,
  p_company_channel_id uuid default null,
  p_source_channel text default null,
  p_session_key text default null,
  p_branch_id uuid default null,
  p_cart_id uuid default null,
  p_content_language text default null,
  p_last_order_id uuid default null,
  p_force_branch_change boolean default false
)
returns public.restaurant_social_order_contexts
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_conversation record;
  v_row public.restaurant_social_order_contexts;
  v_exists boolean;
  v_source text := nullif(lower(btrim(coalesce(p_source_channel, ''))), '');
  v_session text := nullif(btrim(coalesce(p_session_key, '')), '');
  v_language text := nullif(lower(btrim(coalesce(p_content_language, ''))), '');
  v_branch_id uuid;
  v_cart_id uuid;
  v_branch_switched boolean := false;
begin
  if p_company_id is null then
    raise exception 'company_required';
  end if;
  if v_language is not null and v_language not in ('ar', 'en', 'de') then
    raise exception 'unsupported_language';
  end if;

  select c.company_id, c.channel_type, c.company_channel_id
    into v_conversation
  from public.conversations c
  where c.id = p_conversation_id
    and c.company_id = p_company_id
    and c.deleted_at is null;
  if not found then
    raise exception 'conversation_forbidden';
  end if;
  if not internal.restaurant_module_enabled(p_company_id) then
    raise exception 'module_disabled';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('restaurant_social_context:' || p_conversation_id::text, 0)
  );

  select * into v_row
  from public.restaurant_social_order_contexts ctx
  where ctx.conversation_id = p_conversation_id
  for update;
  v_exists := found;

  if v_exists then
    if v_row.company_id <> p_company_id then
      raise exception 'conversation_forbidden';
    end if;
    if (p_company_channel_id is not null and p_company_channel_id <> v_row.company_channel_id)
       or (v_source is not null and v_source <> v_row.source_channel) then
      raise exception 'social_context_identity_immutable';
    end if;
    v_source := v_row.source_channel;
    v_session := v_row.session_key;
  else
    if p_company_channel_id is null then
      raise exception 'company_channel_required';
    end if;
    if v_source is null or v_source not in ('whatsapp', 'messenger', 'instagram') then
      raise exception 'invalid_source_channel';
    end if;
    if v_session is null or char_length(v_session) not between 16 and 256 then
      raise exception 'invalid_session_key';
    end if;
    if v_conversation.channel_type is distinct from v_source then
      raise exception 'source_channel_mismatch';
    end if;
    if v_conversation.company_channel_id is not null
       and v_conversation.company_channel_id <> p_company_channel_id then
      raise exception 'channel_forbidden';
    end if;
  end if;

  v_branch_id := v_row.branch_id;
  v_cart_id := v_row.cart_id;

  if p_branch_id is not null and p_branch_id is distinct from v_row.branch_id then
    if v_row.branch_id is not null then
      if not coalesce(p_force_branch_change, false) then
        raise exception 'restaurant_social_branch_locked';
      end if;
      v_branch_switched := true;
    end if;
    if not exists (
      select 1
      from public.branches b
      where b.id = p_branch_id
        and b.company_id = p_company_id
        and b.deleted_at is null
        and b.status = 'active'
    ) then
      raise exception 'branch_forbidden';
    end if;
    v_branch_id := p_branch_id;
  end if;

  if v_branch_switched then
    v_cart_id := null;
  end if;

  if p_cart_id is not null then
    if v_branch_id is null then
      raise exception 'branch_required';
    end if;
    if not exists (
      select 1
      from public.restaurant_carts c
      where c.id = p_cart_id
        and c.company_id = p_company_id
        and c.branch_id = v_branch_id
        and c.session_key = v_session
    ) then
      raise exception 'cart_forbidden';
    end if;
    v_cart_id := p_cart_id;
  end if;

  if v_exists then
    update public.restaurant_social_order_contexts ctx
    set branch_id = v_branch_id,
        cart_id = v_cart_id,
        content_language = coalesce(v_language, ctx.content_language),
        last_order_id = coalesce(p_last_order_id, ctx.last_order_id),
        summary_fingerprint = case
          when v_cart_id is distinct from ctx.cart_id then null
          else ctx.summary_fingerprint
        end,
        summary_payment_method = case
          when v_cart_id is distinct from ctx.cart_id then null
          else ctx.summary_payment_method
        end,
        summary_presented_at = case
          when v_cart_id is distinct from ctx.cart_id then null
          else ctx.summary_presented_at
        end,
        updated_at = now()
    where ctx.conversation_id = p_conversation_id
    returning * into v_row;
  else
    insert into public.restaurant_social_order_contexts (
      conversation_id, company_id, company_channel_id, source_channel, session_key,
      branch_id, cart_id, content_language, last_order_id
    ) values (
      p_conversation_id,
      p_company_id,
      p_company_channel_id,
      v_source,
      v_session,
      v_branch_id,
      v_cart_id,
      v_language,
      p_last_order_id
    )
    returning * into v_row;
  end if;

  return v_row;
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
    -- Same-cart retry returns the original order. A different cart cannot
    -- reuse the key, including service_role callers.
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
       or not internal.restaurant_merchant_verified(v_cart.company_id) then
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
      quantity, unit_price, line_subtotal, currency, variant_snapshot,
      modifiers_snapshot, special_instructions, item_notes, sort_order
    ) values (
      v_order.id,
      v_cart.company_id,
      (v_item->>'product_id')::uuid,
      v_item->>'product_name',
      nullif(v_item->>'product_description', ''),
      (v_item->>'quantity')::integer,
      round((v_item->>'unit_price')::numeric, 2),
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

comment on function internal.restaurant_social_store_route(uuid, jsonb, boolean) is
  'Stores a covered pickup or delivery route. Replaces an open holding-branch cart instead of changing restaurant_carts.branch_id.';

revoke all on function internal.restaurant_social_as_service_role() from public, anon, authenticated;
revoke all on function internal.restaurant_social_replace_holding_cart(public.restaurant_social_order_contexts, uuid, uuid, boolean, double precision, double precision) from public, anon, authenticated;
revoke all on function internal.restaurant_social_assert_resolved_zone(public.restaurant_social_order_contexts, public.restaurant_carts) from public, anon, authenticated;
revoke all on function public.restaurant_social_present_summary(uuid, text) from public, anon, authenticated;
revoke all on function public.restaurant_social_assert_summary(uuid, text) from public, anon, authenticated;
grant execute on function public.restaurant_social_present_summary(uuid, text) to service_role;
grant execute on function public.restaurant_social_assert_summary(uuid, text) to service_role;

do $$
begin
  if pg_get_functiondef('internal.restaurant_social_store_route(uuid,jsonb,boolean)'::regprocedure)
       like '%set branch_id = v_branch_id,%delivery_zone_id%' then
    raise exception '579 fail-closed: routing must not rewrite cart branch_id';
  end if;
  if pg_get_functiondef('internal.restaurant_social_cart_fingerprint(uuid,text)'::regprocedure)
       not like '%fulfillment_zone_id%' then
    raise exception '579 fail-closed: fingerprint must include the pickup fulfillment zone';
  end if;
  if pg_get_functiondef('public.restaurant_social_present_summary(uuid,text)'::regprocedure)
       not like '%branchName%' then
    raise exception '579 fail-closed: summary must return the resolved branch name';
  end if;
end $$;
