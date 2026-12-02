-- =============================================================================
-- 492 — Sales Order purchase approval RBAC
-- Additive / idempotent. Does not rewrite 491.
--
-- 1) Introduce orders.approve (purchase confirmation boundary).
-- 2) Seed admin/manager templates; backfill DEFAULT + eligible company roles.
-- 3) Ensure those same roles also have leads.convert (+ view/edit/qualify)
--    so Lead-linked approval works without temporary user_permissions.
-- 4) Harden sales_order_approve_purchase_atomic to require orders.approve
--    for authenticated callers (service_role retained for trusted server paths).
-- =============================================================================

insert into public.permissions (code, category, module, action, description)
values
  (
    'orders.approve',
    'Orders',
    'Orders',
    'Approve',
    'Approve pending sales orders (purchase confirmation boundary)'
  )
on conflict (code) do update
set category = excluded.category,
    module = excluded.module,
    action = excluded.action,
    description = excluded.description,
    updated_at = now();

insert into public.platform_role_template_permissions (template_key, permission_code)
select v.template_key, v.permission_code
from (
  values
    ('admin', 'orders.approve'),
    ('manager', 'orders.approve')
) as v(template_key, permission_code)
on conflict do nothing;

-- Map under commercial opportunities feature when feature_definitions row exists.
insert into public.feature_definition_permissions (feature_code, permission_code, is_active)
select 'opportunities', 'orders.approve', true
where exists (
  select 1 from public.feature_definitions fd where fd.code = 'opportunities'
)
on conflict (feature_code, permission_code) do nothing;

-- ---------------------------------------------------------------------------
-- Eligible company roles for purchase approve (CTE, no temp table)
-- Eligible:
--   1) DEFAULT admin/manager templates
--   2) is_system company roles that already have orders.edit
--   3) DEMO * Admin roles (named / known seed ids) even if sparse seed lacked orders.edit
--   4) Roles with full orders CRUD (view+create+edit+delete)
-- Never PLATFORM. Never every role.
-- ---------------------------------------------------------------------------
with eligible as (
  select r.id as role_id
  from public.roles r
  where r.role_type = 'DEFAULT'
    and r.company_id is not null
    and r.template_key in ('admin', 'manager')
  union
  select distinct r.id
  from public.roles r
  join public.role_permissions rp_edit on rp_edit.role_id = r.id
  join public.permissions p_edit on p_edit.id = rp_edit.permission_id and p_edit.code = 'orders.edit'
  where r.company_id is not null
    and r.is_system is true
    and coalesce(r.role_type, 'CUSTOM') <> 'PLATFORM'
  union
  select r.id
  from public.roles r
  where r.company_id is not null
    and coalesce(r.role_type, 'CUSTOM') <> 'PLATFORM'
    and (
      r.id in (
        'd0000030-0001-4001-8001-000000000001'::uuid,
        'd0000030-0001-4001-8001-000000000002'::uuid,
        'd0000030-0001-4001-8001-000000000005'::uuid,
        'd0000030-0001-4001-8001-000000000006'::uuid,
        'd0000030-0001-4001-8001-000000000007'::uuid
      )
      or r.name ilike 'DEMO % Admin'
    )
  union
  select distinct r.id
  from public.roles r
  where r.company_id is not null
    and coalesce(r.role_type, 'CUSTOM') <> 'PLATFORM'
    and exists (
      select 1 from public.role_permissions rp
      join public.permissions p on p.id = rp.permission_id
      where rp.role_id = r.id and p.code = 'orders.view'
    )
    and exists (
      select 1 from public.role_permissions rp
      join public.permissions p on p.id = rp.permission_id
      where rp.role_id = r.id and p.code = 'orders.create'
    )
    and exists (
      select 1 from public.role_permissions rp
      join public.permissions p on p.id = rp.permission_id
      where rp.role_id = r.id and p.code = 'orders.edit'
    )
    and exists (
      select 1 from public.role_permissions rp
      join public.permissions p on p.id = rp.permission_id
      where rp.role_id = r.id and p.code = 'orders.delete'
    )
)
insert into public.role_permissions (role_id, permission_id)
select e.role_id, p.id
from eligible e
cross join public.permissions p
where p.code in (
  'orders.approve', 'orders.edit', 'orders.view', 'orders.create',
  'leads.convert', 'leads.view', 'leads.edit', 'leads.qualify'
)
  and not exists (
    select 1 from public.role_permissions rp
    where rp.role_id = e.role_id and rp.permission_id = p.id
  );

-- ---------------------------------------------------------------------------
-- Harden approve RPC (preserve 491 business rules)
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
  if v_jwt_role = 'anon' then
    raise exception 'SALES_ORDER_FORBIDDEN_ROLE' using errcode = '42501';
  end if;

  -- Authenticated callers must hold orders.approve. service_role is trusted server.
  if v_jwt_role is distinct from 'service_role'
     and not public.is_super_admin()
     and not public.has_company_permission(p_company_id, 'orders.approve') then
    raise exception 'Missing permission: orders.approve' using errcode = '42501';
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
  'Human approval purchase boundary: requires orders.approve (or service_role/super_admin); attach customer_id; link originating lead; confirm. Idempotent.';
