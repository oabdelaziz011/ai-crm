-- =============================================================================
-- 539 — Restaurant merchant payments (Phase 7)
-- =============================================================================
-- A company's own merchant account, online payment attempts, payment history,
-- and refunds for restaurant orders. This is money a restaurant collects from
-- its guests. It is not ValueOR SaaS billing: billing_*, payment_intents, and
-- billing_checkout_sessions are not read or written here, and no sales_orders
-- row is created.
--
-- Credentials are stored encrypted. authenticated has no column privilege on the
-- encrypted columns and no RPC returns a secret to it. Only service_role can
-- decrypt, to call the provider and to verify webhook signatures.
--
-- payment_status changes that claim money moved (paid, refunded, ...) are only
-- accepted while valueor.restaurant_payment_write is set by
-- internal.restaurant_payment_apply. Cash collection (cod_pending -> paid)
-- stays as in 536. A browser redirect is never treated as proof of payment.
-- =============================================================================

create table if not exists public.restaurant_merchant_payment_accounts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  provider text not null check (provider in ('paymob', 'sandbox')),
  mode text not null default 'test' check (mode in ('test', 'live')),
  connection_status text not null default 'disconnected'
    check (connection_status in ('disconnected', 'pending', 'verified', 'failed')),
  enabled_methods text[] not null default '{card}'::text[],
  public_config jsonb not null default '{}'::jsonb,
  credentials_encrypted bytea,
  webhook_secret_encrypted bytea,
  has_api_key boolean not null default false,
  has_hmac_secret boolean not null default false,
  last_verified_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint restaurant_merchant_payment_accounts_company_key unique (company_id),
  constraint restaurant_merchant_payment_accounts_methods_known
    check (
      cardinality(enabled_methods) > 0
      and enabled_methods <@ array['card', 'wallet', 'apple_pay', 'kiosk']::text[]
    ),
  constraint restaurant_merchant_payment_accounts_public_config_object
    check (jsonb_typeof(public_config) = 'object'),
  constraint restaurant_merchant_payment_accounts_sandbox_test_only
    check (provider <> 'sandbox' or mode = 'test')
);

comment on table public.restaurant_merchant_payment_accounts is
  'A restaurant company''s own payment merchant account. One per company. Written through RPCs only.';
comment on column public.restaurant_merchant_payment_accounts.public_config is
  'Non-secret provider settings such as integration_id and iframe_id. Secret-looking keys are rejected.';
comment on column public.restaurant_merchant_payment_accounts.credentials_encrypted is
  'Encrypted {api_key, hmac_secret}. Not granted to authenticated.';

create table if not exists public.restaurant_payment_attempts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  order_id uuid not null references public.restaurant_orders(id) on delete cascade,
  account_id uuid not null references public.restaurant_merchant_payment_accounts(id),
  provider text not null check (provider in ('paymob', 'sandbox')),
  status text not null default 'pending'
    check (status in (
      'pending', 'processing', 'paid', 'failed', 'expired',
      'cancelled', 'refunded', 'partially_refunded'
    )),
  amount numeric(12,2) not null check (amount > 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  checkout_url text,
  provider_order_ref text,
  provider_txn_ref text,
  idempotency_key text not null check (char_length(trim(idempotency_key)) between 1 and 200),
  expires_at timestamptz not null,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint restaurant_payment_attempts_company_idempotency_key unique (company_id, idempotency_key)
);

create index if not exists idx_restaurant_payment_attempts_order
  on public.restaurant_payment_attempts (order_id, created_at desc);
create index if not exists idx_restaurant_payment_attempts_company_status
  on public.restaurant_payment_attempts (company_id, status);
create unique index if not exists idx_restaurant_payment_attempts_order_ref
  on public.restaurant_payment_attempts (provider, company_id, provider_order_ref)
  where provider_order_ref is not null;
create unique index if not exists idx_restaurant_payment_attempts_txn_ref
  on public.restaurant_payment_attempts (provider, company_id, provider_txn_ref)
  where provider_txn_ref is not null;

create table if not exists public.restaurant_payment_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  order_id uuid references public.restaurant_orders(id) on delete cascade,
  attempt_id uuid references public.restaurant_payment_attempts(id) on delete cascade,
  provider text,
  provider_event_id text,
  event_type text not null,
  from_status text,
  to_status text,
  amount numeric(12,2),
  currency char(3),
  payload jsonb not null default '{}'::jsonb,
  actor_id uuid,
  created_at timestamptz not null default now(),
  constraint restaurant_payment_events_provider_event_key unique (provider, provider_event_id)
);

comment on table public.restaurant_payment_events is
  'Append-only payment history. (provider, provider_event_id) makes webhook delivery idempotent.';

create index if not exists idx_restaurant_payment_events_order
  on public.restaurant_payment_events (order_id, created_at);
create index if not exists idx_restaurant_payment_events_company
  on public.restaurant_payment_events (company_id, created_at desc);

