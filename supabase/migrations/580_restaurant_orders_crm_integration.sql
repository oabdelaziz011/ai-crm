/**
 * Migration 580 — Restaurant orders CRM integration (Phase 4).
 *
 * - Link a successful restaurant order to one CRM customer using trusted identity.
 * - Convert the originating lead only after that order exists, and record the conversion.
 * - Expose company-scoped, branch-aware CRM order history without rewriting financial snapshots.
 * - Website guest contact is not a trusted identity and is never used to match an existing customer.
 *
 * DO NOT apply to production without explicit approval.
 */

create index if not exists idx_restaurant_orders_company_customer_created
  on public.restaurant_orders (company_id, customer_id, created_at desc)
  where customer_id is not null;

create or replace function internal.restaurant_crm_can_view_orders()
returns boolean
language sql
stable
security definer
set search_path = public, internal
as $$
  select internal.super_admin_cross_company()
    or (
      internal.current_company_id() is not null
      and (
        internal.company_has_permission(internal.current_company_id(), 'customers.view')
        or internal.company_has_permission(internal.current_company_id(), 'restaurant.orders.view')
        or internal.company_has_permission(internal.current_company_id(), 'restaurant.orders.manage')
        or internal.company_has_permission(internal.current_company_id(), 'restaurant.pos.manage')
      )
    );
$$;

