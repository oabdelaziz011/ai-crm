-- Sales Order ↔ Lead attribution (originating Lead per order).
-- Local tip after 490. Additive only: nullable lead_id, tenant checks, approve RPC.
-- Does not create customers or convert leads. Backfill is application-managed.

-- ---------------------------------------------------------------------------
-- 1) Schema: originating lead on sales_orders
-- ---------------------------------------------------------------------------
alter table public.sales_orders
  add column if not exists lead_id uuid null references public.leads(id) on delete set null;

create index if not exists sales_orders_company_lead_idx
  on public.sales_orders (company_id, lead_id)
  where lead_id is not null;

comment on column public.sales_orders.lead_id is
  'Originating Lead for this commercial opportunity when trustworthy; never inferred from customer→leads.';

-- Tenant consistency: reject cross-company lead references.
create or replace function public.sales_orders_enforce_lead_tenant()
returns trigger
language plpgsql
as $$
begin
  if new.lead_id is null then
    return new;
  end if;
  if not exists (
    select 1
    from public.leads l
    where l.id = new.lead_id
      and l.company_id = new.company_id
      and l.deleted_at is null
  ) then
    raise exception 'SALES_ORDER_LEAD_TENANT_MISMATCH' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_sales_orders_enforce_lead_tenant on public.sales_orders;
create trigger trg_sales_orders_enforce_lead_tenant
  before insert or update of lead_id, company_id
  on public.sales_orders
  for each row
  execute function public.sales_orders_enforce_lead_tenant();

-- ---------------------------------------------------------------------------
-- 2) Replace create RPC to accept/persist lead_id (idempotent fingerprint unchanged)
-- ---------------------------------------------------------------------------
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
  v_lead_id uuid := nullif(p_order->>'lead_id', '')::uuid;
  v_zone_id uuid := nullif(p_order->>'delivery_zone_id', '')::uuid;
  v_conversation_id uuid := nullif(p_order->>'conversation_id', '')::uuid;
  v_jwt_role text := coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(auth.role(), ''),
    ''
  );
begin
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

  if v_status not in ('pending_approval', 'confirmed') then
    raise exception 'SALES_ORDER_STATUS_INVALID' using errcode = 'P0001';
  end if;

  -- pending_approval must not create a CRM customer relationship at insert time.
  if v_status = 'pending_approval' then
    v_customer_id := null;
  end if;

  if v_customer_id is not null then
    if not exists (
      select 1 from public.customers cu
      where cu.id = v_customer_id and cu.company_id = v_company_id
    ) then
      raise exception 'SALES_ORDER_CUSTOMER_TENANT_MISMATCH' using errcode = 'P0001';
    end if;
  end if;

  if v_lead_id is not null then
    if not exists (
      select 1 from public.leads l
      where l.id = v_lead_id
        and l.company_id = v_company_id
        and l.deleted_at is null
    ) then
      raise exception 'SALES_ORDER_LEAD_TENANT_MISMATCH' using errcode = 'P0001';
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
      -- Idempotent replay: never rewrite original lead/customer attribution.
      return jsonb_build_object(
        'order_id', v_existing.id,
        'order_number', v_existing.order_number,
        'status', v_existing.status,
        'customer_id', v_existing.customer_id,
        'lead_id', v_existing.lead_id,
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
      lead_id,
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
      'cash_on_delivery',
      v_customer_id,
      v_lead_id,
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
      'unpaid',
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
            'lead_id', v_existing.lead_id,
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
    'lead_id', v_order.lead_id,
    'already_existed', false
  );
end;
$$;

revoke all on function public.sales_order_create_atomic(jsonb, jsonb) from public;
revoke all on function public.sales_order_create_atomic(jsonb, jsonb) from authenticated;
grant execute on function public.sales_order_create_atomic(jsonb, jsonb)
  to service_role;

comment on function public.sales_order_create_atomic(jsonb, jsonb) is
  'Atomically create sales_orders + items + status event; persists optional lead_id; pending_approval forces customer_id null; fingerprint idempotent.';

-- ---------------------------------------------------------------------------
-- 3) Approve purchase boundary: attach customer_id, keep lead_id, confirm order
-- ---------------------------------------------------------------------------
create or replace function public.sales_order_approve_purchase_atomic(
  p_company_id uuid,
  p_order_id uuid,
  p_customer_id uuid,
  p_actor_user_id uuid,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.sales_orders%rowtype;
  v_lead public.leads%rowtype;
  v_jwt_role text := coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(auth.role(), ''),
    ''
  );
  v_note text := coalesce(nullif(btrim(coalesce(p_note, '')), ''), 'Approved by human reviewer');