create table if not exists public.restaurant_payment_refunds (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  order_id uuid not null references public.restaurant_orders(id) on delete cascade,
  attempt_id uuid references public.restaurant_payment_attempts(id) on delete cascade,
  method text not null check (method in ('online', 'cash', 'terminal')),
  status text not null default 'pending' check (status in ('pending', 'succeeded', 'failed')),
  amount numeric(12,2) not null check (amount > 0),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  reason text,
  provider_refund_ref text,
  idempotency_key text,
  error_message text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.restaurant_payment_refunds is
  'Money returned to the guest. Separate from cancelling the order. Pending online refunds reserve the amount.';

create index if not exists idx_restaurant_payment_refunds_order
  on public.restaurant_payment_refunds (order_id, created_at);
create unique index if not exists idx_restaurant_payment_refunds_idempotency
  on public.restaurant_payment_refunds (company_id, idempotency_key)
  where idempotency_key is not null;
create unique index if not exists idx_restaurant_payment_refunds_provider_ref
  on public.restaurant_payment_refunds (attempt_id, provider_refund_ref)
  where provider_refund_ref is not null;

drop trigger if exists restaurant_merchant_payment_accounts_updated_at on public.restaurant_merchant_payment_accounts;
create trigger restaurant_merchant_payment_accounts_updated_at
  before update on public.restaurant_merchant_payment_accounts
  for each row execute function public.set_updated_at();

drop trigger if exists restaurant_payment_attempts_updated_at on public.restaurant_payment_attempts;
create trigger restaurant_payment_attempts_updated_at
  before update on public.restaurant_payment_attempts
  for each row execute function public.set_updated_at();

drop trigger if exists restaurant_payment_refunds_updated_at on public.restaurant_payment_refunds;
create trigger restaurant_payment_refunds_updated_at
  before update on public.restaurant_payment_refunds
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- Order and cart evolution
-- -----------------------------------------------------------------------------

alter table public.restaurant_orders
  add column if not exists payment_method text not null default 'cash';
alter table public.restaurant_orders
  drop constraint if exists restaurant_orders_payment_method_check;
alter table public.restaurant_orders
  add constraint restaurant_orders_payment_method_check
  check (payment_method in ('cash', 'online', 'terminal'));

alter table public.restaurant_carts
  add column if not exists payment_method text;
alter table public.restaurant_carts
  drop constraint if exists restaurant_carts_payment_method_check;
alter table public.restaurant_carts
  add constraint restaurant_carts_payment_method_check
  check (payment_method is null or payment_method in ('cash', 'online', 'terminal'));

alter table public.restaurant_orders
  drop constraint if exists restaurant_orders_payment_status_check;
alter table public.restaurant_orders
  add constraint restaurant_orders_payment_status_check
  check (payment_status in (
    'unpaid', 'cod_pending', 'pending', 'processing', 'paid', 'failed',
    'expired', 'cancelled', 'refunded', 'partially_refunded'
  ));

comment on column public.restaurant_orders.payment_status is
  'paid, refunded and the other provider states are written only by trusted payment RPCs. cod_pending -> paid is cash collection.';
comment on column public.restaurant_orders.payment_method is
  'cash, online (merchant provider) or terminal (in-store card device recorded by staff, not provider verified).';

-- -----------------------------------------------------------------------------
-- Merchant verification and the online payment switch
-- -----------------------------------------------------------------------------

create or replace function internal.restaurant_merchant_verified(p_company_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.restaurant_merchant_payment_accounts a
    where a.company_id = p_company_id
      and a.connection_status = 'verified'
  );
$$;

alter table public.restaurant_branch_settings
  drop constraint if exists restaurant_branch_settings_online_payment_deferred;

comment on column public.restaurant_branch_settings.online_payment_enabled is
  'Default false. Can be true only while the company has a verified merchant payment account.';

create or replace function internal.restaurant_branch_settings_guard()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
begin
  select b.company_id into v_company_id
  from public.branches b
  where b.id = new.branch_id
    and b.deleted_at is null;

  if v_company_id is null then
    raise exception 'restaurant branch must belong to an active branch';
  end if;

  if tg_op = 'UPDATE' and new.branch_id is distinct from old.branch_id then
    raise exception 'restaurant_branch_settings.branch_id is immutable';
  end if;

  if tg_op = 'UPDATE' and new.company_id is distinct from old.company_id then
    raise exception 'restaurant_branch_settings.company_id is immutable';
  end if;

  new.company_id := v_company_id;
  -- Fail closed: without a verified merchant account the switch stays off.
  new.online_payment_enabled := coalesce(new.online_payment_enabled, false)
    and internal.restaurant_merchant_verified(v_company_id);
  return new;
end;
$$;

create or replace function internal.restaurant_merchant_account_sync()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  if tg_op = 'DELETE' or new.connection_status <> 'verified' then
    update public.restaurant_branch_settings bs
    set online_payment_enabled = false
    where bs.company_id = case when tg_op = 'DELETE' then old.company_id else new.company_id end
      and bs.online_payment_enabled
      and exists (
        select 1 from public.branches b where b.id = bs.branch_id and b.deleted_at is null
      );
  end if;
  return null;
end;
$$;

drop trigger if exists restaurant_merchant_account_sync on public.restaurant_merchant_payment_accounts;
create trigger restaurant_merchant_account_sync
  after insert or update or delete on public.restaurant_merchant_payment_accounts
  for each row execute function internal.restaurant_merchant_account_sync();

-- 533 created a six-argument save. The seventh argument has a default, so the
-- old signature is dropped to keep six-argument callers unambiguous.
drop function if exists public.restaurant_branch_settings_save(uuid, boolean, jsonb, boolean, boolean, boolean);

create or replace function public.restaurant_branch_settings_save(
  p_branch_id uuid,
  p_accepting_orders boolean,
  p_hours jsonb,
  p_delivery_enabled boolean,
  p_pickup_enabled boolean,
  p_cod_enabled boolean,
  p_online_payment_enabled boolean default null
)
returns public.restaurant_branch_settings
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_branch_company uuid;
  v_row public.restaurant_branch_settings;
  v_hours jsonb := coalesce(p_hours, '{}'::jsonb);
begin
  if v_company_id is null or p_branch_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.settings.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_settings_forbidden';
  end if;

  select b.company_id into v_branch_company
  from public.branches b
  where b.id = p_branch_id
    and b.deleted_at is null;

  if v_branch_company is null or v_branch_company <> v_company_id then
    raise exception 'branch_forbidden';
  end if;
  if not internal.restaurant_can_access_branch(p_branch_id) then
    raise exception 'branch_forbidden';
  end if;
  if not internal.restaurant_hours_are_valid(v_hours) then
    raise exception 'invalid_hours';
  end if;
  if coalesce(p_online_payment_enabled, false)
     and not internal.restaurant_merchant_verified(v_company_id) then
    raise exception 'merchant_account_not_verified';
  end if;

  insert into public.restaurant_branch_settings (
    branch_id, company_id, accepting_orders, hours, delivery_enabled, pickup_enabled,
    cod_enabled, online_payment_enabled, assignment_strategy
  ) values (
    p_branch_id,
    v_company_id,
    coalesce(p_accepting_orders, false),
    v_hours,
    coalesce(p_delivery_enabled, false),
    coalesce(p_pickup_enabled, false),
    coalesce(p_cod_enabled, false),
    coalesce(p_online_payment_enabled, false),
    'manual'
  )
  on conflict (branch_id) do update
  set accepting_orders = excluded.accepting_orders,
      hours = excluded.hours,
      delivery_enabled = excluded.delivery_enabled,
      pickup_enabled = excluded.pickup_enabled,
      cod_enabled = excluded.cod_enabled,
      online_payment_enabled = coalesce(
        p_online_payment_enabled,
        public.restaurant_branch_settings.online_payment_enabled
      ),
      updated_at = now()
  returning * into v_row;

  return v_row;
end;
$$;

-- -----------------------------------------------------------------------------
-- Permissions
-- -----------------------------------------------------------------------------

insert into public.permissions (code, category, module, action, description)
values
  ('restaurant.payments.view', 'Restaurants', 'Restaurants', 'View', 'View the restaurant merchant account, payment attempts and refunds'),
  ('restaurant.payments.manage', 'Restaurants', 'Restaurants', 'Manage', 'Configure the restaurant merchant account, record terminal payments and refund')
on conflict (code) do update
set category = excluded.category,
    module = excluded.module,
    action = excluded.action,
    description = excluded.description,
    updated_at = now();

insert into public.feature_definition_permissions (feature_code, permission_code)
values
  ('restaurants', 'restaurant.payments.view'),
  ('restaurants', 'restaurant.payments.manage')
on conflict (feature_code, permission_code) do nothing;

insert into public.platform_role_template_permissions (template_key, permission_code)
select v.template_key, v.permission_code
from (
  values
    ('admin', 'restaurant.payments.view'),
    ('admin', 'restaurant.payments.manage'),
    ('manager', 'restaurant.payments.view'),
    ('manager', 'restaurant.payments.manage')
) as v(template_key, permission_code)
where exists (select 1 from public.permissions p where p.code = v.permission_code)
on conflict (template_key, permission_code) do nothing;

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
cross join public.permissions p
where r.company_id is not null
  and r.role_type = 'DEFAULT'
  and r.template_key in ('admin', 'manager')
  and p.code in ('restaurant.payments.view', 'restaurant.payments.manage')
on conflict do nothing;

-- -----------------------------------------------------------------------------
-- Shared access helpers
-- -----------------------------------------------------------------------------

-- Branches a staff member may operate: everything restaurant_can_access_branch
-- allows, every branch for orders.manage, and otherwise assigned or managed ones.
create or replace function internal.restaurant_branch_in_scope(p_branch_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, internal
as $$
  select internal.restaurant_can_access_branch(p_branch_id)
    or exists (
      select 1
      from public.branches b
      where b.id = p_branch_id
        and b.deleted_at is null
        and b.company_id = internal.current_company_id()
        and (
          internal.company_has_permission(b.company_id, 'restaurant.orders.manage')
          or b.manager_user_id = auth.uid()
          or exists (
            select 1
            from public.user_branch_assignments a
            where a.branch_id = b.id
              and a.user_id = auth.uid()
              and a.company_id = b.company_id
          )
        )
    );
$$;

create or replace function internal.restaurant_assert_branch_permission(
  p_branch_id uuid,
  p_permissions text[],
  p_error text default 'restaurant_forbidden'
)
returns uuid
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
begin
  select b.company_id into v_company_id
  from public.branches b
  where b.id = p_branch_id
    and b.deleted_at is null;
  if v_company_id is null then
    raise exception 'branch_not_found';
  end if;

  if auth.role() = 'service_role' or internal.super_admin_cross_company() then
    return v_company_id;
  end if;

  if internal.current_company_id() is null or internal.current_company_id() <> v_company_id then
    raise exception 'branch_forbidden';
  end if;
  if not exists (
    select 1 from unnest(p_permissions) as needed(code)
    where internal.company_has_permission(v_company_id, needed.code)
  ) then
    raise exception '%', p_error;
  end if;
  if not internal.restaurant_branch_in_scope(p_branch_id) then
    raise exception 'branch_forbidden';
  end if;
  return v_company_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- Payment state helpers
-- -----------------------------------------------------------------------------

-- The only path that may write provider payment states.
create or replace function internal.restaurant_payment_apply(
  p_order_id uuid,
  p_status text,
  p_method text default null
)
returns public.restaurant_orders
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
begin
  perform set_config('valueor.restaurant_payment_write', '1', true);
  update public.restaurant_orders
  set payment_status = p_status,
      payment_method = coalesce(p_method, payment_method)
  where id = p_order_id
  returning * into v_order;
  perform set_config('valueor.restaurant_payment_write', '', true);
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;
  return v_order;
end;
$$;

-- Money actually taken for an order: captured provider attempts plus a cash or
-- terminal collection. Duplicate captures are included so they can be refunded.
create or replace function internal.restaurant_payment_captured(p_order public.restaurant_orders)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
      select sum(a.amount)
      from public.restaurant_payment_attempts a
      where a.order_id = p_order.id
        and a.status in ('paid', 'partially_refunded', 'refunded')
    ), 0)
    + case
        when p_order.payment_method in ('cash', 'terminal')
             and p_order.payment_status in ('paid', 'partially_refunded', 'refunded')
        then p_order.total
        else 0
      end;
