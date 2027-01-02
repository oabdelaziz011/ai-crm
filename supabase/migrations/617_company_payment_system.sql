-- Local company payment system.
-- One verified gateway connection per company. Module flags stay independent.
-- Existing Paymob rows, encrypted credentials, attempts, and refunds are copied, not deleted.
-- Do not apply to production without explicit approval.

alter table public.sales_orders drop constraint if exists sales_orders_payment_method_check;
alter table public.sales_orders
  add constraint sales_orders_payment_method_check
  check (payment_method in ('cash_on_delivery', 'online'));

create table if not exists public.company_payment_provider_countries (
  country_code char(2) not null check (country_code ~ '^[A-Z]{2}$'),
  provider text not null check (provider in ('paymob', 'sandbox', 'stripe', 'adyen', 'checkout_com')),
  implemented boolean not null default false,
  primary key (country_code, provider)
);

insert into public.company_payment_provider_countries (country_code, provider, implemented) values
  ('EG', 'paymob', true),
  ('EG', 'sandbox', true),
  ('SA', 'paymob', true),
  ('SA', 'sandbox', true),
  ('AE', 'paymob', true),
  ('AE', 'checkout_com', false),
  ('AE', 'sandbox', true),
  ('PK', 'paymob', true),
  ('PK', 'sandbox', true),
  ('OM', 'paymob', true),
  ('OM', 'sandbox', true),
  ('US', 'stripe', false),
  ('US', 'sandbox', true),
  ('GB', 'stripe', false),
  ('GB', 'adyen', false),
  ('GB', 'sandbox', true),
  ('DE', 'stripe', false),
  ('DE', 'adyen', false),
  ('DE', 'sandbox', true),
  ('FR', 'stripe', false),
  ('FR', 'adyen', false),
  ('FR', 'sandbox', true)
on conflict do nothing;

create table if not exists public.company_payment_accounts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  country_code char(2) not null default 'EG' check (country_code ~ '^[A-Z]{2}$'),
  provider text not null check (provider in ('paymob', 'sandbox', 'stripe', 'adyen', 'checkout_com')),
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
  constraint company_payment_accounts_company_key unique (company_id),
  constraint company_payment_accounts_methods_known check (
    cardinality(enabled_methods) > 0
    and enabled_methods <@ array['card', 'wallet', 'apple_pay', 'kiosk']::text[]
  ),
  constraint company_payment_accounts_public_config_object check (jsonb_typeof(public_config) = 'object'),
  constraint company_payment_accounts_sandbox_test_only check (provider <> 'sandbox' or mode = 'test')
);

comment on table public.company_payment_accounts is
  'The company payment gateway. One connection per company. Credentials stay encrypted and are never returned to the browser.';

create table if not exists public.company_payment_modules (
  company_id uuid primary key references public.companies(id) on delete cascade,
  restaurant_online_enabled boolean not null default false,
  products_online_enabled boolean not null default false,
  reservations_online_enabled boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists public.company_payment_attempts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete set null,
  module text not null check (module in ('products', 'reservations')),
  sales_order_id uuid references public.sales_orders(id) on delete cascade,
  booking_id uuid references public.scheduling_bookings(id) on delete cascade,
  account_id uuid not null references public.company_payment_accounts(id),
  provider text not null,
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'paid', 'failed', 'expired', 'cancelled', 'refunded', 'partially_refunded')),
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
  constraint company_payment_attempts_target check (
    (module = 'products' and sales_order_id is not null and booking_id is null)
    or (module = 'reservations' and booking_id is not null and sales_order_id is null)
  ),
  constraint company_payment_attempts_company_idempotency_key unique (company_id, idempotency_key)
);

create unique index if not exists idx_company_payment_attempts_order_ref
  on public.company_payment_attempts (provider, company_id, provider_order_ref)
  where provider_order_ref is not null;
create unique index if not exists idx_company_payment_attempts_txn_ref
  on public.company_payment_attempts (provider, company_id, provider_txn_ref)
  where provider_txn_ref is not null;

create table if not exists public.company_payment_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  attempt_id uuid references public.company_payment_attempts(id) on delete cascade,
  module text,
  provider text,
  provider_event_id text,
  event_type text not null,
  from_status text,
  to_status text,
  amount numeric(12,2),
  currency char(3),
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint company_payment_events_provider_event_key unique (provider, provider_event_id)
);

