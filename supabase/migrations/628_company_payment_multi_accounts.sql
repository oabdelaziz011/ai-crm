-- Multiple payment gateway accounts per company.
-- Existing Paymob rows keep their ids, encrypted credentials, and webhook secrets.
-- Restaurant mirrors stay keyed by the same account id.

alter table public.company_payment_accounts
  drop constraint if exists company_payment_accounts_company_key;

alter table public.restaurant_merchant_payment_accounts
  drop constraint if exists restaurant_merchant_payment_accounts_company_key;

alter table public.company_payment_accounts
  add column if not exists priority integer not null default 100;

alter table public.company_payment_accounts
  drop constraint if exists company_payment_accounts_priority_check;

alter table public.company_payment_accounts
  add constraint company_payment_accounts_priority_check
  check (priority >= 1 and priority <= 1000);

create unique index if not exists company_payment_accounts_connection_key
  on public.company_payment_accounts (company_id, provider, mode, country_code);

create index if not exists company_payment_accounts_company_priority_idx
  on public.company_payment_accounts (company_id, priority, created_at, id);

create index if not exists restaurant_merchant_payment_accounts_company_idx
  on public.restaurant_merchant_payment_accounts (company_id);

alter table public.restaurant_payment_attempts
  drop constraint if exists restaurant_payment_attempts_provider_check;

alter table public.restaurant_payment_attempts
  add constraint restaurant_payment_attempts_provider_check
  check (provider = any (array['paymob'::text, 'sandbox'::text, 'stripe'::text]));

comment on column public.company_payment_accounts.priority is
  'Lower numbers are preferred when more than one connected account can take the same currency.';

create or replace function internal.company_payment_account_view_row(p_account_id uuid)
returns jsonb
language sql
stable
security definer
set search_path to 'public'
as $$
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
    'updated_at', a.updated_at,
    'verified_currency', a.verified_currency,
    'preferred_provider', a.preferred_provider,
    'priority', a.priority
  )
  from public.company_payment_accounts a
  where a.id = p_account_id;
$$;

create or replace function internal.company_payment_accounts_view(p_company_id uuid)
returns jsonb
language sql
stable
security definer
set search_path to 'public'
as $$
  select coalesce(
    jsonb_agg(internal.company_payment_account_view_row(a.id) order by a.priority, a.created_at, a.id),
    '[]'::jsonb
  )
  from public.company_payment_accounts a
  where a.company_id = p_company_id;
$$;

create or replace function internal.company_payment_account_view(p_company_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'internal'
as $$
declare
  v_primary uuid;
  v_accounts jsonb := internal.company_payment_accounts_view(p_company_id);
begin
  select a.id into v_primary
  from public.company_payment_accounts a
  where a.company_id = p_company_id
  order by
    case when a.connection_status = 'verified' then 0 else 1 end,
    a.priority,
    a.created_at,
    a.id
  limit 1;

  if v_primary is null then
    return jsonb_build_object(
      'configured', false,
      'connection_status', 'disconnected',
      'country_code', 'EG',
      'accounts', '[]'::jsonb
    );
  end if;

  return internal.company_payment_account_view_row(v_primary)
    || jsonb_build_object('accounts', v_accounts);
end;
$$;

create or replace function internal.restaurant_payment_account_view(p_company_id uuid)
returns jsonb
language sql
stable
security definer
set search_path to 'public'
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
      left join public.company_payment_accounts c on c.id = a.id
      where a.company_id = p_company_id
      order by
        case when a.connection_status = 'verified' then 0 else 1 end,
        coalesce(c.priority, 100),
        a.created_at,
        a.id
      limit 1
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

create or replace function internal.company_payment_disable_unverified()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if new.connection_status is distinct from 'verified'
     and not exists (
       select 1
       from public.company_payment_accounts a
       where a.company_id = new.company_id
         and a.connection_status = 'verified'
         and a.id is distinct from new.id
     ) then
    update public.company_payment_modules
    set restaurant_online_enabled = false,
        products_online_enabled = false,
        reservations_online_enabled = false,
        updated_at = now()
    where company_id = new.company_id
      and (restaurant_online_enabled or products_online_enabled or reservations_online_enabled);
  end if;
  return new;
end;
$$;

create or replace function internal.company_payment_sync_to_restaurant()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'internal'
as $$
begin
  if internal.company_payment_sync_guard() then
    return new;
  end if;
  if new.provider not in ('paymob', 'sandbox', 'stripe') then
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
  on conflict (id) do update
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

create or replace function internal.company_payment_sync_from_restaurant()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'internal'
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
    new.id,
    new.company_id,
    coalesce(
      (select country_code from public.company_payment_accounts where id = new.id),
      (select country_code from public.company_payment_accounts where company_id = new.company_id order by priority, created_at, id limit 1),
      'EG'
    ),
    new.provider, new.mode, new.connection_status, new.enabled_methods, new.public_config,
    new.credentials_encrypted, new.webhook_secret_encrypted, new.has_api_key, new.has_hmac_secret,
    new.last_verified_at, new.last_error, new.created_at, new.updated_at
  )
  on conflict (id) do update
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

