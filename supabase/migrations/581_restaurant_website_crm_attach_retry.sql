-- Migration 581 — Website restaurant CRM attach retry (Phase 4 closure).
--
-- Checkout stays independent from CRM availability. Failed website attachment
-- is recorded, retried idempotently, and left identifiable when still unlinked.
-- Guest website phone numbers are never used to match an existing customer.
--
-- Existing webhook_events, notification_queue, customer_import_jobs, and
-- restaurant delivery dispatch are unrelated queues. audit_logs records the
-- outcome, and this table is the retry ledger those mechanisms do not provide.
--
-- DO NOT apply to production without explicit approval.

create table if not exists public.restaurant_crm_attach_attempts (
  order_id uuid primary key references public.restaurant_orders(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  source_channel text not null default 'website',
  status text not null default 'pending'
    check (status in ('pending', 'linked', 'failed')),
  customer_id uuid references public.customers(id) on delete set null,
  attempt_count integer not null default 0,
  last_reason text,
  last_error text,
  next_retry_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_restaurant_crm_attach_attempts_retry
  on public.restaurant_crm_attach_attempts (status, next_retry_at, updated_at)
  where status in ('pending', 'failed');

create index if not exists idx_restaurant_crm_attach_attempts_company
  on public.restaurant_crm_attach_attempts (company_id, status, updated_at desc);

alter table public.restaurant_crm_attach_attempts enable row level security;

revoke all on table public.restaurant_crm_attach_attempts from public, anon, authenticated;
grant select, insert, update, delete on table public.restaurant_crm_attach_attempts to service_role;

create or replace function internal.restaurant_crm_record_website_attach(
  p_order_id uuid,
  p_company_id uuid,
  p_status text,
  p_customer_id uuid,
  p_reason text,
  p_error text
)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_error text := left(nullif(btrim(coalesce(p_error, '')), ''), 200);
begin
  insert into public.restaurant_crm_attach_attempts (
    order_id, company_id, source_channel, status, customer_id,
    attempt_count, last_reason, last_error, next_retry_at, updated_at
  ) values (
    p_order_id,
    p_company_id,
    'website',
    p_status,
    p_customer_id,
    1,
    v_reason,
    v_error,
    case
      when p_status = 'linked' then now()
      else now() + interval '1 minute'
    end,
    now()
  )
  on conflict (order_id) do update
    set company_id = excluded.company_id,
        status = excluded.status,
        customer_id = coalesce(excluded.customer_id, public.restaurant_crm_attach_attempts.customer_id),
        attempt_count = public.restaurant_crm_attach_attempts.attempt_count
          + case when v_reason in ('attach_started', 'attach_unavailable') then 1 else 0 end,
        last_reason = excluded.last_reason,
        last_error = excluded.last_error,
        next_retry_at = case
          when excluded.status = 'linked' then now()
          else now() + make_interval(mins => least(public.restaurant_crm_attach_attempts.attempt_count + 1, 30))
        end,
        updated_at = now();

  insert into public.audit_logs (user_id, company_id, action, entity, entity_id, metadata)
  values (
    null,
    p_company_id,
    'UPDATE',
    'restaurant_crm_attach',
    p_order_id::text,
    jsonb_build_object(
      'status', p_status,
      'reason', v_reason,
      'customerId', p_customer_id,
      'sourceChannel', 'website'
    )
  );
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
  v_attempt public.restaurant_crm_attach_attempts;
  v_customer_id uuid;
  v_owner uuid;
  v_name text;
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

  -- Typed website name and phone are unverified. They never select an existing customer.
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
    perform internal.restaurant_crm_record_website_attach(
      v_order.id, v_order.company_id, 'linked', v_order.customer_id, 'already_linked', null
    );
    return jsonb_build_object(
      'linked', true,
      'created', false,
      'customerId', v_order.customer_id,
      'orderId', v_order.id,
      'sourceChannel', 'website'
    );
  end if;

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

    perform internal.restaurant_crm_record_website_attach(
      v_order.id, v_order.company_id, 'pending', v_customer_id, 'customer_created', null
    );
  end if;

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
    return v_link || jsonb_build_object('created', v_created);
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

create or replace function public.restaurant_website_crm_attach_mark_failed(
  p_order_id uuid,
  p_reason text default 'attach_unavailable'
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'restaurant_website_forbidden';
  end if;

  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and source_channel = 'website';
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;

  if v_order.customer_id is not null then
    perform internal.restaurant_crm_record_website_attach(
      v_order.id, v_order.company_id, 'linked', v_order.customer_id, 'already_linked', null
    );
    return jsonb_build_object('recorded', true, 'status', 'linked', 'orderId', v_order.id);
  end if;

  perform internal.restaurant_crm_record_website_attach(
    v_order.id,
    v_order.company_id,
    'failed',
    null,
    coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'attach_unavailable'),
    null
  );
  return jsonb_build_object('recorded', true, 'status', 'failed', 'orderId', v_order.id);
end;
$$;

create or replace function public.restaurant_crm_attach_retry_tick(p_limit integer default 25)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 25), 100));
  v_order_id uuid;
  v_result jsonb;
  v_linked integer := 0;
  v_failed integer := 0;
  v_processed integer := 0;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'restaurant_website_forbidden';
  end if;

  for v_order_id in
    select a.order_id
    from public.restaurant_crm_attach_attempts a
    join public.restaurant_orders o on o.id = a.order_id
    where a.source_channel = 'website'
      and a.status in ('pending', 'failed')
      and a.next_retry_at <= now()
      and o.customer_id is null
    order by a.next_retry_at, a.updated_at
    limit v_limit
    for update of a skip locked
  loop
    v_processed := v_processed + 1;
    v_result := public.restaurant_website_attach_customer(v_order_id);
    if coalesce((v_result->>'linked')::boolean, false) then
      v_linked := v_linked + 1;
    else
      v_failed := v_failed + 1;
    end if;
  end loop;

  return jsonb_build_object(
    'processed', v_processed,
    'linked', v_linked,
    'failed', v_failed
  );