create table if not exists public.company_payment_refunds (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  attempt_id uuid not null references public.company_payment_attempts(id) on delete cascade,
  amount numeric(12,2) not null check (amount > 0),
  currency char(3) not null,
  status text not null default 'pending' check (status in ('pending', 'succeeded', 'failed')),
  reason text,
  idempotency_key text not null,
  provider_refund_ref text,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint company_payment_refunds_company_idempotency_key unique (company_id, idempotency_key)
);

insert into public.company_payment_accounts (
  id, company_id, country_code, provider, mode, connection_status, enabled_methods, public_config,
  credentials_encrypted, webhook_secret_encrypted, has_api_key, has_hmac_secret,
  last_verified_at, last_error, created_at, updated_at
)
select
  a.id, a.company_id, 'EG', a.provider, a.mode, a.connection_status, a.enabled_methods, a.public_config,
  a.credentials_encrypted, a.webhook_secret_encrypted, a.has_api_key, a.has_hmac_secret,
  a.last_verified_at, a.last_error, a.created_at, a.updated_at
from public.restaurant_merchant_payment_accounts a
on conflict (company_id) do nothing;

insert into public.company_payment_modules (company_id, restaurant_online_enabled)
select distinct bs.company_id, true
from public.restaurant_branch_settings bs
where bs.online_payment_enabled
on conflict (company_id) do update
set restaurant_online_enabled = public.company_payment_modules.restaurant_online_enabled
  or excluded.restaurant_online_enabled;

create or replace function internal.company_payment_sync_guard()
returns boolean
language sql
stable
as $$
  select coalesce(current_setting('valueor.company_payment_sync', true), '') = '1';
$$;

create or replace function internal.company_payment_sync_from_restaurant()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  if internal.company_payment_sync_guard() then
    return new;
  end if;
  perform set_config('valueor.company_payment_sync', '1', true);
  insert into public.company_payment_accounts (
    id, company_id, country_code, provider, mode, connection_status, enabled_methods, public_config,
    credentials_encrypted, webhook_secret_encrypted, has_api_key, has_hmac_secret,
    last_verified_at, last_error, created_at, updated_at
  ) values (
    new.id, new.company_id, coalesce((select country_code from public.company_payment_accounts where company_id = new.company_id), 'EG'),
    new.provider, new.mode, new.connection_status, new.enabled_methods, new.public_config,
    new.credentials_encrypted, new.webhook_secret_encrypted, new.has_api_key, new.has_hmac_secret,
    new.last_verified_at, new.last_error, new.created_at, new.updated_at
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
      last_verified_at = excluded.last_verified_at,
      last_error = excluded.last_error,
      updated_at = excluded.updated_at;
  perform set_config('valueor.company_payment_sync', '0', true);
  return new;
end;
$$;

create or replace function internal.company_payment_sync_to_restaurant()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  if internal.company_payment_sync_guard() then
    return new;
  end if;
  if new.provider not in ('paymob', 'sandbox') then
    return new;
  end if;
  perform set_config('valueor.company_payment_sync', '1', true);
  insert into public.restaurant_merchant_payment_accounts (
    id, company_id, provider, mode, connection_status, enabled_methods, public_config,
    credentials_encrypted, webhook_secret_encrypted, has_api_key, has_hmac_secret,
    last_verified_at, last_error, created_at, updated_at
  ) values (
    new.id, new.company_id, new.provider, new.mode, new.connection_status, new.enabled_methods, new.public_config,
    new.credentials_encrypted, new.webhook_secret_encrypted, new.has_api_key, new.has_hmac_secret,
    new.last_verified_at, new.last_error, new.created_at, new.updated_at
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
      last_verified_at = excluded.last_verified_at,
      last_error = excluded.last_error,
      updated_at = excluded.updated_at;
  perform set_config('valueor.company_payment_sync', '0', true);
  return new;
end;
$$;

drop trigger if exists company_payment_sync_from_restaurant on public.restaurant_merchant_payment_accounts;
create trigger company_payment_sync_from_restaurant
after insert or update on public.restaurant_merchant_payment_accounts
for each row execute function internal.company_payment_sync_from_restaurant();

drop trigger if exists company_payment_sync_to_restaurant on public.company_payment_accounts;
create trigger company_payment_sync_to_restaurant
after insert or update on public.company_payment_accounts
for each row execute function internal.company_payment_sync_to_restaurant();

create or replace function internal.company_payment_verified(p_company_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.company_payment_accounts a
    where a.company_id = p_company_id
      and a.connection_status = 'verified'
  );
$$;

create or replace function internal.restaurant_merchant_verified(p_company_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, internal
as $$
  select internal.company_payment_verified(p_company_id);
$$;

create or replace function internal.company_payment_module_enabled(p_company_id uuid, p_module text)
returns boolean
language sql
stable
security definer
set search_path = public, internal
as $$
  select internal.company_payment_verified(p_company_id)
    and coalesce((
      select case p_module
        when 'restaurant' then m.restaurant_online_enabled
        when 'products' then m.products_online_enabled
        when 'reservations' then m.reservations_online_enabled
        else false
      end
      from public.company_payment_modules m
      where m.company_id = p_company_id
    ), false);
$$;

create or replace function internal.company_payment_account_view(p_company_id uuid)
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
        'country_code', a.country_code,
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
      from public.company_payment_accounts a
      where a.company_id = p_company_id
    ),
    jsonb_build_object('configured', false, 'connection_status', 'disconnected', 'country_code', 'EG')
  );
$$;

create or replace function public.company_payment_providers_for_country(p_country_code text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'provider', c.provider,
    'implemented', c.implemented
  ) order by c.implemented desc, c.provider), '[]'::jsonb)
  from public.company_payment_provider_countries c
  where c.country_code = upper(btrim(coalesce(p_country_code, '')));
