-- Atomic sales order create: header + items + status event in one transaction.
-- Version 486: Production tip is already 485 (484 product tools, 485 customer order tools).
-- Idempotent on (company_id, confirmation_fingerprint) when fingerprint is non-empty.
-- SECURITY DEFINER: service_role only; forces COD/unpaid; validates tenant FKs.
-- Confirmation gates (customerConfirmed, ai_order_collection) remain in application layer.

create or replace function public.sales_order_create_atomic(
  p_order jsonb,
  p_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company_id uuid := nullif(p_order->>'company_id', '')::uuid;
  v_fingerprint text := coalesce(p_order->>'confirmation_fingerprint', '');
  v_existing public.sales_orders%rowtype;
  v_order public.sales_orders%rowtype;
  v_item jsonb;
  v_sort integer := 0;
  v_actor uuid := nullif(p_order->>'created_by', '')::uuid;
  v_status text := coalesce(nullif(p_order->>'status', ''), 'pending_approval');
  v_customer_id uuid := nullif(p_order->>'customer_id', '')::uuid;
  v_zone_id uuid := nullif(p_order->>'delivery_zone_id', '')::uuid;
  v_conversation_id uuid := nullif(p_order->>'conversation_id', '')::uuid;
  v_jwt_role text := coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(auth.role(), ''),
    ''
  );