end;
$$;

create or replace function public.restaurant_crm_unlinked_order_list(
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
  v_total integer;
  v_rows jsonb;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.restaurant_crm_can_view_orders() then
    raise exception 'restaurant_orders_forbidden';
  end if;

  select count(*)::integer into v_total
  from public.restaurant_orders o
  where o.company_id = v_company_id
    and o.customer_id is null
    and internal.restaurant_crm_branch_visible(o.company_id, o.branch_id);

  select coalesce(jsonb_agg(row_data order by created_at desc), '[]'::jsonb)
    into v_rows
  from (
    select
      o.created_at,
      jsonb_build_object(
        'id', o.id,
        'order_number', o.order_number,
        'source_channel', o.source_channel,
        'branch_id', o.branch_id,
        'status', o.status,
        'payment_status', o.payment_status,
        'total', o.total,
        'currency', btrim(o.currency),
        'created_at', o.created_at,
        'attach_status', a.status,
        'attach_reason', a.last_reason,
        'attach_attempts', a.attempt_count
      ) as row_data
    from public.restaurant_orders o
    left join public.restaurant_crm_attach_attempts a
      on a.order_id = o.id
     and a.company_id = o.company_id
    where o.company_id = v_company_id
      and o.customer_id is null
      and internal.restaurant_crm_branch_visible(o.company_id, o.branch_id)
    order by o.created_at desc
    limit v_limit
    offset v_offset
  ) listed;

  return jsonb_build_object(
    'rows', v_rows,
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset
  );
end;
$$;

revoke all on function internal.restaurant_crm_record_website_attach(uuid, uuid, text, uuid, text, text) from public, anon, authenticated;

revoke all on function public.restaurant_website_attach_customer(uuid) from public, anon, authenticated;
grant execute on function public.restaurant_website_attach_customer(uuid) to service_role;

revoke all on function public.restaurant_website_crm_attach_mark_failed(uuid, text) from public, anon, authenticated;
grant execute on function public.restaurant_website_crm_attach_mark_failed(uuid, text) to service_role;

revoke all on function public.restaurant_crm_attach_retry_tick(integer) from public, anon, authenticated;
grant execute on function public.restaurant_crm_attach_retry_tick(integer) to service_role;

revoke all on function public.restaurant_crm_unlinked_order_list(integer, integer) from public, anon;
grant execute on function public.restaurant_crm_unlinked_order_list(integer, integer) to authenticated, service_role;