$$;

create or replace function public.company_payment_account_get()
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
  if not internal.company_has_permission(v_company_id, 'settings.view')
     and not internal.company_has_permission(v_company_id, 'settings.edit')
     and not internal.company_has_permission(v_company_id, 'restaurant.payments.view')
     and not internal.company_has_permission(v_company_id, 'restaurant.payments.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'company_payments_forbidden';
  end if;
  return internal.company_payment_account_view(v_company_id);
end;
$$;

create or replace function public.company_payment_account_save(
  p_country_code text,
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
  v_row public.company_payment_accounts;
  v_country text := upper(btrim(coalesce(p_country_code, '')));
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
  v_implemented boolean;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'settings.edit')
     and not internal.company_has_permission(v_company_id, 'restaurant.payments.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'company_payments_forbidden';
  end if;
  if v_country !~ '^[A-Z]{2}$' then
    raise exception 'invalid_country';
  end if;
  select c.implemented into v_implemented
  from public.company_payment_provider_countries c
  where c.country_code = v_country and c.provider = v_provider;
  if v_implemented is distinct from true then
    raise exception 'provider_unavailable_for_country';
  end if;
  if v_mode not in ('test', 'live') then
    raise exception 'invalid_mode';
  end if;
  if v_provider = 'sandbox' and v_mode <> 'test' then
    raise exception 'sandbox_live_not_allowed';
  end if;

  select * into v_row from public.company_payment_accounts where company_id = v_company_id for update;
  v_same_target := v_row.id is not null and v_row.provider = v_provider and v_row.mode = v_mode;
  v_methods := coalesce(p_enabled_methods, v_row.enabled_methods, '{card}'::text[]);
  if cardinality(v_methods) = 0 or not (v_methods <@ array['card', 'wallet', 'apple_pay', 'kiosk']::text[]) then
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
    v_bundle := public.whatsapp_decrypt_secret(v_row.credentials_encrypted)::jsonb;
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
    or v_row.country_code is distinct from v_country
    or v_api_key is not null or v_hmac is not null or v_webhook is not null
    or v_config is distinct from v_row.public_config
    or v_methods is distinct from v_row.enabled_methods;
  v_status := case
    when not v_complete then 'disconnected'
    when v_changed then 'pending'
    else v_row.connection_status
  end;

  insert into public.company_payment_accounts (
    company_id, country_code, provider, mode, connection_status, enabled_methods, public_config,
    credentials_encrypted, webhook_secret_encrypted, has_api_key, has_hmac_secret
  ) values (
    v_company_id, v_country, v_provider, v_mode, v_status, v_methods, v_config,
    v_cipher, v_webhook_cipher, v_bundle ? 'api_key', v_bundle ? 'hmac_secret'
  )
  on conflict (company_id) do update
  set country_code = excluded.country_code,
      provider = excluded.provider,
      mode = excluded.mode,
      connection_status = excluded.connection_status,
      enabled_methods = excluded.enabled_methods,
      public_config = excluded.public_config,
      credentials_encrypted = excluded.credentials_encrypted,
      webhook_secret_encrypted = excluded.webhook_secret_encrypted,
      has_api_key = excluded.has_api_key,
      has_hmac_secret = excluded.has_hmac_secret,
      last_verified_at = case when excluded.connection_status = 'verified' then public.company_payment_accounts.last_verified_at end,
      last_error = case when excluded.connection_status = 'failed' then public.company_payment_accounts.last_error end,
      updated_at = now();

  return internal.company_payment_account_view(v_company_id);
end;
$$;

create or replace function public.company_payment_account_mark_verified(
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
  v_row public.company_payment_accounts;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'company_payments_forbidden';
  end if;
  select * into v_row from public.company_payment_accounts where company_id = p_company_id for update;
  if v_row.id is null then
    raise exception 'merchant_account_not_found';
  end if;
  if p_expected_updated_at is not null and v_row.updated_at is distinct from p_expected_updated_at then
    raise exception 'merchant_account_changed';
  end if;
  update public.company_payment_accounts
  set connection_status = case when p_ok then 'verified' else 'failed' end,
      last_verified_at = case when p_ok then now() else last_verified_at end,
      last_error = case when p_ok then null else left(coalesce(p_error, 'verification_failed'), 200) end,
      updated_at = now()
  where id = v_row.id;
  if not p_ok then
    update public.company_payment_modules
    set restaurant_online_enabled = false,
        products_online_enabled = false,
        reservations_online_enabled = false,
        updated_at = now()
    where company_id = p_company_id;
    update public.restaurant_branch_settings
    set online_payment_enabled = false
    where company_id = p_company_id and online_payment_enabled;
  end if;
  return internal.company_payment_account_view(p_company_id);
end;
$$;

create or replace function public.company_payment_credentials_for_provider(p_company_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_row public.company_payment_accounts;
  v_bundle jsonb := '{}'::jsonb;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'company_payments_forbidden';
  end if;
  select * into v_row from public.company_payment_accounts where company_id = p_company_id;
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

create or replace function public.company_payment_modules_get()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.company_payment_modules;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  select * into v_row from public.company_payment_modules where company_id = v_company_id;
  return jsonb_build_object(
    'verified', internal.company_payment_verified(v_company_id),
    'restaurant', coalesce(v_row.restaurant_online_enabled, false),
    'products', coalesce(v_row.products_online_enabled, false),
    'reservations', coalesce(v_row.reservations_online_enabled, false)
  );
end;
$$;

create or replace function public.company_payment_module_save(p_module text, p_enabled boolean)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_module text := lower(btrim(coalesce(p_module, '')));
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if v_module not in ('restaurant', 'products', 'reservations') then
    raise exception 'invalid_payment_module';
  end if;
  if v_module = 'restaurant'
     and not internal.company_has_permission(v_company_id, 'restaurant.settings.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'company_payments_forbidden';
  end if;
  if v_module = 'products'
     and not internal.company_has_permission(v_company_id, 'settings.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'company_payments_forbidden';
  end if;
  if v_module = 'reservations'
     and not internal.company_has_permission(v_company_id, 'settings.edit')
     and not internal.company_has_permission(v_company_id, 'scheduling.view')
     and not internal.super_admin_cross_company() then
    raise exception 'company_payments_forbidden';
  end if;
  if coalesce(p_enabled, false) and not internal.company_payment_verified(v_company_id) then
    raise exception 'merchant_account_not_verified';
  end if;
  insert into public.company_payment_modules (company_id) values (v_company_id)
  on conflict (company_id) do nothing;
  update public.company_payment_modules
  set restaurant_online_enabled = case when v_module = 'restaurant' then coalesce(p_enabled, false) else restaurant_online_enabled end,
      products_online_enabled = case when v_module = 'products' then coalesce(p_enabled, false) else products_online_enabled end,
      reservations_online_enabled = case when v_module = 'reservations' then coalesce(p_enabled, false) else reservations_online_enabled end,
      updated_at = now()
  where company_id = v_company_id;
  return public.company_payment_modules_get();
end;
$$;

create or replace function public.website_public_payment_options(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
begin
  select s.company_id into v_company_id
  from public.customer_portal_settings s
  where s.slug = lower(btrim(coalesce(p_slug, '')))
  limit 1;
  if v_company_id is null then
    return jsonb_build_object('restaurant', false, 'products', false, 'reservations', false);
  end if;
  return jsonb_build_object(
    'restaurant', internal.company_payment_module_enabled(v_company_id, 'restaurant'),
    'products', internal.company_payment_module_enabled(v_company_id, 'products'),
    'reservations', internal.company_payment_module_enabled(v_company_id, 'reservations')
  );
end;
$$;

create or replace function public.website_public_shop_checkout(
  p_slug text,
  p_customer_name text,
  p_customer_phone text,
  p_customer_email text,
  p_address text,
  p_zone_id uuid,
  p_items jsonb,
  p_fingerprint text,
  p_payment_method text default 'cash_on_delivery'
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_result jsonb;
  v_method text := lower(btrim(coalesce(p_payment_method, 'cash_on_delivery')));
  v_company_id uuid;
  v_order_id uuid;
begin
  v_result := public.website_public_shop_order(
    p_slug, p_customer_name, p_customer_phone, p_customer_email, p_address, p_zone_id, p_items, p_fingerprint
  );
  if v_method = 'cash_on_delivery' or v_method = 'cash' then
    return v_result || jsonb_build_object('paymentMethod', 'cash_on_delivery', 'paymentStatus', 'unpaid');
  end if;
  if v_method <> 'online' then
    raise exception 'invalid_payment_method';
  end if;
  select s.company_id into v_company_id
  from public.customer_portal_settings s
  where s.slug = lower(btrim(coalesce(p_slug, '')))
  limit 1;
  if not internal.company_payment_module_enabled(v_company_id, 'products') then
    raise exception 'payment_unavailable';
  end if;
  v_order_id := nullif(v_result->>'orderId', '')::uuid;
  update public.sales_orders
  set payment_method = 'online',
      payment_status = 'pending',
      updated_at = now()
  where id = v_order_id
    and company_id = v_company_id;
  return v_result || jsonb_build_object('paymentMethod', 'online', 'paymentStatus', 'pending');
end;
$$;

create or replace function public.company_payment_attempt_create(
  p_company_id uuid,
  p_module text,
  p_target_id uuid,
  p_idempotency_key text,
  p_expires_minutes integer default 30
)
returns public.company_payment_attempts
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_account public.company_payment_accounts;
  v_row public.company_payment_attempts;
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_amount numeric(12,2);
  v_currency text;
  v_branch uuid;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'company_payments_forbidden';
  end if;
  if v_key is null or char_length(v_key) > 200 then
    raise exception 'invalid_idempotency_key';
  end if;
  select * into v_row from public.company_payment_attempts
  where company_id = p_company_id and idempotency_key = v_key;
  if v_row.id is not null then
    return v_row;
  end if;
  if not internal.company_payment_module_enabled(p_company_id, p_module) then
    raise exception 'payment_unavailable';
  end if;
  select * into v_account from public.company_payment_accounts where company_id = p_company_id;
  if v_account.id is null or v_account.connection_status <> 'verified' then
    raise exception 'payment_unavailable';
  end if;

  if p_module = 'products' then
    select o.total_amount, upper(btrim(o.currency))
      into v_amount, v_currency
    from public.sales_orders o
    where o.id = p_target_id and o.company_id = p_company_id and o.payment_method = 'online'
    for update;
  elsif p_module = 'reservations' then
    select round(coalesce(b.amount_cents, 0)::numeric / 100, 2), upper(btrim(coalesce(b.currency, 'EGP'))), b.branch_id
      into v_amount, v_currency, v_branch
    from public.scheduling_bookings b
    where b.id = p_target_id and b.company_id = p_company_id and b.deleted_at is null
    for update;
  else
    raise exception 'invalid_payment_module';
  end if;
  if v_amount is null or v_amount <= 0 then
    raise exception 'nothing_to_pay';
  end if;
  if v_currency is null or v_currency !~ '^[A-Z]{3}$' then
    raise exception 'currency_mismatch';
  end if;

  insert into public.company_payment_attempts (
    company_id, branch_id, module, sales_order_id, booking_id, account_id, provider, status,
    amount, currency, idempotency_key, expires_at
  ) values (
    p_company_id, v_branch, p_module,
    case when p_module = 'products' then p_target_id end,
    case when p_module = 'reservations' then p_target_id end,
    v_account.id, v_account.provider, 'pending', v_amount, v_currency, v_key,
    now() + make_interval(mins => least(greatest(coalesce(p_expires_minutes, 30), 5), 1440))
  ) returning * into v_row;

  if p_module = 'reservations' then
    update public.scheduling_bookings
    set payment_status = 'pending', updated_at = now()
    where id = p_target_id and company_id = p_company_id and payment_status in ('pending', 'partial');
  end if;
  return v_row;
end;
$$;

create or replace function public.company_payment_attempt_set_checkout(
  p_attempt_id uuid,
  p_provider_order_ref text,
  p_checkout_url text
)
returns public.company_payment_attempts
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.company_payment_attempts;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'company_payments_forbidden';
  end if;
  update public.company_payment_attempts
  set provider_order_ref = nullif(btrim(coalesce(p_provider_order_ref, '')), ''),
      checkout_url = nullif(btrim(coalesce(p_checkout_url, '')), ''),
      status = 'processing',
      updated_at = now()
  where id = p_attempt_id
  returning * into v_row;
  return v_row;
end;
$$;

create or replace function public.company_payment_apply_webhook(
  p_company_id uuid,
  p_provider text,
  p_provider_event_id text,
  p_status text,
  p_amount numeric,
  p_currency text,
  p_attempt_id uuid,
  p_provider_order_ref text,
  p_provider_txn_ref text,
  p_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_attempt public.company_payment_attempts;
  v_event_id text := nullif(btrim(coalesce(p_provider_event_id, '')), '');
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'company_payments_forbidden';
  end if;
  if v_event_id is null then
    raise exception 'invalid_payload';
  end if;
  if exists (
    select 1 from public.company_payment_events e
    where e.provider = p_provider and e.provider_event_id = v_event_id
  ) then
    return jsonb_build_object('applied', false, 'reason', 'duplicate');
  end if;

  select * into v_attempt
  from public.company_payment_attempts a
  where a.company_id = p_company_id
    and a.provider = p_provider
    and (
      (p_attempt_id is not null and a.id = p_attempt_id)
      or (p_provider_order_ref is not null and a.provider_order_ref = p_provider_order_ref)
      or (p_provider_txn_ref is not null and a.provider_txn_ref = p_provider_txn_ref)
    )
  order by a.created_at desc
  limit 1
  for update;
  if v_attempt.id is null then
    return jsonb_build_object('applied', false, 'reason', 'restaurant');
  end if;
  if p_amount is not null and round(p_amount, 2) <> v_attempt.amount then
    raise exception 'amount_mismatch';
  end if;
  if p_currency is not null and upper(btrim(p_currency)) <> btrim(v_attempt.currency) then
    raise exception 'currency_mismatch';
  end if;

  insert into public.company_payment_events (
    company_id, attempt_id, module, provider, provider_event_id, event_type, from_status, to_status, amount, currency, payload
  ) values (
    p_company_id, v_attempt.id, v_attempt.module, p_provider, v_event_id, 'webhook', v_attempt.status, p_status, v_attempt.amount, v_attempt.currency, coalesce(p_payload, '{}'::jsonb)
  );

  if p_status = 'paid' and v_attempt.status not in ('paid', 'refunded', 'partially_refunded') then
    update public.company_payment_attempts
    set status = 'paid', provider_txn_ref = coalesce(nullif(btrim(coalesce(p_provider_txn_ref, '')), ''), provider_txn_ref), paid_at = now(), updated_at = now()
    where id = v_attempt.id;
    if v_attempt.module = 'products' then
      update public.sales_orders set payment_status = 'paid', updated_at = now()
      where id = v_attempt.sales_order_id and company_id = p_company_id;
    else
      update public.scheduling_bookings set payment_status = 'paid', updated_at = now()
      where id = v_attempt.booking_id and company_id = p_company_id;
    end if;
  elsif p_status in ('failed', 'expired', 'cancelled') and v_attempt.status in ('pending', 'processing') then
    update public.company_payment_attempts
    set status = p_status, updated_at = now()
    where id = v_attempt.id;
    if v_attempt.module = 'products' then
      update public.sales_orders set payment_status = 'failed', updated_at = now()
      where id = v_attempt.sales_order_id and company_id = p_company_id and payment_status = 'pending';
    end if;
  elsif p_status in ('refunded', 'partially_refunded') and v_attempt.status in ('paid', 'partially_refunded') then
    update public.company_payment_attempts set status = p_status, updated_at = now() where id = v_attempt.id;
    if v_attempt.module = 'products' then
      update public.sales_orders set payment_status = 'refunded', updated_at = now()
      where id = v_attempt.sales_order_id and company_id = p_company_id;
    else
      update public.scheduling_bookings set payment_status = 'refunded', updated_at = now()
      where id = v_attempt.booking_id and company_id = p_company_id;
    end if;
  end if;

  return jsonb_build_object('applied', true, 'reason', 'applied', 'attempt_id', v_attempt.id, 'module', v_attempt.module, 'status', p_status);
end;
$$;

create or replace function public.company_payment_refund_create(
  p_company_id uuid,
  p_attempt_id uuid,
  p_amount numeric,
  p_idempotency_key text,
  p_reason text default null
)
returns public.company_payment_refunds
language plpgsql
security definer
set search_path = public
as $$
declare
  v_attempt public.company_payment_attempts;
  v_row public.company_payment_refunds;
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_refunded numeric(12,2);
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'company_payments_forbidden';
  end if;
  select * into v_row from public.company_payment_refunds
  where company_id = p_company_id and idempotency_key = v_key;
  if v_row.id is not null then
    return v_row;
  end if;
  select * into v_attempt from public.company_payment_attempts
  where id = p_attempt_id and company_id = p_company_id for update;
  if v_attempt.id is null or v_attempt.status not in ('paid', 'partially_refunded') then
    raise exception 'nothing_to_pay';
  end if;
  select coalesce(sum(amount), 0) into v_refunded
  from public.company_payment_refunds
  where attempt_id = v_attempt.id and status in ('pending', 'succeeded');
  if p_amount is null or p_amount <= 0 or v_refunded + p_amount > v_attempt.amount then
    raise exception 'refund_exceeds_captured';
  end if;
  insert into public.company_payment_refunds (company_id, attempt_id, amount, currency, idempotency_key, reason)
  values (p_company_id, p_attempt_id, round(p_amount, 2), v_attempt.currency, v_key, nullif(btrim(coalesce(p_reason, '')), ''))
  returning * into v_row;
  return v_row;
end;
$$;

create or replace function public.company_payment_refund_complete(
  p_refund_id uuid,
  p_success boolean,
  p_provider_refund_ref text default null,
  p_error text default null
)
returns public.company_payment_refunds
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.company_payment_refunds;
  v_attempt public.company_payment_attempts;
  v_refunded numeric(12,2);
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'company_payments_forbidden';
  end if;
  update public.company_payment_refunds
  set status = case when p_success then 'succeeded' else 'failed' end,
      provider_refund_ref = coalesce(nullif(btrim(coalesce(p_provider_refund_ref, '')), ''), provider_refund_ref),
      last_error = case when p_success then null else left(coalesce(p_error, 'refund_failed'), 200) end,
      updated_at = now()
  where id = p_refund_id
  returning * into v_row;
  if v_row.id is null then
    raise exception 'refund_not_found';
  end if;
  if p_success then
    select * into v_attempt from public.company_payment_attempts where id = v_row.attempt_id;
    select coalesce(sum(amount), 0) into v_refunded
    from public.company_payment_refunds
    where attempt_id = v_attempt.id and status = 'succeeded';
    update public.company_payment_attempts
    set status = case when v_refunded >= v_attempt.amount then 'refunded' else 'partially_refunded' end,
        updated_at = now()
    where id = v_attempt.id;
  end if;
  return v_row;
end;
$$;

create or replace function public.website_public_booking_payment_target(
  p_slug text,
  p_booking_id uuid,
  p_phone text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_booking public.scheduling_bookings;
  v_phone text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
begin
  select s.company_id into v_company_id
  from public.customer_portal_settings s
  where s.slug = lower(btrim(coalesce(p_slug, '')))
  limit 1;
  if v_company_id is null or not internal.company_payment_module_enabled(v_company_id, 'reservations') then
    raise exception 'payment_unavailable';
  end if;
  select * into v_booking
  from public.scheduling_bookings b
  where b.id = p_booking_id and b.company_id = v_company_id and b.deleted_at is null;
  if v_booking.id is null then
    raise exception 'booking_not_found';
  end if;
  if not exists (
    select 1 from public.customers c
    where c.id = v_booking.customer_id
      and c.company_id = v_company_id
      and regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') = v_phone
  ) then
    raise exception 'booking_not_found';
  end if;
  return jsonb_build_object(
    'companyId', v_company_id,
    'bookingId', v_booking.id,
    'amount', round(coalesce(v_booking.amount_cents, 0)::numeric / 100, 2),
    'currency', upper(btrim(coalesce(v_booking.currency, 'EGP'))),
    'paymentStatus', v_booking.payment_status
  );
end;
$$;

do $$
declare
  def text;
begin
  def := pg_get_functiondef('internal.restaurant_order_confirm_core(uuid,text,text,text)'::regprocedure);
  if position('company_payment_module_enabled' in def) = 0 then
    def := replace(
      def,
      'if not coalesce(v_online, false)
       or not internal.restaurant_merchant_verified(v_cart.company_id) then',
      'if not coalesce(v_online, false)
       or not internal.restaurant_merchant_verified(v_cart.company_id)
       or not internal.company_payment_module_enabled(v_cart.company_id, ''restaurant'') then'
    );
    execute def;
  end if;

  def := pg_get_functiondef('public.website_public_restaurant_menu(text,text,uuid)'::regprocedure);
  if position('company_payment_module_enabled' in def) = 0 then
    def := replace(
      def,
      '''onlinePaymentEnabled'', coalesce(bs.online_payment_enabled, false) and internal.restaurant_merchant_verified(v_company_id),',
      '''onlinePaymentEnabled'', coalesce(bs.online_payment_enabled, false) and internal.company_payment_module_enabled(v_company_id, ''restaurant''),'
    );
    execute def;
  end if;
end
$$;

alter table public.company_payment_provider_countries enable row level security;
alter table public.company_payment_accounts enable row level security;
alter table public.company_payment_modules enable row level security;
alter table public.company_payment_attempts enable row level security;
alter table public.company_payment_events enable row level security;
alter table public.company_payment_refunds enable row level security;

revoke all on table public.company_payment_accounts from public, anon, authenticated;
revoke all on table public.company_payment_provider_countries from public, anon;
grant select on table public.company_payment_provider_countries to authenticated, service_role;
grant select, insert, update, delete on table public.company_payment_accounts to service_role;
grant select, insert, update, delete on table public.company_payment_modules to service_role;
grant select, insert, update, delete on table public.company_payment_attempts to service_role;
grant select, insert, update, delete on table public.company_payment_events to service_role;
grant select, insert, update, delete on table public.company_payment_refunds to service_role;
grant select on table public.company_payment_modules to authenticated;
grant select on table public.company_payment_attempts to authenticated;
grant select on table public.company_payment_refunds to authenticated;

drop policy if exists company_payment_modules_select on public.company_payment_modules;
create policy company_payment_modules_select on public.company_payment_modules
for select to authenticated
using (company_id = internal.current_company_id() or internal.super_admin_cross_company());

revoke all on function public.company_payment_account_get() from public, anon;
revoke all on function public.company_payment_account_save(text, text, text, text[], jsonb, text, text, text) from public, anon;
revoke all on function public.company_payment_modules_get() from public, anon;
revoke all on function public.company_payment_module_save(text, boolean) from public, anon;
revoke all on function public.company_payment_providers_for_country(text) from public, anon;
grant execute on function public.company_payment_account_get() to authenticated, service_role;
grant execute on function public.company_payment_account_save(text, text, text, text[], jsonb, text, text, text) to authenticated, service_role;
grant execute on function public.company_payment_modules_get() to authenticated, service_role;
grant execute on function public.company_payment_module_save(text, boolean) to authenticated, service_role;
grant execute on function public.company_payment_providers_for_country(text) to authenticated, service_role;

revoke all on function public.company_payment_account_mark_verified(uuid, boolean, text, timestamptz) from public, anon, authenticated;
revoke all on function public.company_payment_credentials_for_provider(uuid) from public, anon, authenticated;
revoke all on function public.company_payment_attempt_create(uuid, text, uuid, text, integer) from public, anon, authenticated;
revoke all on function public.company_payment_attempt_set_checkout(uuid, text, text) from public, anon, authenticated;
revoke all on function public.company_payment_apply_webhook(uuid, text, text, text, numeric, text, uuid, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.company_payment_refund_create(uuid, uuid, numeric, text, text) from public, anon, authenticated;
revoke all on function public.company_payment_refund_complete(uuid, boolean, text, text) from public, anon, authenticated;
grant execute on function public.company_payment_account_mark_verified(uuid, boolean, text, timestamptz) to service_role;
grant execute on function public.company_payment_credentials_for_provider(uuid) to service_role;
grant execute on function public.company_payment_attempt_create(uuid, text, uuid, text, integer) to service_role;
grant execute on function public.company_payment_attempt_set_checkout(uuid, text, text) to service_role;
grant execute on function public.company_payment_apply_webhook(uuid, text, text, text, numeric, text, uuid, text, text, jsonb) to service_role;
grant execute on function public.company_payment_refund_create(uuid, uuid, numeric, text, text) to service_role;
grant execute on function public.company_payment_refund_complete(uuid, boolean, text, text) to service_role;

revoke all on function public.website_public_payment_options(text) from public;
revoke all on function public.website_public_shop_checkout(text, text, text, text, text, uuid, jsonb, text, text) from public;
revoke all on function public.website_public_booking_payment_target(text, uuid, text) from public;
grant execute on function public.website_public_payment_options(text) to anon, authenticated, service_role;
grant execute on function public.website_public_shop_checkout(text, text, text, text, text, uuid, jsonb, text, text) to anon, authenticated, service_role;
grant execute on function public.website_public_booking_payment_target(text, uuid, text) to anon, authenticated, service_role;