update public.company_payment_accounts
set priority = 1
where provider = 'paymob'
  and priority = 100;

create or replace function public.company_payment_account_get()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'internal'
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

drop function if exists public.company_payment_account_save(text, text, text, text[], jsonb, text, text, text);

create or replace function public.company_payment_account_save(
  p_country_code text,
  p_provider text,
  p_mode text,
  p_enabled_methods text[] default null,
  p_public_config jsonb default null,
  p_api_key text default null,
  p_hmac_secret text default null,
  p_webhook_secret text default null,
  p_account_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'internal', 'extensions'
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
  v_priority integer;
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

  if p_account_id is not null then
    select * into v_row
    from public.company_payment_accounts
    where id = p_account_id and company_id = v_company_id
    for update;
    if v_row.id is null then
      raise exception 'merchant_account_not_found';
    end if;
    if v_row.provider is distinct from v_provider then
      raise exception 'payment_account_provider_mismatch';
    end if;
  else
    select * into v_row
    from public.company_payment_accounts
    where company_id = v_company_id
      and provider = v_provider
      and mode = v_mode
      and country_code = v_country
    order by priority, created_at, id
    limit 1
    for update;
  end if;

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
  v_complete := case
    when v_provider = 'stripe' then (v_bundle ? 'api_key') and v_webhook_cipher is not null
    else (v_bundle ? 'api_key') and (v_bundle ? 'hmac_secret')
      and (
        v_provider = 'sandbox'
        or (
          nullif(btrim(coalesce(v_config->>'integration_id', v_config->>'integration_ids', '')), '') is not null
          and nullif(btrim(coalesce(v_config->>'iframe_id', '')), '') is not null
        )
      )
  end;
  v_changed := v_row.id is null
    or not v_same_target
    or v_row.country_code is distinct from v_country
    or v_api_key is not null or v_hmac is not null or v_webhook is not null
    or v_config is distinct from v_row.public_config
    or v_methods is distinct from v_row.enabled_methods;
  v_status := case
    when not v_complete then 'disconnected'
    when v_changed then 'pending'
    else v_row.connection_status
  end;

  if v_row.id is null then
    select coalesce(max(priority), 0) + 1 into v_priority
    from public.company_payment_accounts
    where company_id = v_company_id;
    insert into public.company_payment_accounts (
      company_id, country_code, provider, mode, connection_status, enabled_methods, public_config,
      credentials_encrypted, webhook_secret_encrypted, has_api_key, has_hmac_secret, verified_currency, priority
    ) values (
      v_company_id, v_country, v_provider, v_mode, v_status, v_methods, v_config,
      v_cipher, v_webhook_cipher, v_bundle ? 'api_key', v_bundle ? 'hmac_secret', null, v_priority
    )
    returning * into v_row;
  else
    update public.company_payment_accounts
    set country_code = v_country,
        provider = v_provider,
        mode = v_mode,
        connection_status = v_status,
        enabled_methods = v_methods,
        public_config = v_config,
        credentials_encrypted = v_cipher,
        webhook_secret_encrypted = v_webhook_cipher,
        has_api_key = v_bundle ? 'api_key',
        has_hmac_secret = v_bundle ? 'hmac_secret',
        verified_currency = case when v_changed then null else verified_currency end,
        last_verified_at = case when v_status = 'verified' then last_verified_at else null end,
        last_error = case when v_status = 'failed' then last_error else null end,
        updated_at = now()
    where id = v_row.id
      and company_id = v_company_id
    returning * into v_row;
  end if;

  return internal.company_payment_account_view_row(v_row.id)
    || jsonb_build_object('accounts', internal.company_payment_accounts_view(v_company_id));
end;
$$;

create or replace function public.company_payment_account_disconnect(p_account_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'internal'
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.company_payment_accounts;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'settings.edit')
     and not internal.company_has_permission(v_company_id, 'restaurant.payments.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'company_payments_forbidden';
  end if;
  select * into v_row
  from public.company_payment_accounts
  where id = p_account_id and company_id = v_company_id
  for update;
  if v_row.id is null then
    raise exception 'merchant_account_not_found';
  end if;
  update public.company_payment_accounts
  set connection_status = 'disconnected',
      last_error = null,
      updated_at = now()
  where id = v_row.id;
  return internal.company_payment_account_view(v_company_id);
end;
$$;

create or replace function public.company_payment_account_set_priority(p_account_id uuid, p_priority integer)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'internal'
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.company_payment_accounts;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'settings.edit')
     and not internal.company_has_permission(v_company_id, 'restaurant.payments.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'company_payments_forbidden';
  end if;
  if p_priority is null or p_priority < 1 or p_priority > 1000 then
    raise exception 'invalid_provider_priority';
  end if;
  select * into v_row
  from public.company_payment_accounts
  where id = p_account_id and company_id = v_company_id
  for update;
  if v_row.id is null then
    raise exception 'merchant_account_not_found';
  end if;
  update public.company_payment_accounts
  set priority = p_priority,
      updated_at = now()
  where id = v_row.id;
  return internal.company_payment_account_view(v_company_id);
end;
$$;

drop function if exists public.company_payment_account_mark_verified(uuid, boolean, text, timestamptz);

create or replace function public.company_payment_account_mark_verified(
  p_company_id uuid,
  p_ok boolean,
  p_error text default null,
  p_expected_updated_at timestamptz default null,
  p_account_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'internal'
as $$
declare
  v_row public.company_payment_accounts;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'company_payments_forbidden';
  end if;
  if p_account_id is not null then
    select * into v_row
    from public.company_payment_accounts
    where id = p_account_id and company_id = p_company_id
    for update;
  else
    select * into v_row
    from public.company_payment_accounts
    where company_id = p_company_id
    order by priority, created_at, id
    limit 1
    for update;
  end if;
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
      verified_currency = case when p_ok then verified_currency else null end,
      updated_at = now()
  where id = v_row.id;
  if not p_ok and not exists (
    select 1 from public.company_payment_accounts
    where company_id = p_company_id and connection_status = 'verified'
  ) then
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
  return internal.company_payment_account_view_row(v_row.id);
end;
$$;

drop function if exists public.company_payment_account_store_verified_currency(uuid, text);

create or replace function public.company_payment_account_store_verified_currency(
  p_company_id uuid,
  p_currency text,
  p_account_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'internal'
as $$
declare
  v_currency text := internal.normalize_currency_code(p_currency);
  v_id uuid;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'company_payments_forbidden';
  end if;
  if v_currency is null then
    raise exception 'currency_unavailable';
  end if;
  if p_account_id is not null then
    update public.company_payment_accounts
    set verified_currency = v_currency
    where id = p_account_id and company_id = p_company_id
    returning id into v_id;
  else
    update public.company_payment_accounts
    set verified_currency = v_currency
    where id = (
      select id from public.company_payment_accounts
      where company_id = p_company_id
      order by priority, created_at, id
      limit 1
    )
    returning id into v_id;
  end if;
  if v_id is null then
    raise exception 'merchant_account_not_found';
  end if;
  return internal.company_payment_account_view_row(v_id);
end;
$$;

create or replace function internal.company_payment_credentials_payload(p_row public.company_payment_accounts)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'internal'
as $$
declare
  v_bundle jsonb := '{}'::jsonb;
begin
  if p_row.id is null then
    return null;
  end if;
  if p_row.credentials_encrypted is not null then
    v_bundle := public.whatsapp_decrypt_secret(p_row.credentials_encrypted)::jsonb;
  end if;
  return jsonb_build_object(
    'account_id', p_row.id,
    'company_id', p_row.company_id,
    'provider', p_row.provider,
    'mode', p_row.mode,
    'connection_status', p_row.connection_status,
    'enabled_methods', to_jsonb(p_row.enabled_methods),
    'public_config', p_row.public_config,
    'api_key', v_bundle->>'api_key',
    'hmac_secret', v_bundle->>'hmac_secret',
    'webhook_secret', nullif(public.whatsapp_decrypt_secret(p_row.webhook_secret_encrypted), ''),
    'updated_at', p_row.updated_at,
    'country_code', p_row.country_code,
    'verified_currency', p_row.verified_currency,
    'priority', p_row.priority,
    'company_country', internal.company_payment_company_country(p_row.company_id)
  );
end;
$$;

create or replace function public.company_payment_credentials_for_provider(p_company_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'internal'
as $$
declare
  v_row public.company_payment_accounts;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'company_payments_forbidden';
  end if;
  select * into v_row
  from public.company_payment_accounts
  where company_id = p_company_id
  order by
    case when connection_status = 'verified' then 0 else 1 end,
    priority,
    created_at,
    id
  limit 1;
  return internal.company_payment_credentials_payload(v_row);
end;
$$;

create or replace function public.company_payment_credentials_resolve(
  p_company_id uuid,
  p_account_id uuid default null,
  p_provider text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'internal'
as $$
declare
  v_row public.company_payment_accounts;
  v_count integer;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'company_payments_forbidden';
  end if;
  if p_account_id is not null then
    select * into v_row
    from public.company_payment_accounts
    where id = p_account_id and company_id = p_company_id;
  elsif nullif(btrim(coalesce(p_provider, '')), '') is not null then
    select count(*) into v_count
    from public.company_payment_accounts
    where company_id = p_company_id
      and provider = lower(btrim(p_provider));
    if v_count <> 1 then
      return null;
    end if;
    select * into v_row
    from public.company_payment_accounts
    where company_id = p_company_id
      and provider = lower(btrim(p_provider));
  else
    return public.company_payment_credentials_for_provider(p_company_id);
  end if;
  if v_row.id is null then
    return null;
  end if;
  if p_provider is not null and v_row.provider is distinct from lower(btrim(p_provider)) then
    return null;
  end if;
  return internal.company_payment_credentials_payload(v_row);
end;
$$;

create or replace function public.company_payment_credentials_list(p_company_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'internal'
as $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'company_payments_forbidden';
  end if;
  return coalesce((
    select jsonb_agg(internal.company_payment_credentials_payload(a) order by a.priority, a.created_at, a.id)
    from public.company_payment_accounts a
    where a.company_id = p_company_id
  ), '[]'::jsonb);
end;
$$;

create or replace function public.restaurant_payment_credentials_for_provider(p_company_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'internal'
as $$
declare
  v_row public.restaurant_merchant_payment_accounts;
  v_company public.company_payment_accounts;
  v_bundle jsonb := '{}'::jsonb;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'restaurant_payments_forbidden';
  end if;
  select a.* into v_row
  from public.restaurant_merchant_payment_accounts a
  left join public.company_payment_accounts c on c.id = a.id
  where a.company_id = p_company_id
  order by
    case when a.connection_status = 'verified' then 0 else 1 end,
    coalesce(c.priority, 100),
    a.created_at,
    a.id
  limit 1;
  if v_row.id is null then
    return null;
  end if;
  select * into v_company from public.company_payment_accounts where id = v_row.id;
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
    'updated_at', v_row.updated_at,
    'country_code', coalesce(v_company.country_code, 'EG'),
    'verified_currency', v_company.verified_currency,
    'priority', coalesce(v_company.priority, 100)
  );
end;
$$;

create or replace function public.restaurant_payment_credentials_resolve(
  p_company_id uuid,
  p_account_id uuid default null,
  p_provider text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'internal'
as $$
declare
  v_payload jsonb;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'restaurant_payments_forbidden';
  end if;
  v_payload := public.company_payment_credentials_resolve(p_company_id, p_account_id, p_provider);
  return v_payload;
end;
$$;

create or replace function public.restaurant_payment_credentials_list(p_company_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'internal'
as $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'restaurant_payments_forbidden';
  end if;
  return public.company_payment_credentials_list(p_company_id);
end;
$$;

drop function if exists public.restaurant_payment_account_mark_verified(uuid, boolean, text, timestamptz);

create or replace function public.restaurant_payment_account_mark_verified(
  p_company_id uuid,
  p_ok boolean,
  p_error text default null,
  p_expected_updated_at timestamptz default null,
  p_account_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'internal'
as $$
declare
  v_row public.restaurant_merchant_payment_accounts;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'restaurant_payments_forbidden';
  end if;
  if p_account_id is not null then
    select * into v_row
    from public.restaurant_merchant_payment_accounts
    where id = p_account_id and company_id = p_company_id
    for update;
  else
    select a.* into v_row
    from public.restaurant_merchant_payment_accounts a
    left join public.company_payment_accounts c on c.id = a.id
    where a.company_id = p_company_id
    order by coalesce(c.priority, 100), a.created_at, a.id
    limit 1
    for update of a;
  end if;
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

create or replace function internal.company_payment_company_country(p_company_id uuid)
returns text
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_currency text;
begin
  begin
    v_currency := public.resolve_company_operational_currency(p_company_id);
  exception
    when others then
      return null;
  end;
  return case v_currency
    when 'EGP' then 'EG'
    when 'SAR' then 'SA'
    when 'AED' then 'AE'
    when 'OMR' then 'OM'
    when 'PKR' then 'PK'
    else null
  end;
end;
$$;

create or replace function internal.company_payment_account_eligible(
  p_account public.company_payment_accounts,
  p_currency text,
  p_company_country text
)
returns boolean
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_capability public.company_payment_provider_capabilities;
  v_recorded text[];
begin
  if p_account.id is null
     or p_account.connection_status <> 'verified'
     or not ('card' = any (p_account.enabled_methods))
     or p_currency is null then
    return false;
  end if;

  select * into v_capability
  from public.company_payment_provider_capabilities
  where provider = p_account.provider
    and country_code = p_account.country_code;
  if v_capability.provider is null or v_capability.implemented is distinct from true then
    return false;
  end if;

  if p_account.provider = 'sandbox' then
    if p_account.mode <> 'test' then
      return false;
    end if;
    select coalesce(array_agg(upper(btrim(value))), '{}'::text[])
      into v_recorded
    from jsonb_array_elements_text(coalesce(p_account.public_config->'supported_currencies', '[]'::jsonb)) as value
    where upper(btrim(value)) ~ '^[A-Z]{3}$';
    if p_account.verified_currency is not null then
      v_recorded := array_append(v_recorded, btrim(p_account.verified_currency));
    end if;
    return cardinality(v_recorded) = 0 or p_currency = any (v_recorded);
  end if;

  if p_account.provider = 'paymob' then
    if p_account.country_code not in ('EG', 'SA', 'AE', 'OM') then
      return false;
    end if;
    if p_company_country is not null and p_account.country_code is distinct from p_company_country then
      return false;
    end if;
    if not (p_currency = any (v_capability.documented_currencies)) then
      return false;
    end if;
    if p_account.verified_currency is null or btrim(p_account.verified_currency) is distinct from p_currency then
      return false;
    end if;
    return p_account.mode in ('test', 'live');
  end if;

  if p_account.provider = 'stripe' then
    if p_account.mode not in ('test', 'live') then
      return false;
    end if;
    if p_account.verified_currency is null then
      return false;
    end if;
    -- Documented currencies are a catalog, not proof. Eligibility uses the verified account currency.
    return btrim(p_account.verified_currency) = p_currency;
  end if;

  return false;
end;
$$;

create or replace function public.company_payment_route(p_company_id uuid, p_currency text)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'internal'
as $$
declare
  v_account public.company_payment_accounts;
  v_currency text := internal.normalize_currency_code(p_currency);
  v_company_country text := internal.company_payment_company_country(p_company_id);
  v_unverified boolean := false;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'company_payments_forbidden';
  end if;
  if v_currency is null then
    return jsonb_build_object('eligible', false, 'reason', 'currency_unsupported');
  end if;

  for v_account in
    select *
    from public.company_payment_accounts
    where company_id = p_company_id
    order by priority, created_at, id
  loop
    if v_account.connection_status = 'verified' and v_account.verified_currency is null and v_account.provider in ('paymob', 'stripe') then
      v_unverified := true;
    end if;
    if internal.company_payment_account_eligible(v_account, v_currency, v_company_country) then
      return jsonb_build_object(
        'eligible', true,
        'provider', v_account.provider,
        'account_id', v_account.id,
        'currency', v_currency,
        'priority', v_account.priority,
        'merchant_country', v_account.country_code,
        'company_country', v_company_country,
        'mode', v_account.mode
      );
    end if;
  end loop;

  if v_unverified then
    return jsonb_build_object('eligible', false, 'reason', 'currency_unverified');
  end if;
  return jsonb_build_object('eligible', false, 'reason', 'currency_unsupported');
end;
$$;

drop function if exists public.company_payment_attempt_create(uuid, text, uuid, text, integer);

create or replace function public.company_payment_attempt_create(
  p_company_id uuid,
  p_module text,
  p_target_id uuid,
  p_idempotency_key text,
  p_expires_minutes integer default 30,
  p_account_id uuid default null
)
returns public.company_payment_attempts
language plpgsql
security definer
set search_path to 'public', 'internal'
as $$
declare
  v_account public.company_payment_accounts;
  v_row public.company_payment_attempts;
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_amount numeric(12,2);
  v_currency text;
  v_branch uuid;
  v_route jsonb;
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

  if p_module = 'products' then
    select o.total_amount, upper(btrim(o.currency))
      into v_amount, v_currency
    from public.sales_orders o
    where o.id = p_target_id and o.company_id = p_company_id and o.payment_method = 'online'
    for update;
  elsif p_module = 'reservations' then
    select round(coalesce(b.amount_cents, 0)::numeric / 100, 2), internal.normalize_currency_code(b.currency), b.branch_id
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

  if p_account_id is not null then
    select * into v_account
    from public.company_payment_accounts
    where id = p_account_id and company_id = p_company_id;
  else
    v_route := public.company_payment_route(p_company_id, v_currency);
    if coalesce((v_route->>'eligible')::boolean, false) then
      select * into v_account
      from public.company_payment_accounts
      where id = (v_route->>'account_id')::uuid and company_id = p_company_id;
    else
      raise exception 'currency_unsupported';
    end if;
  end if;
  if v_account.id is null or v_account.connection_status <> 'verified' then
    raise exception 'payment_unavailable';
  end if;
  if not internal.company_payment_account_eligible(
    v_account,
    v_currency,
    internal.company_payment_company_country(p_company_id)
  ) then
    raise exception 'currency_unsupported';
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

drop function if exists public.restaurant_payment_attempt_create(uuid, uuid, text, text, integer);

create or replace function public.restaurant_payment_attempt_create(
  p_company_id uuid,
  p_order_id uuid,
  p_idempotency_key text,
  p_currency text default null,
  p_expires_minutes integer default 30,
  p_account_id uuid default null
)
returns public.restaurant_payment_attempts
language plpgsql
security definer
set search_path to 'public', 'internal'
as $$
declare
  v_order public.restaurant_orders;
  v_account public.restaurant_merchant_payment_accounts;
  v_company public.company_payment_accounts;
  v_row public.restaurant_payment_attempts;
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_route jsonb;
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

  if p_account_id is not null then
    select * into v_account
    from public.restaurant_merchant_payment_accounts
    where id = p_account_id and company_id = p_company_id;
  else
    v_route := public.company_payment_route(p_company_id, btrim(v_order.currency));
    if coalesce((v_route->>'eligible')::boolean, false) then
      select * into v_account
      from public.restaurant_merchant_payment_accounts
      where id = (v_route->>'account_id')::uuid and company_id = p_company_id;
    else
      raise exception 'currency_unsupported';
    end if;
  end if;
  if v_account.id is null or v_account.connection_status <> 'verified' then
    raise exception 'payment_unavailable';
  end if;
  select * into v_company from public.company_payment_accounts where id = v_account.id;
  if v_company.id is not null and v_company.company_id is distinct from p_company_id then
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
set search_path to 'public'
as $$
declare
  v_attempt public.company_payment_attempts;
  v_event_id text := nullif(btrim(coalesce(p_provider_event_id, '')), '');
  v_reference text;
  v_became_paid boolean := false;
  v_became_failed boolean := false;
  v_became_refunded boolean := false;
  v_notify_status text;
  v_account_id uuid;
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

  begin
    v_account_id := nullif(p_payload->>'account_id', '')::uuid;
  exception
    when others then
      v_account_id := null;
  end;

  select * into v_attempt
  from public.company_payment_attempts a
  where a.company_id = p_company_id
    and a.provider = p_provider
    and (v_account_id is null or a.account_id = v_account_id)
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
      select order_number into v_reference from public.sales_orders where id = v_attempt.sales_order_id;
    else
      update public.scheduling_bookings set payment_status = 'paid', updated_at = now()
      where id = v_attempt.booking_id and company_id = p_company_id;
      v_reference := coalesce(v_attempt.booking_id::text, v_attempt.id::text);
    end if;
    v_became_paid := true;
  elsif p_status in ('failed', 'expired', 'cancelled') and v_attempt.status in ('pending', 'processing') then
    update public.company_payment_attempts
    set status = p_status, updated_at = now()
    where id = v_attempt.id;
    if v_attempt.module = 'products' then
      update public.sales_orders set payment_status = 'failed', updated_at = now()
      where id = v_attempt.sales_order_id and company_id = p_company_id and payment_status = 'pending';
      select order_number into v_reference from public.sales_orders where id = v_attempt.sales_order_id;
    else
      v_reference := coalesce(v_attempt.booking_id::text, v_attempt.id::text);
    end if;
    v_became_failed := true;
  elsif p_status in ('refunded', 'partially_refunded') and v_attempt.status in ('paid', 'partially_refunded') then
    update public.company_payment_attempts set status = p_status, updated_at = now() where id = v_attempt.id;
    if v_attempt.module = 'products' then
      update public.sales_orders set payment_status = 'refunded', updated_at = now()
      where id = v_attempt.sales_order_id and company_id = p_company_id;
      select order_number into v_reference from public.sales_orders where id = v_attempt.sales_order_id;
    else
      update public.scheduling_bookings set payment_status = 'refunded', updated_at = now()
      where id = v_attempt.booking_id and company_id = p_company_id;
      v_reference := coalesce(v_attempt.booking_id::text, v_attempt.id::text);
    end if;
    v_became_refunded := true;
  end if;

  v_notify_status := case
    when v_became_paid then 'paid'
    when v_became_failed then 'failed'
    when v_became_refunded then case when p_status = 'partially_refunded' then 'partially_refunded' else 'refunded' end
    else null
  end;
  if v_notify_status is not null then
    perform internal.notify_company_module_payment(
      p_company_id,
      v_attempt.module,
      v_reference,
      v_attempt.amount,
      v_attempt.currency,
      v_notify_status,
      'company-payment:' || v_attempt.id::text || ':' || v_notify_status
    );
  end if;

  return jsonb_build_object('applied', true, 'reason', 'applied', 'attempt_id', v_attempt.id, 'module', v_attempt.module, 'status', p_status);
end;
$$;

revoke all on function public.company_payment_account_save(text, text, text, text[], jsonb, text, text, text, uuid) from public, anon;
grant execute on function public.company_payment_account_save(text, text, text, text[], jsonb, text, text, text, uuid) to authenticated, service_role;
revoke all on function public.company_payment_account_disconnect(uuid) from public, anon;
grant execute on function public.company_payment_account_disconnect(uuid) to authenticated, service_role;
revoke all on function public.company_payment_account_set_priority(uuid, integer) from public, anon;
grant execute on function public.company_payment_account_set_priority(uuid, integer) to authenticated, service_role;
revoke all on function public.company_payment_account_mark_verified(uuid, boolean, text, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.company_payment_account_mark_verified(uuid, boolean, text, timestamptz, uuid) to service_role;
revoke all on function public.company_payment_account_store_verified_currency(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.company_payment_account_store_verified_currency(uuid, text, uuid) to service_role;
revoke all on function public.company_payment_credentials_for_provider(uuid) from public, anon, authenticated;
grant execute on function public.company_payment_credentials_for_provider(uuid) to service_role;
revoke all on function public.company_payment_credentials_resolve(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.company_payment_credentials_resolve(uuid, uuid, text) to service_role;
revoke all on function public.company_payment_credentials_list(uuid) from public, anon, authenticated;
grant execute on function public.company_payment_credentials_list(uuid) to service_role;
revoke all on function public.restaurant_payment_credentials_for_provider(uuid) from public, anon, authenticated;
grant execute on function public.restaurant_payment_credentials_for_provider(uuid) to service_role;
revoke all on function public.restaurant_payment_credentials_resolve(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.restaurant_payment_credentials_resolve(uuid, uuid, text) to service_role;
revoke all on function public.restaurant_payment_credentials_list(uuid) from public, anon, authenticated;
grant execute on function public.restaurant_payment_credentials_list(uuid) to service_role;
revoke all on function public.restaurant_payment_account_mark_verified(uuid, boolean, text, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.restaurant_payment_account_mark_verified(uuid, boolean, text, timestamptz, uuid) to service_role;
revoke all on function public.company_payment_route(uuid, text) from public, anon, authenticated;
grant execute on function public.company_payment_route(uuid, text) to service_role;
revoke all on function public.company_payment_attempt_create(uuid, text, uuid, text, integer, uuid) from public, anon, authenticated;
grant execute on function public.company_payment_attempt_create(uuid, text, uuid, text, integer, uuid) to service_role;
revoke all on function public.restaurant_payment_attempt_create(uuid, uuid, text, text, integer, uuid) from public, anon, authenticated;
grant execute on function public.restaurant_payment_attempt_create(uuid, uuid, text, text, integer, uuid) to service_role;
revoke all on function public.company_payment_apply_webhook(uuid, text, text, text, numeric, text, uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.company_payment_apply_webhook(uuid, text, text, text, numeric, text, uuid, text, text, jsonb) to service_role;
revoke all on function internal.company_payment_account_view_row(uuid) from public, anon, authenticated;
revoke all on function internal.company_payment_accounts_view(uuid) from public, anon, authenticated;
revoke all on function internal.company_payment_credentials_payload(public.company_payment_accounts) from public, anon, authenticated;
revoke all on function internal.company_payment_company_country(uuid) from public, anon, authenticated;
revoke all on function internal.company_payment_account_eligible(public.company_payment_accounts, text, text) from public, anon, authenticated;