begin
  -- Privilege: service_role JWT (webhook/AI ports). Direct postgres/supabase_admin
  -- is allowed only for local integration harnesses with no JWT claim present.
  if v_jwt_role = 'authenticated' or v_jwt_role = 'anon' then
    raise exception 'SALES_ORDER_FORBIDDEN_ROLE' using errcode = '42501';
  end if;
  if v_jwt_role is distinct from 'service_role'
     and current_user not in ('postgres', 'supabase_admin') then
    raise exception 'SALES_ORDER_FORBIDDEN_ROLE' using errcode = '42501';
  end if;

  if v_company_id is null then
    raise exception 'SALES_ORDER_COMPANY_REQUIRED' using errcode = 'P0001';
  end if;

  if not exists (select 1 from public.companies c where c.id = v_company_id) then
    raise exception 'SALES_ORDER_COMPANY_NOT_FOUND' using errcode = 'P0002';
  end if;

  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) < 1 then
    raise exception 'SALES_ORDER_ITEMS_REQUIRED' using errcode = 'P0001';
  end if;

  -- Never trust caller-supplied payment / status beyond the supported AI create path.
  if v_status not in ('pending_approval', 'confirmed') then
    raise exception 'SALES_ORDER_STATUS_INVALID' using errcode = 'P0001';
  end if;

  if v_customer_id is not null then
    if not exists (
      select 1 from public.customers cu
      where cu.id = v_customer_id and cu.company_id = v_company_id
    ) then
      raise exception 'SALES_ORDER_CUSTOMER_TENANT_MISMATCH' using errcode = 'P0001';
    end if;
  end if;

  if v_zone_id is not null then
    if not exists (
      select 1 from public.company_delivery_zones z
      where z.id = v_zone_id and z.company_id = v_company_id
    ) then
      raise exception 'SALES_ORDER_ZONE_TENANT_MISMATCH' using errcode = 'P0001';
    end if;
  end if;

  if v_conversation_id is not null then
    if not exists (
      select 1 from public.conversations conv
      where conv.id = v_conversation_id and conv.company_id = v_company_id
    ) then
      -- conversations table naming may differ; fail closed only when the row exists elsewhere
      if exists (select 1 from public.conversations conv where conv.id = v_conversation_id) then
        raise exception 'SALES_ORDER_CONVERSATION_TENANT_MISMATCH' using errcode = 'P0001';
      end if;
    end if;
  end if;

  if v_fingerprint <> '' then
    select * into v_existing
    from public.sales_orders
    where company_id = v_company_id
      and confirmation_fingerprint = v_fingerprint
    limit 1;
    if found then
      return jsonb_build_object(
        'order_id', v_existing.id,
        'order_number', v_existing.order_number,
        'status', v_existing.status,
        'customer_id', v_existing.customer_id,
        'already_existed', true
      );
    end if;
  end if;

  begin
    insert into public.sales_orders (
      company_id,
      order_number,
      status,
      payment_method,
      customer_id,
      customer_name,
      customer_phone,
      customer_email,
      preferred_language,
      conversation_id,
      delivery_zone_id,
      delivery_governorate,
      delivery_city_area,
      delivery_address,
      delivery_notes,
      delivery_lat,
      delivery_lng,
      delivery_location_url,
      customer_secondary_phone,
      eta_min_snapshot,
      eta_max_snapshot,
      eta_unit_snapshot,
      delivery_fee,
      subtotal,
      total_amount,
      currency,
      require_human_approval,
      source_channel,
      payment_status,
      ai_employee_id,
      assigned_salesperson_id,
      created_by_ai,
      confirmation_fingerprint,
      created_by,
      updated_by
    ) values (
      v_company_id,
      p_order->>'order_number',
      v_status,
      'cash_on_delivery', -- forced; ignore caller payment_method
      v_customer_id,
      coalesce(p_order->>'customer_name', ''),
      coalesce(p_order->>'customer_phone', ''),
      coalesce(p_order->>'customer_email', ''),
      coalesce(p_order->>'preferred_language', ''),
      v_conversation_id,
      v_zone_id,
      coalesce(p_order->>'delivery_governorate', ''),
      coalesce(p_order->>'delivery_city_area', ''),
      coalesce(p_order->>'delivery_address', ''),
      coalesce(p_order->>'delivery_notes', ''),
      nullif(p_order->>'delivery_lat', '')::double precision,
      nullif(p_order->>'delivery_lng', '')::double precision,
      coalesce(p_order->>'delivery_location_url', ''),
      coalesce(p_order->>'customer_secondary_phone', ''),
      nullif(p_order->>'eta_min_snapshot', '')::integer,
      nullif(p_order->>'eta_max_snapshot', '')::integer,
      nullif(p_order->>'eta_unit_snapshot', ''),
      coalesce((p_order->>'delivery_fee')::numeric, 0),
      coalesce((p_order->>'subtotal')::numeric, 0),
      coalesce((p_order->>'total_amount')::numeric, 0),
      coalesce(nullif(p_order->>'currency', ''), 'EGP'),
      coalesce((p_order->>'require_human_approval')::boolean, true),
      coalesce(p_order->>'source_channel', ''),
      'unpaid', -- forced; ignore caller payment_status
      nullif(p_order->>'ai_employee_id', '')::uuid,
      nullif(p_order->>'assigned_salesperson_id', '')::uuid,
      coalesce((p_order->>'created_by_ai')::boolean, false),
      v_fingerprint,
      v_actor,
      v_actor
    )
    returning * into v_order;
  exception
    when unique_violation then
      if v_fingerprint <> '' then
        select * into v_existing
        from public.sales_orders
        where company_id = v_company_id
          and confirmation_fingerprint = v_fingerprint
        limit 1;
        if found then
          return jsonb_build_object(
            'order_id', v_existing.id,
            'order_number', v_existing.order_number,
            'status', v_existing.status,
            'customer_id', v_existing.customer_id,
            'already_existed', true
          );
        end if;
      end if;
      raise;
  end;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    insert into public.sales_order_items (
      company_id,
      order_id,
      product_id,
      product_name,
      product_sku,
      quantity,
      unit_price,
      line_total,
      sort_order
    ) values (
      v_company_id,
      v_order.id,
      nullif(v_item->>'product_id', '')::uuid,
      coalesce(v_item->>'product_name', 'Item'),
      coalesce(v_item->>'product_sku', ''),
      coalesce((v_item->>'quantity')::numeric, 1),
      coalesce((v_item->>'unit_price')::numeric, 0),
      coalesce((v_item->>'line_total')::numeric, 0),
      coalesce((v_item->>'sort_order')::integer, v_sort)
    );
    v_sort := v_sort + 1;
  end loop;

  insert into public.sales_order_status_events (
    company_id,
    order_id,
    from_status,
    to_status,
    note,
    changed_by
  ) values (
    v_company_id,
    v_order.id,
    null,
    v_order.status,
    case
      when coalesce((p_order->>'created_by_ai')::boolean, false)
        then 'Created by AI after explicit customer confirmation'
      else 'Sales order created'
    end,
    v_actor
  );

  return jsonb_build_object(
    'order_id', v_order.id,
    'order_number', v_order.order_number,
    'status', v_order.status,
    'customer_id', v_order.customer_id,
    'already_existed', false
  );
end;
$$;

revoke all on function public.sales_order_create_atomic(jsonb, jsonb) from public;
revoke all on function public.sales_order_create_atomic(jsonb, jsonb) from authenticated;
grant execute on function public.sales_order_create_atomic(jsonb, jsonb)
  to service_role;

comment on function public.sales_order_create_atomic(jsonb, jsonb) is
  'Atomically create sales_orders + items + status event; service_role only; COD unpaid; fingerprint idempotent.';