$$;

create or replace function internal.restaurant_payment_recompute(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_captured numeric;
  v_refunded numeric;
  v_next text;
begin
  select * into v_order from public.restaurant_orders where id = p_order_id for update;
  v_captured := internal.restaurant_payment_captured(v_order);

  update public.restaurant_payment_attempts a
  set status = case when r.refunded >= a.amount then 'refunded' else 'partially_refunded' end
  from (
    select f.attempt_id, sum(f.amount) as refunded
    from public.restaurant_payment_refunds f
    where f.order_id = p_order_id
      and f.status = 'succeeded'
      and f.attempt_id is not null
    group by f.attempt_id
  ) r
  where a.id = r.attempt_id
    and a.status in ('paid', 'partially_refunded', 'refunded');

  select coalesce(sum(amount), 0) into v_refunded
  from public.restaurant_payment_refunds
  where order_id = p_order_id
    and status = 'succeeded';
  if v_refunded <= 0 then
    return;
  end if;

  v_next := case
    when v_captured - v_refunded <= 0 then 'refunded'
    when v_captured - v_refunded < v_order.total then 'partially_refunded'
    else 'paid'
  end;
  if v_next is distinct from v_order.payment_status then
    perform internal.restaurant_payment_apply(p_order_id, v_next);
  end if;
end;
$$;

-- Hooks replaced by 540 (kitchen submission). Created only when absent so a
-- re-run of this file does not undo the later definition.
do $$
begin
  if to_regprocedure('internal.restaurant_order_after_confirm(uuid)') is null then
    execute $f$
      create function internal.restaurant_order_after_confirm(p_order_id uuid)
      returns void language plpgsql security definer set search_path = public, internal
      as $b$ begin return; end; $b$
    $f$;
  end if;
  if to_regprocedure('internal.restaurant_order_after_paid(uuid)') is null then
    execute $f$
      create function internal.restaurant_order_after_paid(p_order_id uuid)
      returns void language plpgsql security definer set search_path = public, internal
      as $b$ begin return; end; $b$
    $f$;
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- Order guard
-- -----------------------------------------------------------------------------

create or replace function internal.restaurant_order_guard()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_trusted boolean := coalesce(current_setting('valueor.restaurant_payment_write', true), '') = '1';
  v_append boolean := coalesce(current_setting('valueor.restaurant_order_append', true), '') = '1';
begin
  if tg_op = 'INSERT' then
    select b.company_id into v_company_id
    from public.branches b
    where b.id = new.branch_id
      and b.deleted_at is null;
    if v_company_id is null then
      raise exception 'branch_not_found';
    end if;
    new.company_id := v_company_id;
    if new.status is distinct from 'pending' then
      raise exception 'invalid_status_transition';
    end if;
    if new.fulfillment_status is distinct from 'pending' then
      raise exception 'invalid_fulfillment_transition';
    end if;
    if new.payment_status not in ('unpaid', 'cod_pending', 'pending') then
      raise exception 'invalid_payment_transition';
    end if;
  else
    if new.company_id is distinct from old.company_id
       or new.branch_id is distinct from old.branch_id
       or new.order_number is distinct from old.order_number
       or new.idempotency_key is distinct from old.idempotency_key
       or new.cart_id is distinct from old.cart_id
       or new.delivery_fee is distinct from old.delivery_fee
       or new.currency is distinct from old.currency then
      raise exception 'order_snapshot_immutable';
    end if;
    -- Totals move only when staff append items to an order with no money taken.
    if (
      new.subtotal is distinct from old.subtotal
      or new.tax_amount is distinct from old.tax_amount
      or new.total is distinct from old.total
      or new.pricing_breakdown is distinct from old.pricing_breakdown
    ) and not (v_append and old.payment_status in ('unpaid', 'cod_pending')) then
      raise exception 'order_snapshot_immutable';
    end if;
    if new.status is distinct from old.status then
      perform internal.restaurant_order_assert_status_transition(old.status, new.status);
    end if;
    if new.fulfillment_status is distinct from old.fulfillment_status then
      perform internal.restaurant_order_assert_fulfillment_transition(old.fulfillment_status, new.fulfillment_status);
    end if;
    if new.payment_method is distinct from old.payment_method and not v_trusted then
      raise exception 'invalid_payment_transition';
    end if;
    if new.payment_status is distinct from old.payment_status and not v_trusted then
      -- unpaid <-> cod_pending is bookkeeping. cod_pending -> paid is cash
      -- collection. Every other change needs a trusted payment RPC.
      if not (
        (old.payment_status = 'unpaid' and new.payment_status = 'cod_pending')
        or (old.payment_status = 'cod_pending' and new.payment_status = 'unpaid')
        or (old.payment_status = 'cod_pending' and new.payment_status = 'paid'
            and old.payment_method = 'cash')
      ) then
        raise exception 'invalid_payment_transition';
      end if;
    end if;
  end if;

  if new.customer_id is not null then
    if not exists (
      select 1
      from public.customers c
      where c.id = new.customer_id
        and c.company_id = new.company_id
    ) then
      raise exception 'customer_forbidden';
    end if;
  end if;

  return new;
end;
$$;

-- Cancelling an order closes its open checkouts. A refund is a separate action.
create or replace function internal.restaurant_order_payment_on_cancel()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  if new.status = 'cancelled' and old.status is distinct from 'cancelled' then
    update public.restaurant_payment_attempts
    set status = 'cancelled'
    where order_id = new.id
      and status in ('pending', 'processing');
    if new.payment_status in ('pending', 'processing') then
      new.payment_status := 'cancelled';
    end if;
  end if;
  return new;
end;
$$;

-- Trigger names order this after restaurant_order_guard.
drop trigger if exists restaurant_order_payment_on_cancel on public.restaurant_orders;
create trigger restaurant_order_payment_on_cancel
  before update on public.restaurant_orders
  for each row execute function internal.restaurant_order_payment_on_cancel();

-- -----------------------------------------------------------------------------
-- Order confirmation
-- -----------------------------------------------------------------------------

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
    if v_existing.cart_id = v_cart.id
       or auth.role() = 'service_role'
       or internal.super_admin_cross_company()
       or internal.company_has_permission(v_cart.company_id, 'restaurant.orders.view')
       or internal.company_has_permission(v_cart.company_id, 'restaurant.orders.manage') then
      return v_existing;
    end if;
    raise exception 'idempotency_key_reused';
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

  -- Fresh server price. Does not read last_pricing_breakdown or any client total.
  v_breakdown := internal.restaurant_cart_price_breakdown(v_cart);
  if jsonb_array_length(coalesce(v_breakdown->'items', '[]'::jsonb)) = 0 then
    raise exception 'cart_empty';
  end if;

  v_subtotal := round((v_breakdown->>'subtotal')::numeric, 2);
  v_delivery_fee := round((v_breakdown->>'delivery_fee')::numeric, 2);
  v_tax := round((v_breakdown->>'tax_amount')::numeric, 2);
  v_total := round((v_breakdown->>'total')::numeric, 2);
  v_tax_mode := nullif(v_breakdown->>'tax_mode', '');
  v_tax_percent := coalesce((v_breakdown->>'tax_percent')::numeric, 0);

  if v_tax_mode = 'exclusive' then
    if v_total <> round(v_subtotal + v_delivery_fee + v_tax, 2) then
      raise exception 'invalid_price';
    end if;
  elsif v_total <> round(v_subtotal + v_delivery_fee, 2) then
    raise exception 'invalid_price';
  end if;

  if v_total <= 0 then
    v_payment_status := 'unpaid';
  elsif v_method = 'cash' then
    -- In-store cash at the POS is not cash on delivery.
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
    -- Terminal payments are taken in person and recorded afterwards.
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
      return v_existing;
    end if;
    raise;
end;
$$;

-- Cash on delivery. Website and social adapters keep calling this signature.
create or replace function public.restaurant_order_confirm(
  p_cart_id uuid,
  p_idempotency_key text,
  p_session_key text
)
returns public.restaurant_orders
language sql
security definer
set search_path = public, internal
as $$
  select * from internal.restaurant_order_confirm_core(p_cart_id, p_idempotency_key, p_session_key, 'cash');
$$;

-- Online payment. Fails with payment_unavailable unless the branch enabled it
-- and the merchant account is verified. The order starts as pending, not paid.
create or replace function public.restaurant_order_confirm_online(
  p_cart_id uuid,
  p_idempotency_key text,
  p_session_key text
)
returns public.restaurant_orders
language sql
security definer
set search_path = public, internal
as $$
  select * from internal.restaurant_order_confirm_core(p_cart_id, p_idempotency_key, p_session_key, 'online');
$$;

-- -----------------------------------------------------------------------------
-- Merchant account RPCs
-- -----------------------------------------------------------------------------

create or replace function internal.restaurant_payment_account_view(p_company_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select jsonb_build_object(
        'configured', true,
        'id', a.id,
        'provider', a.provider,
        'mode', a.mode,
        'connection_status', a.connection_status,
        'enabled_methods', to_jsonb(a.enabled_methods),
        'public_config', a.public_config,
        'has_api_key', a.has_api_key,
        'has_hmac_secret', a.has_hmac_secret,
        'has_webhook_secret', a.webhook_secret_encrypted is not null,
        'last_verified_at', a.last_verified_at,
        'last_error', a.last_error,
        'updated_at', a.updated_at
      )
      from public.restaurant_merchant_payment_accounts a
      where a.company_id = p_company_id
    ),
    jsonb_build_object(
      'configured', false,
      'connection_status', 'disconnected',
      'enabled_methods', '[]'::jsonb,
      'public_config', '{}'::jsonb,
      'has_api_key', false,
      'has_hmac_secret', false,
      'has_webhook_secret', false
    )
  );