create or replace function internal.restaurant_crm_branch_visible(p_company_id uuid, p_branch_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, internal
as $$
  select internal.super_admin_cross_company()
    or internal.company_has_permission(p_company_id, 'restaurant.orders.manage')
    or (
      exists (
        select 1
        from public.user_branch_assignments a
        where a.company_id = p_company_id
          and a.user_id = auth.uid()
      )
      and internal.restaurant_branch_in_scope(p_branch_id)
    )
    or (
      not exists (
        select 1
        from public.user_branch_assignments a
        where a.company_id = p_company_id
          and a.user_id = auth.uid()
      )
      and (
        internal.company_has_permission(p_company_id, 'customers.view')
        or internal.company_has_permission(p_company_id, 'restaurant.orders.view')
        or internal.company_has_permission(p_company_id, 'restaurant.pos.manage')
      )
    );
$$;

create or replace function internal.restaurant_crm_link_order_customer(
  p_company_id uuid,
  p_order_id uuid,
  p_customer_id uuid,
  p_conversation_id uuid,
  p_lead_id uuid,
  p_source_channel text
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_lead public.leads;
  v_converted boolean := false;
begin
  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and company_id = p_company_id
  for update;
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;

  if v_order.customer_id is not null and v_order.customer_id is distinct from p_customer_id then
    return jsonb_build_object(
      'linked', false,
      'reason', 'order_customer_conflict',
      'customerId', v_order.customer_id,
      'orderId', v_order.id
    );
  end if;

  if not exists (
    select 1 from public.customers c
    where c.id = p_customer_id and c.company_id = p_company_id
  ) then
    return jsonb_build_object('linked', false, 'reason', 'customer_company_mismatch', 'customerId', null);
  end if;

  update public.restaurant_orders
  set customer_id = p_customer_id
  where id = v_order.id
    and company_id = p_company_id
    and customer_id is null;

  if v_order.cart_id is not null then
    update public.restaurant_carts
    set customer_id = p_customer_id
    where id = v_order.cart_id
      and company_id = p_company_id
      and customer_id is null;
  end if;

  if p_conversation_id is not null then
    update public.conversations
    set customer_id = coalesce(customer_id, p_customer_id),
        metadata = coalesce(metadata, '{}'::jsonb)
          || jsonb_build_object(
            'trustedChannelCustomerId', p_customer_id::text,
            'restaurantOrderCustomerId', p_customer_id::text,
            'restaurantOrderSourceChannel', p_source_channel
          )
    where id = p_conversation_id
      and company_id = p_company_id
      and deleted_at is null
      and (customer_id is null or customer_id = p_customer_id);
  end if;

  if p_lead_id is not null then
    select * into v_lead
    from public.leads
    where id = p_lead_id
      and company_id = p_company_id
      and deleted_at is null
    for update;

    if v_lead.id is not null then
      if v_lead.customer_id is not null and v_lead.customer_id is distinct from p_customer_id then
        return jsonb_build_object(
          'linked', true,
          'customerId', p_customer_id,
          'orderId', v_order.id,
          'leadId', v_lead.id,
          'leadConverted', false,
          'reason', 'lead_customer_conflict'
        );
      end if;

      update public.leads
      set customer_id = p_customer_id,
          lifecycle_status = 'converted',
          converted_at = coalesce(converted_at, now()),
          conversation_id = coalesce(conversation_id, p_conversation_id),
          updated_at = now()
      where id = v_lead.id
        and company_id = p_company_id;

      if v_lead.lifecycle_status is distinct from 'converted' or v_lead.customer_id is null then
        insert into public.lead_conversion_history (
          company_id, lead_id, customer_id, converted_by, preserved_payload
        ) values (
          p_company_id,
          v_lead.id,
          p_customer_id,
          null,
          jsonb_build_object(
            'source', 'restaurant_order',
            'orderId', v_order.id,
            'conversationId', p_conversation_id,
            'sourceChannel', p_source_channel,
            'previousLifecycle', v_lead.lifecycle_status
          )
        );
        insert into public.lead_history (
          company_id, lead_id, field_name, previous_value, new_value, change_action, actor_user_id
        ) values (
          p_company_id,
          v_lead.id,
          'lifecycle_status',
          v_lead.lifecycle_status,
          'converted',
          'restaurant_order_convert',
          null
        );
        v_converted := true;
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'linked', true,
    'customerId', p_customer_id,
    'orderId', v_order.id,
    'leadId', p_lead_id,
    'leadConverted', v_converted,
    'conversationId', p_conversation_id,
    'sourceChannel', p_source_channel
  );
end;
$$;

create or replace function public.restaurant_social_attach_customer(
  p_conversation_id uuid,
  p_order_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_context public.restaurant_social_order_contexts;
  v_order public.restaurant_orders;
  v_conversation public.conversations;
  v_customer_id uuid;
  v_owner uuid;
  v_sender text;
  v_digits text;
  v_matches integer;
  v_name text;
  v_e164 text;
  v_created boolean := false;
  v_lead_id uuid;
  v_existing_order_customer uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'restaurant_social_forbidden';
  end if;

  select * into v_context
  from public.restaurant_social_order_contexts
  where conversation_id = p_conversation_id;
  if v_context.conversation_id is null then
    raise exception 'conversation_forbidden';
  end if;

  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and company_id = v_context.company_id
  for update;
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;
  if v_order.cart_id is distinct from v_context.cart_id
     and v_order.id is distinct from v_context.last_order_id then
    raise exception 'conversation_forbidden';
  end if;

  select * into v_conversation
  from public.conversations
  where id = p_conversation_id
    and company_id = v_context.company_id
    and deleted_at is null;
  if v_conversation.id is null then
    raise exception 'conversation_forbidden';
  end if;

  v_lead_id := v_conversation.lead_id;
  v_existing_order_customer := v_order.customer_id;
  v_customer_id := coalesce(v_existing_order_customer, internal.restaurant_social_trusted_customer(p_conversation_id));

  if v_customer_id is null and v_lead_id is not null then
    select l.customer_id into v_customer_id
    from public.leads l
    where l.id = v_lead_id
      and l.company_id = v_context.company_id
      and l.deleted_at is null
      and l.customer_id is not null;
  end if;

  select s.sender_external_id into v_sender
  from public.channel_sessions s
  where s.conversation_id = p_conversation_id
    and s.company_id = v_context.company_id
  order by s.updated_at desc
  limit 1;
  v_sender := nullif(btrim(coalesce(v_sender, '')), '');
  v_digits := nullif(regexp_replace(coalesce(v_sender, ''), '\D', '', 'g'), '');

  if v_customer_id is null and v_context.source_channel in ('messenger', 'instagram') and v_sender is not null then
    select count(*)::integer into v_matches
    from public.customer_channel_identities i
    where i.company_id = v_context.company_id
      and i.channel_key = v_context.source_channel
      and i.external_id = v_sender;
    if v_matches > 1 then
      return jsonb_build_object('linked', false, 'reason', 'ambiguous_channel_identity', 'customerId', null);
    end if;
    if v_matches = 1 then
      select i.customer_id into v_customer_id
      from public.customer_channel_identities i
      where i.company_id = v_context.company_id
        and i.channel_key = v_context.source_channel
        and i.external_id = v_sender
      limit 1;
    end if;
  end if;

  -- Trusted WhatsApp sender only. A typed guest phone never matches an existing customer.
  if v_customer_id is null and v_context.source_channel = 'whatsapp' and v_digits is not null then
    select count(*)::integer into v_matches
    from public.customers c
    where c.company_id = v_context.company_id
      and (
        regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') = v_digits
        or regexp_replace(coalesce(c.phone_e164, ''), '\D', '', 'g') = v_digits
        or regexp_replace(coalesce(c.phone_national, ''), '\D', '', 'g') = v_digits
        or (
          length(v_digits) = 12
          and left(v_digits, 2) = '20'
          and regexp_replace(coalesce(c.phone_national, ''), '\D', '', 'g') = '0' || substr(v_digits, 3)
        )
        or (
          length(v_digits) = 11
          and left(v_digits, 1) = '0'
          and regexp_replace(coalesce(c.phone_e164, ''), '\D', '', 'g') = '20' || substr(v_digits, 2)
        )
      );
    if v_matches > 1 then
      return jsonb_build_object('linked', false, 'reason', 'ambiguous_channel_identity', 'customerId', null);
    end if;
    if v_matches = 1 then
      select c.id into v_customer_id
      from public.customers c
      where c.company_id = v_context.company_id
        and (
          regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') = v_digits
          or regexp_replace(coalesce(c.phone_e164, ''), '\D', '', 'g') = v_digits
          or regexp_replace(coalesce(c.phone_national, ''), '\D', '', 'g') = v_digits
          or (
            length(v_digits) = 12
            and left(v_digits, 2) = '20'
            and regexp_replace(coalesce(c.phone_national, ''), '\D', '', 'g') = '0' || substr(v_digits, 3)
          )
          or (
            length(v_digits) = 11
            and left(v_digits, 1) = '0'
            and regexp_replace(coalesce(c.phone_e164, ''), '\D', '', 'g') = '20' || substr(v_digits, 2)
          )
        )
      limit 1;
    end if;
  end if;

  if v_customer_id is not null and not exists (
    select 1 from public.customers c
    where c.id = v_customer_id and c.company_id = v_context.company_id
  ) then
    return jsonb_build_object('linked', false, 'reason', 'customer_company_mismatch', 'customerId', null);
  end if;

  if v_customer_id is null then
    select p.user_id into v_owner
    from public.profiles p
    where p.company_id = v_context.company_id
      and coalesce(p.is_active, true)
      and p.user_id is not null
    order by p.created_at
    limit 1;
    if v_owner is null then
      return jsonb_build_object('linked', false, 'reason', 'customer_owner_missing', 'customerId', null);
    end if;

    v_name := nullif(btrim(coalesce(v_order.guest_contact->>'name', '')), '');
    if v_name is null then
      v_name := 'Channel customer';
    end if;
    if v_context.source_channel = 'whatsapp' and v_digits is not null and length(v_digits) between 8 and 15 then
      v_e164 := '+' || v_digits;
    end if;

    insert into public.customers (
      user_id, company_id, name, phone, phone_e164, phone_region_source, source, status
    ) values (
      v_owner,
      v_context.company_id,
      left(v_name, 200),
      case when v_context.source_channel = 'whatsapp' then v_digits else null end,
      case when v_context.source_channel = 'whatsapp' then v_e164 else null end,
      case when v_context.source_channel = 'whatsapp' and v_e164 is not null then 'channel' else null end,
      v_context.source_channel,
      'active'
    )
    returning id into v_customer_id;
    v_created := true;
  end if;

  if v_context.source_channel in ('messenger', 'instagram') and v_sender is not null then
    insert into public.customer_channel_identities (company_id, customer_id, channel_key, external_id)
    values (v_context.company_id, v_customer_id, v_context.source_channel, v_sender)
    on conflict (company_id, channel_key, external_id) do nothing;

    if not exists (
      select 1
      from public.customer_channel_identities i
      where i.company_id = v_context.company_id
        and i.channel_key = v_context.source_channel
        and i.external_id = v_sender
        and i.customer_id = v_customer_id
    ) then
      return jsonb_build_object('linked', false, 'reason', 'ambiguous_channel_identity', 'customerId', null);
    end if;
  end if;

  return internal.restaurant_crm_link_order_customer(
    v_context.company_id,
    v_order.id,
    v_customer_id,
    p_conversation_id,
    v_lead_id,
    v_context.source_channel
  ) || jsonb_build_object('created', v_created);
end;
$$;

create or replace function public.restaurant_website_attach_customer(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_customer_id uuid;
  v_owner uuid;
  v_name text;
  v_created boolean := false;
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

  -- Typed website name and phone are unverified. They never select an existing customer.
  if v_order.customer_id is not null then
    if not exists (
      select 1 from public.customers c
      where c.id = v_order.customer_id and c.company_id = v_order.company_id
    ) then
      return jsonb_build_object('linked', false, 'reason', 'customer_company_mismatch', 'customerId', null);
    end if;
    return jsonb_build_object(
      'linked', true,
      'created', false,
      'customerId', v_order.customer_id,
      'orderId', v_order.id,
      'sourceChannel', 'website'
    );
  end if;

  select p.user_id into v_owner
  from public.profiles p
  where p.company_id = v_order.company_id
    and coalesce(p.is_active, true)
    and p.user_id is not null
  order by p.created_at
  limit 1;
  if v_owner is null then
    return jsonb_build_object('linked', false, 'reason', 'customer_owner_missing', 'customerId', null);
  end if;

  v_name := nullif(btrim(coalesce(v_order.guest_contact->>'name', '')), '');
  if v_name is null then
    v_name := 'Website customer';
  end if;

  insert into public.customers (
    user_id, company_id, name, phone, phone_e164, source, status
  ) values (
    v_owner,
    v_order.company_id,
    left(v_name, 200),
    null,
    null,
    'website',
    'active'
  )
  returning id into v_customer_id;
  v_created := true;

  return internal.restaurant_crm_link_order_customer(
    v_order.company_id,
    v_order.id,
    v_customer_id,
    null,
    null,
    'website'
  ) || jsonb_build_object('created', v_created);
end;
$$;

create or replace function public.restaurant_customer_orders(p_customer_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_rows jsonb;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.restaurant_crm_can_view_orders() then
    raise exception 'restaurant_orders_forbidden';
  end if;
  if not exists (
    select 1 from public.customers c where c.id = p_customer_id and c.company_id = v_company_id
  ) then
    raise exception 'customer_not_found';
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
        'order_type', o.order_type,
        'status', o.status,
        'kitchen_status', o.kitchen_status,
        'payment_status', o.payment_status,
        'total', o.total,
        'currency', btrim(o.currency),
        'created_at', o.created_at,
        'source_channel', o.source_channel,
        'fulfillment_method', o.fulfillment_method,
        'branch_id', o.branch_id,
        'branch_name', coalesce(b.name, ''),
        'conversation_id', ctx.conversation_id,
        'lead_id', coalesce(conv.lead_id, lead_row.id),
        'cashier_name', coalesce(nullif(btrim(p.full_name), ''), nullif(btrim(p.email), ''), ''),
        'driver_name', coalesce(d.name, '')
      ) as row_data
    from public.restaurant_orders o
    left join public.branches b on b.id = o.branch_id and b.company_id = o.company_id
    left join public.profiles p on p.user_id = o.created_by
    left join public.restaurant_social_order_contexts ctx
      on ctx.last_order_id = o.id and ctx.company_id = o.company_id
    left join public.conversations conv
      on conv.id = ctx.conversation_id and conv.company_id = o.company_id
    left join lateral (
      select l.id
      from public.leads l
      where l.company_id = o.company_id
        and l.customer_id = p_customer_id
        and l.deleted_at is null
      order by l.converted_at desc nulls last, l.created_at desc
      limit 1
    ) lead_row on true
    left join lateral (
      select drv.name
      from public.restaurant_delivery_assignments a
      join public.restaurant_drivers drv on drv.id = a.driver_id
      where a.order_id = o.id
      order by a.assigned_at desc
      limit 1
    ) d on true
    where o.company_id = v_company_id
      and o.customer_id = p_customer_id
      and internal.restaurant_crm_branch_visible(o.company_id, o.branch_id)
    order by o.created_at desc
    limit 100
  ) listed;
  return coalesce(v_rows, '[]'::jsonb);
end;
$$;

create or replace function public.restaurant_customer_crm_links(p_customer_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.restaurant_crm_can_view_orders() then
    raise exception 'restaurant_orders_forbidden';
  end if;
  if not exists (
    select 1 from public.customers c where c.id = p_customer_id and c.company_id = v_company_id
  ) then
    raise exception 'customer_not_found';
  end if;

  return jsonb_build_object(
    'leads', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', l.id,
        'title', l.title,
        'lifecycle_status', l.lifecycle_status,
        'converted_at', l.converted_at,
        'conversation_id', l.conversation_id
      ) order by l.converted_at desc nulls last, l.created_at desc)
      from public.leads l
      where l.company_id = v_company_id
        and l.customer_id = p_customer_id
        and l.deleted_at is null
    ), '[]'::jsonb),
    'conversations', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id,
        'channel_type', c.channel_type,
        'lead_id', c.lead_id
      ) order by c.updated_at desc)
      from public.conversations c
      where c.company_id = v_company_id
        and c.customer_id = p_customer_id
        and c.deleted_at is null
    ), '[]'::jsonb),
    'channelIdentities', coalesce((
      select jsonb_agg(jsonb_build_object(
        'channel_key', i.channel_key,
        'external_id', i.external_id
      ) order by i.channel_key, i.created_at)
      from public.customer_channel_identities i
      where i.company_id = v_company_id
        and i.customer_id = p_customer_id
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.restaurant_crm_order_list(
  p_search text default null,
  p_status text default null,
  p_payment_status text default null,
  p_fulfillment_method text default null,
  p_source_channel text default null,
  p_branch_id uuid default null,
  p_from date default null,
  p_to date default null,
  p_limit integer default 25,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_limit integer := greatest(1, least(coalesce(p_limit, 25), 100));
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_total integer;
  v_rows jsonb;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.restaurant_crm_can_view_orders() then
    raise exception 'restaurant_orders_forbidden';
  end if;
  if p_branch_id is not null and not exists (
    select 1 from public.branches b
    where b.id = p_branch_id and b.company_id = v_company_id and b.deleted_at is null
  ) then
    raise exception 'branch_not_found';
  end if;

  select count(*)::integer into v_total
  from public.restaurant_orders o
  left join public.customers c on c.id = o.customer_id and c.company_id = o.company_id
  where o.company_id = v_company_id
    and internal.restaurant_crm_branch_visible(o.company_id, o.branch_id)
    and (p_branch_id is null or o.branch_id = p_branch_id)
    and (p_status is null or o.status = p_status)
    and (p_payment_status is null or o.payment_status = p_payment_status)
    and (p_fulfillment_method is null or o.fulfillment_method = p_fulfillment_method)
    and (p_source_channel is null or o.source_channel = p_source_channel)
    and (p_from is null or o.created_at >= p_from::timestamptz)
    and (p_to is null or o.created_at < (p_to + 1)::timestamptz)
    and (
      v_search is null
      or o.order_number ilike '%' || v_search || '%'
      or coalesce(o.display_number::text, '') ilike '%' || v_search || '%'
      or coalesce(c.name, '') ilike '%' || v_search || '%'
      or coalesce(o.guest_contact->>'name', '') ilike '%' || v_search || '%'
    );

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
        'customer_id', o.customer_id,
        'customer_name', coalesce(nullif(btrim(c.name), ''), nullif(btrim(o.guest_contact->>'name'), ''), ''),
        'source_channel', o.source_channel,
        'fulfillment_method', o.fulfillment_method,
        'branch_id', o.branch_id,
        'branch_name', coalesce(b.name, ''),
        'status', o.status,
        'payment_status', o.payment_status,
        'total', o.total,
        'currency', btrim(o.currency),
        'created_at', o.created_at
      ) as row_data
    from public.restaurant_orders o
    left join public.customers c on c.id = o.customer_id and c.company_id = o.company_id
    left join public.branches b on b.id = o.branch_id and b.company_id = o.company_id
    where o.company_id = v_company_id
      and internal.restaurant_crm_branch_visible(o.company_id, o.branch_id)
      and (p_branch_id is null or o.branch_id = p_branch_id)
      and (p_status is null or o.status = p_status)
      and (p_payment_status is null or o.payment_status = p_payment_status)
      and (p_fulfillment_method is null or o.fulfillment_method = p_fulfillment_method)
      and (p_source_channel is null or o.source_channel = p_source_channel)
      and (p_from is null or o.created_at >= p_from::timestamptz)
      and (p_to is null or o.created_at < (p_to + 1)::timestamptz)
      and (
        v_search is null
        or o.order_number ilike '%' || v_search || '%'
        or coalesce(o.display_number::text, '') ilike '%' || v_search || '%'
        or coalesce(c.name, '') ilike '%' || v_search || '%'
        or coalesce(o.guest_contact->>'name', '') ilike '%' || v_search || '%'
      )
    order by o.created_at desc
    limit v_limit offset v_offset
  ) listed;

  return jsonb_build_object(
    'rows', coalesce(v_rows, '[]'::jsonb),
    'total', coalesce(v_total, 0),
    'limit', v_limit,
    'offset', v_offset,
    'branches', coalesce((
      select jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name) order by b.name)
      from public.branches b
      where b.company_id = v_company_id
        and b.deleted_at is null
        and internal.restaurant_crm_branch_visible(b.company_id, b.id)
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.restaurant_crm_order_get(p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_order public.restaurant_orders;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.restaurant_crm_can_view_orders() then
    raise exception 'restaurant_orders_forbidden';
  end if;

  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and company_id = v_company_id;
  if v_order.id is null or not internal.restaurant_crm_branch_visible(v_order.company_id, v_order.branch_id) then
    raise exception 'order_not_found';
  end if;

  return jsonb_build_object(
    'order', jsonb_build_object(
      'id', v_order.id,
      'order_number', v_order.order_number,
      'display_number', v_order.display_number,
      'display_date', v_order.display_date,
      'customer_id', v_order.customer_id,
      'guest_contact', v_order.guest_contact,
      'source_channel', v_order.source_channel,
      'fulfillment_method', v_order.fulfillment_method,
      'branch_id', v_order.branch_id,
      'branch_name', coalesce((select b.name from public.branches b where b.id = v_order.branch_id), ''),
      'delivery_address_snapshot', v_order.delivery_address_snapshot,
      'currency', btrim(v_order.currency),
      'subtotal', v_order.subtotal,
      'delivery_fee', v_order.delivery_fee,
      'tax_amount', v_order.tax_amount,
      'total', v_order.total,
      'tax_mode', v_order.tax_mode,
      'tax_percent', v_order.tax_percent,
      'pricing_breakdown', v_order.pricing_breakdown,
      'status', v_order.status,
      'payment_status', v_order.payment_status,
      'fulfillment_status', v_order.fulfillment_status,
      'created_at', v_order.created_at,
      'confirmed_at', v_order.confirmed_at
    ),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', i.id,
        'product_name', i.product_name,
        'quantity', i.quantity,
        'unit_price', i.unit_price,
        'line_subtotal', i.line_subtotal,
        'currency', btrim(i.currency),
        'variant_snapshot', i.variant_snapshot,
        'modifiers_snapshot', i.modifiers_snapshot,
        'special_instructions', i.special_instructions
      ) order by i.sort_order, i.created_at, i.id)
      from public.restaurant_order_items i
      where i.order_id = v_order.id
        and i.company_id = v_order.company_id
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function internal.restaurant_crm_can_view_orders() from public, anon, authenticated;
revoke all on function internal.restaurant_crm_branch_visible(uuid, uuid) from public, anon, authenticated;
revoke all on function internal.restaurant_crm_link_order_customer(uuid, uuid, uuid, uuid, uuid, text) from public, anon, authenticated;

revoke all on function public.restaurant_social_attach_customer(uuid, uuid) from public, anon, authenticated;
grant execute on function public.restaurant_social_attach_customer(uuid, uuid) to service_role;

revoke all on function public.restaurant_website_attach_customer(uuid) from public, anon, authenticated;
grant execute on function public.restaurant_website_attach_customer(uuid) to service_role;

revoke all on function public.restaurant_customer_orders(uuid) from public, anon;
grant execute on function public.restaurant_customer_orders(uuid) to authenticated, service_role;

revoke all on function public.restaurant_customer_crm_links(uuid) from public, anon;
grant execute on function public.restaurant_customer_crm_links(uuid) to authenticated, service_role;

revoke all on function public.restaurant_crm_order_list(text, text, text, text, text, uuid, date, date, integer, integer) from public, anon;
grant execute on function public.restaurant_crm_order_list(text, text, text, text, text, uuid, date, date, integer, integer) to authenticated, service_role;

revoke all on function public.restaurant_crm_order_get(uuid) from public, anon;
grant execute on function public.restaurant_crm_order_get(uuid) to authenticated, service_role;