begin
  -- Allow service_role and authenticated staff (login-app); block anon.
  if v_jwt_role = 'anon' then
    raise exception 'SALES_ORDER_FORBIDDEN_ROLE' using errcode = '42501';
  end if;

  if p_company_id is null or p_order_id is null or p_customer_id is null then
    raise exception 'SALES_ORDER_APPROVE_ARGS_REQUIRED' using errcode = 'P0001';
  end if;

  if not exists (
    select 1 from public.customers c
    where c.id = p_customer_id and c.company_id = p_company_id
  ) then
    raise exception 'SALES_ORDER_CUSTOMER_TENANT_MISMATCH' using errcode = 'P0001';
  end if;

  select * into v_order
  from public.sales_orders
  where id = p_order_id
    and company_id = p_company_id
  for update;

  if not found then
    raise exception 'SALES_ORDER_NOT_FOUND' using errcode = 'P0002';
  end if;

  -- Idempotent retry: already confirmed with same customer.
  if v_order.status = 'confirmed'
     and v_order.customer_id is not distinct from p_customer_id then
    return jsonb_build_object(
      'order_id', v_order.id,
      'status', v_order.status,
      'customer_id', v_order.customer_id,
      'lead_id', v_order.lead_id,
      'already_approved', true
    );
  end if;

  if v_order.status = 'confirmed'
     and v_order.customer_id is distinct from p_customer_id then
    raise exception 'SALES_ORDER_ALREADY_CONFIRMED_OTHER_CUSTOMER' using errcode = 'P0001';
  end if;

  if v_order.status is distinct from 'pending_approval' then
    raise exception 'SALES_ORDER_NOT_PENDING_APPROVAL' using errcode = 'P0001';
  end if;

  if v_order.lead_id is not null then
    select * into v_lead
    from public.leads
    where id = v_order.lead_id
      and company_id = p_company_id
      and deleted_at is null
    for update;
    if not found then
      raise exception 'SALES_ORDER_LEAD_TENANT_MISMATCH' using errcode = 'P0001';
    end if;
    if v_lead.customer_id is not null
       and v_lead.customer_id is distinct from p_customer_id then
      raise exception 'SALES_ORDER_LEAD_CUSTOMER_MISMATCH' using errcode = 'P0001';
    end if;
    -- Link exact originating Lead only (never pick another Lead for this customer).
    if v_lead.customer_id is null then
      update public.leads
      set customer_id = p_customer_id,
          is_qualified = true,
          updated_at = now(),
          updated_by = p_actor_user_id
      where id = v_lead.id
        and company_id = p_company_id
        and customer_id is null;
    end if;
  end if;

  update public.sales_orders
  set status = 'confirmed',
      customer_id = p_customer_id,
      -- Preserve original lead_id permanently (do not rewrite).
      approved_at = coalesce(approved_at, now()),
      approved_by = coalesce(approved_by, p_actor_user_id),
      updated_by = p_actor_user_id,
      updated_at = now()
  where id = v_order.id
    and company_id = p_company_id
    and status = 'pending_approval'
  returning * into v_order;

  if not found then
    raise exception 'SALES_ORDER_APPROVE_RACE' using errcode = 'P0001';
  end if;

  insert into public.sales_order_status_events (
    company_id,
    order_id,
    from_status,
    to_status,
    note,
    changed_by
  ) values (
    p_company_id,
    v_order.id,
    'pending_approval',
    'confirmed',
    v_note,
    p_actor_user_id
  );

  return jsonb_build_object(
    'order_id', v_order.id,
    'status', v_order.status,
    'customer_id', v_order.customer_id,
    'lead_id', v_order.lead_id,
    'already_approved', false
  );
end;
$$;

revoke all on function public.sales_order_approve_purchase_atomic(uuid, uuid, uuid, uuid, text) from public;
grant execute on function public.sales_order_approve_purchase_atomic(uuid, uuid, uuid, uuid, text)
  to authenticated, service_role;

comment on function public.sales_order_approve_purchase_atomic(uuid, uuid, uuid, uuid, text) is
  'Human approval purchase boundary: attach customer_id, link originating lead.customer_id when present, confirm order. Idempotent.';