$$;

create or replace function public.restaurant_payment_account_get()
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
  if not internal.company_has_permission(v_company_id, 'restaurant.payments.view')
     and not internal.company_has_permission(v_company_id, 'restaurant.payments.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_payments_forbidden';
  end if;
  return internal.restaurant_payment_account_view(v_company_id);
end;
$$;

-- A null or blank secret keeps the stored one. Changing provider or mode drops
-- stored secrets. Any material change returns the account to pending.
create or replace function public.restaurant_payment_account_save(
  p_provider text,
  p_mode text,
  p_enabled_methods text[] default null,
  p_public_config jsonb default null,
  p_api_key text default null,
  p_hmac_secret text default null,
  p_webhook_secret text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal, extensions
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.restaurant_merchant_payment_accounts;
  v_provider text := lower(btrim(coalesce(p_provider, '')));
  v_mode text := lower(btrim(coalesce(p_mode, '')));
  v_methods text[];
  v_config jsonb;
  v_api_key text := nullif(btrim(coalesce(p_api_key, '')), '');
  v_hmac text := nullif(btrim(coalesce(p_hmac_secret, '')), '');
  v_webhook text := nullif(btrim(coalesce(p_webhook_secret, '')), '');
  v_bundle jsonb := '{}'::jsonb;
  v_same_target boolean := false;
  v_changed boolean;
  v_complete boolean;
  v_status text;
  v_cipher bytea;
  v_webhook_cipher bytea;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.payments.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_payments_forbidden';
  end if;
  if not internal.restaurant_module_enabled(v_company_id)
     and not internal.super_admin_cross_company() then
    raise exception 'module_disabled';
  end if;
  if v_provider not in ('paymob', 'sandbox') then
    raise exception 'invalid_provider';
  end if;
  if v_mode not in ('test', 'live') then
    raise exception 'invalid_mode';
  end if;
  if v_provider = 'sandbox' and v_mode <> 'test' then
    raise exception 'sandbox_live_not_allowed';
  end if;

  select * into v_row
  from public.restaurant_merchant_payment_accounts
  where company_id = v_company_id
  for update;

  v_same_target := v_row.id is not null and v_row.provider = v_provider and v_row.mode = v_mode;
  v_methods := coalesce(p_enabled_methods, v_row.enabled_methods, '{card}'::text[]);
  if cardinality(v_methods) = 0
     or not (v_methods <@ array['card', 'wallet', 'apple_pay', 'kiosk']::text[]) then
    raise exception 'invalid_payment_methods';
  end if;
  v_config := coalesce(p_public_config, case when v_same_target then v_row.public_config end, '{}'::jsonb);
  if jsonb_typeof(v_config) <> 'object' then
    raise exception 'invalid_public_config';
  end if;
  if v_config::text ~* '"[^"]*(secret|api_?key|hmac|password|token|private)[^"]*"\s*:' then
    raise exception 'public_config_contains_secret';
  end if;

  if v_same_target and v_row.credentials_encrypted is not null then
    v_bundle := pgp_sym_decrypt(v_row.credentials_encrypted, public.whatsapp_crypto_secret())::jsonb;
  end if;
  if v_api_key is not null then
    v_bundle := v_bundle || jsonb_build_object('api_key', v_api_key);
  end if;
  if v_hmac is not null then
    v_bundle := v_bundle || jsonb_build_object('hmac_secret', v_hmac);
  end if;

  if v_bundle = '{}'::jsonb then
    v_cipher := null;
  elsif v_api_key is null and v_hmac is null then
    v_cipher := v_row.credentials_encrypted;
  else
    v_cipher := public.whatsapp_encrypt_secret(v_bundle::text);
  end if;
  v_webhook_cipher := case
    when v_webhook is not null then public.whatsapp_encrypt_secret(v_webhook)
    when v_same_target then v_row.webhook_secret_encrypted
    else null
  end;

  v_complete := (v_bundle ? 'api_key') and (v_bundle ? 'hmac_secret')
    and (
      v_provider = 'sandbox'
      or (
        nullif(btrim(coalesce(v_config->>'integration_id', v_config->>'integration_ids', '')), '') is not null
        and nullif(btrim(coalesce(v_config->>'iframe_id', '')), '') is not null
      )
    );
  v_changed := not v_same_target
    or v_api_key is not null
    or v_hmac is not null
    or v_webhook is not null
    or v_config is distinct from v_row.public_config
    or v_methods is distinct from v_row.enabled_methods;
  v_status := case
    when not v_complete then 'disconnected'
    when v_changed then 'pending'
    else v_row.connection_status
  end;

  insert into public.restaurant_merchant_payment_accounts (
    company_id, provider, mode, connection_status, enabled_methods, public_config,
    credentials_encrypted, webhook_secret_encrypted, has_api_key, has_hmac_secret
  ) values (
    v_company_id, v_provider, v_mode, v_status, v_methods, v_config,
    v_cipher, v_webhook_cipher, v_bundle ? 'api_key', v_bundle ? 'hmac_secret'
  )
  on conflict (company_id) do update
  set provider = excluded.provider,
      mode = excluded.mode,
      connection_status = excluded.connection_status,
      enabled_methods = excluded.enabled_methods,
      public_config = excluded.public_config,
      credentials_encrypted = excluded.credentials_encrypted,
      webhook_secret_encrypted = excluded.webhook_secret_encrypted,
      has_api_key = excluded.has_api_key,
      has_hmac_secret = excluded.has_hmac_secret,
      last_verified_at = case
        when excluded.connection_status = 'verified'
        then public.restaurant_merchant_payment_accounts.last_verified_at
      end,
      last_error = case
        when excluded.connection_status = 'failed'
        then public.restaurant_merchant_payment_accounts.last_error
      end,
      updated_at = now()
  returning * into v_row;

  perform internal.restaurant_audit(
    v_company_id, 'UPDATE', 'restaurant_merchant_payment_accounts', v_row.id::text,
    jsonb_build_object('provider', v_provider, 'mode', v_mode, 'connection_status', v_status)
  );
  return internal.restaurant_payment_account_view(v_company_id);
end;
$$;

-- p_expected_updated_at, when given, stops a slow verification from approving
-- credentials that were replaced while it ran.
create or replace function public.restaurant_payment_account_mark_verified(
  p_company_id uuid,
  p_ok boolean,
  p_error text default null,
  p_expected_updated_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_row public.restaurant_merchant_payment_accounts;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'restaurant_payments_forbidden';
  end if;
  select * into v_row
  from public.restaurant_merchant_payment_accounts
  where company_id = p_company_id
  for update;
  if v_row.id is null then
    raise exception 'merchant_account_not_found';
  end if;
  if p_expected_updated_at is not null and v_row.updated_at <> p_expected_updated_at then
    raise exception 'merchant_account_changed';
  end if;
  if v_row.connection_status = 'disconnected' then
    raise exception 'merchant_account_incomplete';
  end if;

  update public.restaurant_merchant_payment_accounts
  set connection_status = case when coalesce(p_ok, false) then 'verified' else 'failed' end,
      last_verified_at = case when coalesce(p_ok, false) then now() else null end,
      last_error = case when coalesce(p_ok, false) then null else left(coalesce(p_error, 'verification_failed'), 500) end
  where id = v_row.id;

  perform internal.restaurant_audit(
    p_company_id, 'UPDATE', 'restaurant_merchant_payment_accounts', v_row.id::text,
    jsonb_build_object('verified', coalesce(p_ok, false))
  );
  return internal.restaurant_payment_account_view(p_company_id);
end;
$$;

create or replace function public.restaurant_payment_credentials_for_provider(p_company_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_row public.restaurant_merchant_payment_accounts;
  v_bundle jsonb := '{}'::jsonb;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'restaurant_payments_forbidden';
  end if;
  select * into v_row
  from public.restaurant_merchant_payment_accounts
  where company_id = p_company_id;
  if v_row.id is null then
    return null;
  end if;
  if v_row.credentials_encrypted is not null then
    v_bundle := public.whatsapp_decrypt_secret(v_row.credentials_encrypted)::jsonb;
  end if;
  return jsonb_build_object(
    'account_id', v_row.id,
    'company_id', v_row.company_id,
    'provider', v_row.provider,
    'mode', v_row.mode,
    'connection_status', v_row.connection_status,
    'enabled_methods', to_jsonb(v_row.enabled_methods),
    'public_config', v_row.public_config,
    'api_key', v_bundle->>'api_key',
    'hmac_secret', v_bundle->>'hmac_secret',
    'webhook_secret', nullif(public.whatsapp_decrypt_secret(v_row.webhook_secret_encrypted), ''),
    'updated_at', v_row.updated_at
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- Attempts and webhooks (service_role)
-- -----------------------------------------------------------------------------

create or replace function public.restaurant_payment_attempt_create(
  p_company_id uuid,
  p_order_id uuid,
  p_idempotency_key text,
  p_currency text default null,
  p_expires_minutes integer default 30
)
returns public.restaurant_payment_attempts
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_account public.restaurant_merchant_payment_accounts;
  v_row public.restaurant_payment_attempts;
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'restaurant_payments_forbidden';
  end if;
  if v_key is null or char_length(v_key) > 200 then
    raise exception 'invalid_idempotency_key';
  end if;

  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and company_id = p_company_id
  for update;
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;

  select * into v_row
  from public.restaurant_payment_attempts
  where company_id = p_company_id
    and idempotency_key = v_key;
  if v_row.id is not null then
    if v_row.order_id <> v_order.id then
      raise exception 'idempotency_key_reused';
    end if;
    return v_row;
  end if;

  if v_order.status = 'cancelled' then
    raise exception 'order_cancelled';
  end if;
  if v_order.payment_method <> 'online' then
    raise exception 'order_not_online_payment';
  end if;
  if v_order.payment_status in ('paid', 'refunded', 'partially_refunded') then
    raise exception 'order_already_paid';
  end if;
  if v_order.total <= 0 then
    raise exception 'nothing_to_pay';
  end if;
  if p_currency is not null and upper(btrim(p_currency)) <> btrim(v_order.currency) then
    raise exception 'currency_mismatch';
  end if;

  select * into v_account
  from public.restaurant_merchant_payment_accounts
  where company_id = p_company_id;
  if v_account.id is null or v_account.connection_status <> 'verified' then
    raise exception 'payment_unavailable';
  end if;

  update public.restaurant_payment_attempts
  set status = case when expires_at <= now() then 'expired' else 'cancelled' end
  where order_id = v_order.id
    and status in ('pending', 'processing');

  insert into public.restaurant_payment_attempts (
    company_id, branch_id, order_id, account_id, provider, status,
    amount, currency, idempotency_key, expires_at
  ) values (
    p_company_id, v_order.branch_id, v_order.id, v_account.id, v_account.provider, 'pending',
    v_order.total, v_order.currency, v_key,
    now() + make_interval(mins => least(greatest(coalesce(p_expires_minutes, 30), 5), 1440))
  )
  returning * into v_row;

  if v_order.payment_status <> 'pending' then
    perform internal.restaurant_payment_apply(v_order.id, 'pending');
  end if;

  insert into public.restaurant_payment_events (
    company_id, order_id, attempt_id, provider, event_type, from_status, to_status, amount, currency
  ) values (
    p_company_id, v_order.id, v_row.id, v_row.provider, 'attempt_created',
    v_order.payment_status, 'pending', v_row.amount, v_row.currency
  );
  return v_row;
end;
$$;

-- Stores what the provider returned when the checkout was opened.
create or replace function public.restaurant_payment_attempt_set_checkout(
  p_attempt_id uuid,
  p_provider_order_ref text,
  p_checkout_url text
)
returns public.restaurant_payment_attempts
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_row public.restaurant_payment_attempts;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'restaurant_payments_forbidden';
  end if;
  update public.restaurant_payment_attempts
  set provider_order_ref = coalesce(nullif(btrim(coalesce(p_provider_order_ref, '')), ''), provider_order_ref),
      checkout_url = coalesce(nullif(btrim(coalesce(p_checkout_url, '')), ''), checkout_url)
  where id = p_attempt_id
    and status in ('pending', 'processing')
  returning * into v_row;
  if v_row.id is null then
    raise exception 'attempt_not_open';
  end if;
  return v_row;
end;
$$;

-- The API verifies the provider signature with the merchant's secret before
-- calling this. p_company_id is the merchant whose secret verified it.
create or replace function public.restaurant_payment_apply_webhook(
  p_company_id uuid,
  p_provider text,
  p_provider_event_id text,
  p_status text,
  p_amount numeric default null,
  p_currency text default null,
  p_attempt_id uuid default null,
  p_order_id uuid default null,
  p_provider_order_ref text default null,
  p_provider_txn_ref text default null,
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_provider text := lower(btrim(coalesce(p_provider, '')));
  v_event text := nullif(btrim(coalesce(p_provider_event_id, '')), '');
  v_status text := lower(btrim(coalesce(p_status, '')));
  v_txn text := nullif(btrim(coalesce(p_provider_txn_ref, '')), '');
  v_order_ref text := nullif(btrim(coalesce(p_provider_order_ref, '')), '');
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_attempt public.restaurant_payment_attempts;
  v_order public.restaurant_orders;
  v_refund public.restaurant_payment_refunds;
  v_reject text;
  v_reason text := 'applied';
  v_applied boolean := true;
  v_attempt_to text;
  v_refunded numeric;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'restaurant_payments_forbidden';
  end if;
  if v_provider not in ('paymob', 'sandbox') then
    raise exception 'invalid_provider';
  end if;
  if v_event is null then
    raise exception 'provider_event_id_required';
  end if;
  if v_status not in ('processing', 'paid', 'failed', 'expired', 'cancelled', 'refunded', 'partially_refunded') then
    raise exception 'invalid_payment_status';
  end if;
  if p_attempt_id is null and v_order_ref is null then
    raise exception 'attempt_reference_required';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('restaurant_payment_event:' || v_provider || ':' || v_event, 0));
  if exists (
    select 1 from public.restaurant_payment_events e
    where e.provider = v_provider and e.provider_event_id = v_event
  ) then
    return jsonb_build_object('applied', false, 'reason', 'duplicate_event');
  end if;

  select * into v_attempt
  from public.restaurant_payment_attempts a
  where a.provider = v_provider
    and a.company_id = p_company_id
    and (
      (p_attempt_id is not null and a.id = p_attempt_id)
      or (p_attempt_id is null and a.provider_order_ref = v_order_ref)
    );

  if v_attempt.id is null then
    v_reject := 'attempt_not_found';
  else
    select * into v_order from public.restaurant_orders where id = v_attempt.order_id for update;
    select * into v_attempt from public.restaurant_payment_attempts where id = v_attempt.id for update;

    if p_order_id is not null and p_order_id <> v_attempt.order_id then
      v_reject := 'order_mismatch';
    elsif v_order_ref is not null and v_attempt.provider_order_ref is not null
          and v_order_ref <> v_attempt.provider_order_ref then
      v_reject := 'provider_order_mismatch';
    elsif p_currency is not null and upper(btrim(p_currency)) <> btrim(v_attempt.currency) then
      v_reject := 'currency_mismatch';
    elsif v_status in ('paid', 'refunded', 'partially_refunded')
          and (p_amount is null or p_currency is null or v_txn is null) then
      v_reject := 'missing_amount_currency_or_txn';
    elsif v_status = 'paid' and round(p_amount, 2) <> v_attempt.amount then
      v_reject := 'amount_mismatch';
    elsif v_status = 'paid' and exists (
      select 1 from public.restaurant_payment_attempts o
      where o.provider = v_provider and o.company_id = p_company_id
        and o.provider_txn_ref = v_txn and o.id <> v_attempt.id
    ) then
      v_reject := 'txn_reused';
    elsif v_status = 'paid' and v_attempt.provider_txn_ref is not null
          and v_attempt.status in ('paid', 'partially_refunded', 'refunded')
          and v_attempt.provider_txn_ref <> v_txn then
      v_reject := 'txn_mismatch';
    end if;
  end if;

  if v_reject is not null then
    -- Recorded without the provider event id so a corrected delivery can apply.
    insert into public.restaurant_payment_events (
      company_id, order_id, attempt_id, provider, event_type, to_status, amount, payload
    )
    select p_company_id, v_order.id, v_attempt.id, v_provider, 'webhook_rejected', v_status, round(p_amount, 2),
           v_payload || jsonb_build_object('reason', v_reject, 'provider_event_id', v_event)
    where exists (select 1 from public.companies c where c.id = p_company_id);
    return jsonb_build_object('applied', false, 'reason', v_reject);
  end if;

  v_attempt_to := v_attempt.status;

  if v_status = 'paid' then
    if v_attempt.status in ('paid', 'partially_refunded', 'refunded') then
      v_applied := false;
      v_reason := 'already_paid';
    else
      -- A late success on a superseded or expired checkout is still real money.
      update public.restaurant_payment_attempts
      set status = 'paid', paid_at = now(), provider_txn_ref = v_txn,
          provider_order_ref = coalesce(provider_order_ref, v_order_ref)
      where id = v_attempt.id;
      v_attempt_to := 'paid';
      if v_order.payment_status in ('unpaid', 'cod_pending', 'pending', 'processing', 'failed', 'expired', 'cancelled') then
        v_order := internal.restaurant_payment_apply(v_order.id, 'paid', 'online');
        if v_order.status = 'cancelled' then
          v_reason := 'paid_on_cancelled_order';
        else
          perform internal.restaurant_order_after_paid(v_order.id);
        end if;
      else
        v_reason := 'duplicate_capture';
      end if;
    end if;

  elsif v_status in ('processing', 'failed', 'expired', 'cancelled') then
    if v_attempt.status not in ('pending', 'processing') or v_status = v_attempt.status then
      v_applied := false;
      v_reason := 'stale_event';
    else
      update public.restaurant_payment_attempts
      set status = v_status,
          provider_txn_ref = coalesce(provider_txn_ref, case when v_status = 'processing' then v_txn end)
      where id = v_attempt.id;
      v_attempt_to := v_status;
      -- An older checkout never overrides a newer open one or a settled order.
      if v_order.status <> 'cancelled'
         and v_order.payment_status in ('unpaid', 'pending', 'processing', 'failed', 'expired', 'cancelled')
         and v_order.payment_status <> v_status
         and not exists (
           select 1 from public.restaurant_payment_attempts o
           where o.order_id = v_order.id and o.id <> v_attempt.id
             and o.status in ('pending', 'processing')
         ) then
        v_order := internal.restaurant_payment_apply(v_order.id, v_status);
      end if;
    end if;

  else
    if v_attempt.status not in ('paid', 'partially_refunded') then
      v_applied := false;
      v_reason := 'attempt_not_captured';
    elsif exists (
      select 1 from public.restaurant_payment_refunds f
      where f.attempt_id = v_attempt.id and f.provider_refund_ref = v_txn and f.status = 'succeeded'
    ) then
      v_applied := false;
      v_reason := 'refund_already_recorded';
    else
      select * into v_refund
      from public.restaurant_payment_refunds f
      where f.attempt_id = v_attempt.id
        and f.status = 'pending'
        and f.amount = round(p_amount, 2)
      order by f.created_at
      limit 1
      for update;
      if v_refund.id is not null then
        update public.restaurant_payment_refunds
        set status = 'succeeded', provider_refund_ref = v_txn
        where id = v_refund.id;
      else
        select coalesce(sum(amount), 0) into v_refunded
        from public.restaurant_payment_refunds
        where attempt_id = v_attempt.id and status in ('pending', 'succeeded');
        if round(p_amount, 2) <= 0 or round(p_amount, 2) > v_attempt.amount - v_refunded then
          v_applied := false;
          v_reason := 'refund_exceeds_captured';
        else
          insert into public.restaurant_payment_refunds (
            company_id, order_id, attempt_id, method, status, amount, currency, reason, provider_refund_ref
          ) values (
            p_company_id, v_order.id, v_attempt.id, 'online', 'succeeded', round(p_amount, 2),
            v_attempt.currency, 'provider_initiated', v_txn
          );
        end if;
      end if;
      if v_applied then
        perform internal.restaurant_payment_recompute(v_order.id);
        select status into v_attempt_to from public.restaurant_payment_attempts where id = v_attempt.id;
        select * into v_order from public.restaurant_orders where id = v_order.id;
      end if;
    end if;
  end if;

  insert into public.restaurant_payment_events (
    company_id, order_id, attempt_id, provider, provider_event_id, event_type,
    from_status, to_status, amount, currency, payload
  ) values (
    p_company_id, v_order.id, v_attempt.id, v_provider, v_event, 'webhook_' || v_reason,
    v_attempt.status, v_attempt_to, round(p_amount, 2), v_attempt.currency, v_payload
  );

  return jsonb_build_object(
    'applied', v_applied,
    'reason', v_reason,
    'attempt_id', v_attempt.id,
    'order_id', v_order.id,
    'attempt_status', v_attempt_to,
    'order_payment_status', v_order.payment_status
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- Staff payment actions
-- -----------------------------------------------------------------------------

create or replace function public.restaurant_order_record_terminal_payment(
  p_order_id uuid,
  p_reference text
)
returns public.restaurant_orders
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_reference text := nullif(btrim(coalesce(p_reference, '')), '');
  v_from text;
begin
  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and company_id = internal.current_company_id()
  for update;
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;
  perform internal.restaurant_assert_branch_permission(
    v_order.branch_id, array['restaurant.payments.manage'], 'restaurant_payments_forbidden'
  );
  if v_reference is null or char_length(v_reference) > 120 then
    raise exception 'invalid_reference';
  end if;
  if v_order.payment_status = 'paid' and v_order.payment_method = 'terminal' and exists (
    select 1 from public.restaurant_payment_events e
    where e.order_id = v_order.id and e.event_type = 'terminal_recorded'
      and e.payload->>'reference' = v_reference
  ) then
    return v_order;
  end if;
  if v_order.status = 'cancelled' then
    raise exception 'order_cancelled';
  end if;
  if v_order.total <= 0 then
    raise exception 'nothing_to_pay';
  end if;
  if v_order.payment_status = 'processing' then
    raise exception 'online_payment_in_progress';
  end if;
  if v_order.payment_status not in ('unpaid', 'cod_pending', 'pending', 'failed', 'expired', 'cancelled') then
    raise exception 'order_already_paid';
  end if;

  v_from := v_order.payment_status;
  update public.restaurant_payment_attempts
  set status = 'cancelled'
  where order_id = v_order.id
    and status in ('pending', 'processing');

  v_order := internal.restaurant_payment_apply(v_order.id, 'paid', 'terminal');
  insert into public.restaurant_payment_events (
    company_id, order_id, event_type, from_status, to_status, amount, currency, payload, actor_id
  ) values (
    v_order.company_id, v_order.id, 'terminal_recorded', v_from, 'paid', v_order.total, v_order.currency,
    jsonb_build_object('reference', v_reference, 'provider_verified', false), auth.uid()
  );
  perform internal.restaurant_audit(
    v_order.company_id, 'UPDATE', 'restaurant_orders', v_order.id::text,
    jsonb_build_object('payment_status', 'paid', 'payment_method', 'terminal', 'provider_verified', false)
  );
  perform internal.restaurant_order_after_paid(v_order.id);
  select * into v_order from public.restaurant_orders where id = v_order.id;
  return v_order;
end;
$$;

-- Cash and terminal refunds are recorded as done. Online refunds are reserved as
-- pending until the API confirms the provider result.
create or replace function public.restaurant_payment_refund(
  p_order_id uuid,
  p_amount numeric,
  p_reason text default null,
  p_idempotency_key text default null
)
returns public.restaurant_payment_refunds
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_row public.restaurant_payment_refunds;
  v_amount numeric(12,2) := round(p_amount, 2);
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_reserved numeric;
  v_captured numeric;
  v_attempt_id uuid;
  v_method text;
begin
  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and company_id = internal.current_company_id()
  for update;
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;
  perform internal.restaurant_assert_branch_permission(
    v_order.branch_id, array['restaurant.payments.manage'], 'restaurant_payments_forbidden'
  );
  if v_key is not null then
    select * into v_row
    from public.restaurant_payment_refunds
    where company_id = v_order.company_id and idempotency_key = v_key;
    if v_row.id is not null then
      if v_row.order_id <> v_order.id or v_row.amount <> v_amount then
        raise exception 'idempotency_key_reused';
      end if;
      return v_row;
    end if;
  end if;
  if v_amount is null or v_amount <= 0 then
    raise exception 'invalid_refund_amount';
  end if;

  v_captured := internal.restaurant_payment_captured(v_order);
  select coalesce(sum(amount), 0) into v_reserved
  from public.restaurant_payment_refunds
  where order_id = v_order.id and status in ('pending', 'succeeded');
  if v_amount > v_captured - v_reserved then
    raise exception 'refund_exceeds_captured';
  end if;

  select a.id into v_attempt_id
  from public.restaurant_payment_attempts a
  where a.order_id = v_order.id
    and a.status in ('paid', 'partially_refunded')
    and a.amount - coalesce((
      select sum(f.amount) from public.restaurant_payment_refunds f
      where f.attempt_id = a.id and f.status in ('pending', 'succeeded')
    ), 0) >= v_amount
  order by a.paid_at desc
  limit 1;

  if v_attempt_id is not null then
    v_method := 'online';
  elsif v_order.payment_method in ('cash', 'terminal') then
    v_method := v_order.payment_method;
  else
    raise exception 'refund_exceeds_attempt';
  end if;

  insert into public.restaurant_payment_refunds (
    company_id, order_id, attempt_id, method, status, amount, currency, reason, idempotency_key, created_by
  ) values (
    v_order.company_id, v_order.id, v_attempt_id, v_method,
    case when v_method = 'online' then 'pending' else 'succeeded' end,
    v_amount, v_order.currency, nullif(btrim(coalesce(p_reason, '')), ''), v_key, auth.uid()
  )
  returning * into v_row;

  insert into public.restaurant_payment_events (
    company_id, order_id, attempt_id, event_type, amount, currency, payload, actor_id
  ) values (
    v_order.company_id, v_order.id, v_attempt_id, 'refund_requested', v_amount, v_order.currency,
    jsonb_build_object('refund_id', v_row.id, 'method', v_method), auth.uid()
  );
  perform internal.restaurant_audit(
    v_order.company_id, 'CREATE', 'restaurant_payment_refunds', v_row.id::text,
    jsonb_build_object('order_id', v_order.id, 'amount', v_amount, 'method', v_method)
  );
  if v_row.status = 'succeeded' then
    perform internal.restaurant_payment_recompute(v_order.id);
  end if;
  return v_row;
end;
$$;

create or replace function public.restaurant_payment_refund_complete(
  p_refund_id uuid,
  p_success boolean,
  p_provider_refund_ref text default null,
  p_error text default null
)
returns public.restaurant_payment_refunds
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_row public.restaurant_payment_refunds;
  v_ref text := nullif(btrim(coalesce(p_provider_refund_ref, '')), '');
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'restaurant_payments_forbidden';
  end if;
  select * into v_row from public.restaurant_payment_refunds where id = p_refund_id;
  if v_row.id is null then
    raise exception 'refund_not_found';
  end if;
  perform 1 from public.restaurant_orders where id = v_row.order_id for update;
  select * into v_row from public.restaurant_payment_refunds where id = p_refund_id for update;
  if v_row.status <> 'pending' then
    return v_row;
  end if;
  if coalesce(p_success, false) and v_ref is null then
    raise exception 'provider_refund_ref_required';
  end if;

  update public.restaurant_payment_refunds
  set status = case when coalesce(p_success, false) then 'succeeded' else 'failed' end,
      provider_refund_ref = v_ref,
      error_message = case when coalesce(p_success, false) then null else left(coalesce(p_error, 'refund_failed'), 500) end
  where id = v_row.id
  returning * into v_row;

  insert into public.restaurant_payment_events (
    company_id, order_id, attempt_id, event_type, amount, currency, payload
  ) values (
    v_row.company_id, v_row.order_id, v_row.attempt_id, 'refund_' || v_row.status, v_row.amount, v_row.currency,
    jsonb_build_object('refund_id', v_row.id)
  );
  if v_row.status = 'succeeded' then
    perform internal.restaurant_payment_recompute(v_row.order_id);
  end if;
  return v_row;
end;
$$;

-- -----------------------------------------------------------------------------
-- RLS and grants
-- -----------------------------------------------------------------------------

alter table public.restaurant_merchant_payment_accounts enable row level security;
alter table public.restaurant_payment_attempts enable row level security;
alter table public.restaurant_payment_events enable row level security;
alter table public.restaurant_payment_refunds enable row level security;

do $$
declare
  t text;
begin
  foreach t in array array[
    'restaurant_merchant_payment_accounts',
    'restaurant_payment_attempts',
    'restaurant_payment_events',
    'restaurant_payment_refunds'
  ]
  loop
    execute format('drop policy if exists %I_select on public.%I', t, t);
    execute format(
      'create policy %I_select on public.%I for select to authenticated using (
         internal.super_admin_cross_company()
         or (
           company_id = internal.current_company_id()
           and (
             internal.company_has_permission(company_id, ''restaurant.payments.view'')
             or internal.company_has_permission(company_id, ''restaurant.payments.manage'')
           )
         )
       )',
      t, t
    );
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to service_role', t);
    if t <> 'restaurant_merchant_payment_accounts' then
      execute format('grant select on table public.%I to authenticated', t);
    end if;
  end loop;
end $$;

-- Column grant: the encrypted columns are never selectable by authenticated.
grant select (
  id, company_id, provider, mode, connection_status, enabled_methods, public_config,
  has_api_key, has_hmac_secret, last_verified_at, last_error, created_at, updated_at
) on table public.restaurant_merchant_payment_accounts to authenticated;

revoke all on function internal.restaurant_merchant_verified(uuid) from public, anon;
revoke all on function internal.restaurant_branch_settings_guard() from public, anon;
revoke all on function internal.restaurant_merchant_account_sync() from public, anon, authenticated;
revoke all on function internal.restaurant_branch_in_scope(uuid) from public, anon;
grant execute on function internal.restaurant_branch_in_scope(uuid) to authenticated, service_role;
revoke all on function internal.restaurant_assert_branch_permission(uuid, text[], text) from public, anon, authenticated;
revoke all on function internal.restaurant_payment_apply(uuid, text, text) from public, anon, authenticated;
revoke all on function internal.restaurant_payment_captured(public.restaurant_orders) from public, anon, authenticated;
revoke all on function internal.restaurant_payment_recompute(uuid) from public, anon, authenticated;
revoke all on function internal.restaurant_order_after_confirm(uuid) from public, anon, authenticated;
revoke all on function internal.restaurant_order_after_paid(uuid) from public, anon, authenticated;
revoke all on function internal.restaurant_order_guard() from public, anon;
revoke all on function internal.restaurant_order_payment_on_cancel() from public, anon, authenticated;
revoke all on function internal.restaurant_order_confirm_core(uuid, text, text, text) from public, anon, authenticated;
revoke all on function internal.restaurant_payment_account_view(uuid) from public, anon, authenticated;

revoke all on function public.restaurant_branch_settings_save(uuid, boolean, jsonb, boolean, boolean, boolean, boolean) from public, anon;
grant execute on function public.restaurant_branch_settings_save(uuid, boolean, jsonb, boolean, boolean, boolean, boolean) to authenticated, service_role;

revoke all on function public.restaurant_order_confirm(uuid, text, text) from public, anon;
revoke all on function public.restaurant_order_confirm_online(uuid, text, text) from public, anon;
grant execute on function public.restaurant_order_confirm(uuid, text, text) to authenticated, service_role;
grant execute on function public.restaurant_order_confirm_online(uuid, text, text) to authenticated, service_role;

revoke all on function public.restaurant_payment_account_get() from public, anon;
revoke all on function public.restaurant_payment_account_save(text, text, text[], jsonb, text, text, text) from public, anon;
revoke all on function public.restaurant_order_record_terminal_payment(uuid, text) from public, anon;
revoke all on function public.restaurant_payment_refund(uuid, numeric, text, text) from public, anon;
grant execute on function public.restaurant_payment_account_get() to authenticated, service_role;
grant execute on function public.restaurant_payment_account_save(text, text, text[], jsonb, text, text, text) to authenticated, service_role;
grant execute on function public.restaurant_order_record_terminal_payment(uuid, text) to authenticated, service_role;
grant execute on function public.restaurant_payment_refund(uuid, numeric, text, text) to authenticated, service_role;

revoke all on function public.restaurant_payment_account_mark_verified(uuid, boolean, text, timestamptz) from public, anon, authenticated;
revoke all on function public.restaurant_payment_credentials_for_provider(uuid) from public, anon, authenticated;
revoke all on function public.restaurant_payment_attempt_create(uuid, uuid, text, text, integer) from public, anon, authenticated;
revoke all on function public.restaurant_payment_attempt_set_checkout(uuid, text, text) from public, anon, authenticated;
revoke all on function public.restaurant_payment_apply_webhook(uuid, text, text, text, numeric, text, uuid, uuid, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.restaurant_payment_refund_complete(uuid, boolean, text, text) from public, anon, authenticated;
grant execute on function public.restaurant_payment_account_mark_verified(uuid, boolean, text, timestamptz) to service_role;
grant execute on function public.restaurant_payment_credentials_for_provider(uuid) to service_role;
grant execute on function public.restaurant_payment_attempt_create(uuid, uuid, text, text, integer) to service_role;
grant execute on function public.restaurant_payment_attempt_set_checkout(uuid, text, text) to service_role;
grant execute on function public.restaurant_payment_apply_webhook(uuid, text, text, text, numeric, text, uuid, uuid, text, text, jsonb) to service_role;
grant execute on function public.restaurant_payment_refund_complete(uuid, boolean, text, text) to service_role;

do $$
declare
  v_missing integer;
begin
  if to_regclass('public.restaurant_merchant_payment_accounts') is null
     or to_regclass('public.restaurant_payment_attempts') is null
     or to_regclass('public.restaurant_payment_events') is null
     or to_regclass('public.restaurant_payment_refunds') is null then
    raise exception '539 fail-closed: payment tables missing';
  end if;

  if has_column_privilege('authenticated', 'public.restaurant_merchant_payment_accounts', 'credentials_encrypted', 'select')
     or has_column_privilege('authenticated', 'public.restaurant_merchant_payment_accounts', 'webhook_secret_encrypted', 'select')
     or has_table_privilege('anon', 'public.restaurant_merchant_payment_accounts', 'select')
     or has_table_privilege('authenticated', 'public.restaurant_merchant_payment_accounts', 'insert')
     or has_table_privilege('authenticated', 'public.restaurant_merchant_payment_accounts', 'update')
     or has_table_privilege('authenticated', 'public.restaurant_payment_attempts', 'insert')
     or has_table_privilege('authenticated', 'public.restaurant_payment_attempts', 'update')
     or has_table_privilege('authenticated', 'public.restaurant_payment_events', 'insert')
     or has_table_privilege('authenticated', 'public.restaurant_payment_refunds', 'insert')
     or has_table_privilege('anon', 'public.restaurant_payment_attempts', 'select') then
    raise exception '539 fail-closed: payment table grants are too wide';
  end if;

  if has_function_privilege('authenticated', 'public.restaurant_payment_credentials_for_provider(uuid)', 'execute')
     or has_function_privilege('anon', 'public.restaurant_payment_credentials_for_provider(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.restaurant_payment_account_mark_verified(uuid, boolean, text, timestamptz)', 'execute')
     or has_function_privilege('authenticated', 'public.restaurant_payment_attempt_create(uuid, uuid, text, text, integer)', 'execute')
     or has_function_privilege('authenticated', 'public.restaurant_payment_apply_webhook(uuid, text, text, text, numeric, text, uuid, uuid, text, text, jsonb)', 'execute')
     or has_function_privilege('anon', 'public.restaurant_payment_apply_webhook(uuid, text, text, text, numeric, text, uuid, uuid, text, text, jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.restaurant_payment_refund_complete(uuid, boolean, text, text)', 'execute')
     or has_function_privilege('authenticated', 'internal.restaurant_payment_apply(uuid, text, text)', 'execute')
     or has_function_privilege('anon', 'public.restaurant_payment_account_get()', 'execute')
     or has_function_privilege('anon', 'public.restaurant_order_confirm(uuid, text, text)', 'execute')
     or has_function_privilege('anon', 'public.restaurant_order_confirm_online(uuid, text, text)', 'execute') then
    raise exception '539 fail-closed: payment RPC grants are too wide';
  end if;

  if exists (
    select 1 from pg_constraint where conname = 'restaurant_branch_settings_online_payment_deferred'
  ) then
    raise exception '539 fail-closed: deferred online payment check still present';
  end if;

  select count(*)::int into v_missing
  from (values ('restaurant.payments.view'), ('restaurant.payments.manage')) as required(code)
  where not exists (
    select 1 from public.feature_definition_permissions f
    where f.feature_code = 'restaurants' and f.permission_code = required.code
  );
  if v_missing <> 0 then
    raise exception '539 fail-closed: restaurant payment permissions not mapped to restaurants';
  end if;

  if (
    select count(*)
    from public.platform_role_template_permissions
    where permission_code in ('restaurant.payments.view', 'restaurant.payments.manage')
      and template_key in ('admin', 'manager')
  ) <> 4 then
    raise exception '539 fail-closed: admin or manager template missing restaurant payment permissions';
  end if;
end $$;
