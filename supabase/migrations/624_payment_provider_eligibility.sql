-- 619 — Provider capability metadata and currency eligibility.
-- One company connection stays. Online checkout is allowed only when the
-- connected verified provider supports the snapshotted transaction currency.
-- Amounts are never converted. Local only. Do not apply to production without approval.

create table if not exists public.company_payment_provider_capabilities (
  provider text not null check (provider in ('paymob', 'sandbox', 'stripe', 'adyen', 'checkout_com')),
  country_code char(2) not null check (country_code ~ '^[A-Z]{2}$'),
  documented_currencies text[] not null default '{}'::text[],
  methods text[] not null default '{card}'::text[],
  implemented boolean not null default false,
  api_host text,
  primary key (provider, country_code),
  constraint company_payment_provider_capabilities_currencies check (
    documented_currencies <@ array['EGP', 'SAR', 'AED', 'OMR', 'USD', 'EUR', 'GBP']::text[]
    or provider = 'sandbox'
  )
);

comment on table public.company_payment_provider_capabilities is
  'Documented provider capabilities. Paymob currencies are the official card-region currencies, not an inference from every connected country.';

insert into public.company_payment_provider_capabilities (
  provider, country_code, documented_currencies, methods, implemented, api_host
) values
  ('paymob', 'EG', '{EGP}', '{card}', true, 'https://accept.paymob.com/api'),
  ('paymob', 'SA', '{SAR}', '{card}', true, 'https://ksa.paymob.com/api'),
  ('paymob', 'AE', '{AED}', '{card}', true, 'https://uae.paymob.com/api'),
  ('paymob', 'OM', '{OMR}', '{card}', true, 'https://oman.paymob.com/api'),
  -- Pakistan is listed for Paymob, but official cards-region docs do not verify PKR.
  ('paymob', 'PK', '{}', '{card}', true, 'https://accept.paymob.com/api'),
  ('sandbox', 'EG', '{EGP,USD,SAR,AED,EUR,GBP}', '{card}', true, null),
  ('sandbox', 'SA', '{EGP,USD,SAR,AED,EUR,GBP}', '{card}', true, null),
  ('sandbox', 'AE', '{EGP,USD,SAR,AED,EUR,GBP}', '{card}', true, null),
  ('sandbox', 'PK', '{EGP,USD,SAR,AED,EUR,GBP}', '{card}', true, null),
  ('sandbox', 'OM', '{EGP,USD,SAR,AED,EUR,GBP}', '{card}', true, null),
  ('sandbox', 'US', '{EGP,USD,SAR,AED,EUR,GBP}', '{card}', true, null),
  ('sandbox', 'GB', '{EGP,USD,SAR,AED,EUR,GBP}', '{card}', true, null),
  ('sandbox', 'DE', '{EGP,USD,SAR,AED,EUR,GBP}', '{card}', true, null),
  ('sandbox', 'FR', '{EGP,USD,SAR,AED,EUR,GBP}', '{card}', true, null),
  ('stripe', 'US', '{}', '{card}', false, null),
  ('stripe', 'GB', '{}', '{card}', false, null),
  ('stripe', 'DE', '{}', '{card}', false, null),
  ('stripe', 'FR', '{}', '{card}', false, null),
  ('adyen', 'GB', '{}', '{card}', false, null),
  ('adyen', 'DE', '{}', '{card}', false, null),
  ('adyen', 'FR', '{}', '{card}', false, null),
  ('checkout_com', 'AE', '{}', '{card}', false, null)
on conflict (provider, country_code) do update
set documented_currencies = excluded.documented_currencies,
    methods = excluded.methods,
    implemented = excluded.implemented,
    api_host = excluded.api_host;

alter table public.company_payment_accounts
  add column if not exists verified_currency char(3)
    check (verified_currency is null or verified_currency ~ '^[A-Z]{3}$');

alter table public.company_payment_accounts
  add column if not exists preferred_provider text
    check (preferred_provider is null or preferred_provider in ('paymob', 'sandbox', 'stripe', 'adyen', 'checkout_com'));

comment on column public.company_payment_accounts.verified_currency is
  'Integration currency confirmed after a successful provider lookup. Checkout uses this value and never converts amounts.';
comment on column public.company_payment_accounts.preferred_provider is
  'Company preference used only when more than one implemented provider is connected.';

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
        'updated_at', a.updated_at,
        'verified_currency', a.verified_currency,
        'preferred_provider', a.preferred_provider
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
    'implemented', c.implemented,
    'documented_currencies', to_jsonb(coalesce(cap.documented_currencies, '{}'::text[])),
    'methods', to_jsonb(coalesce(cap.methods, '{card}'::text[]))
  ) order by c.implemented desc, c.provider), '[]'::jsonb)
  from public.company_payment_provider_countries c
  left join public.company_payment_provider_capabilities cap
    on cap.provider = c.provider and cap.country_code = c.country_code
  where c.country_code = upper(btrim(coalesce(p_country_code, '')));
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
    credentials_encrypted, webhook_secret_encrypted, has_api_key, has_hmac_secret, verified_currency
  ) values (
    v_company_id, v_country, v_provider, v_mode, v_status, v_methods, v_config,
    v_cipher, v_webhook_cipher, v_bundle ? 'api_key', v_bundle ? 'hmac_secret', null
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
      verified_currency = case when v_changed then null else public.company_payment_accounts.verified_currency end,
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
      verified_currency = case when p_ok then verified_currency else null end,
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

create or replace function public.company_payment_account_store_verified_currency(
  p_company_id uuid,
  p_currency text
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_currency text := internal.normalize_currency_code(p_currency);
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'company_payments_forbidden';
  end if;
  if v_currency is null then
    raise exception 'currency_unavailable';
  end if;
  update public.company_payment_accounts
  set verified_currency = v_currency
  where company_id = p_company_id;
  if not found then
    raise exception 'merchant_account_not_found';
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
    'updated_at', v_row.updated_at,
    'country_code', v_row.country_code,
    'verified_currency', v_row.verified_currency
  );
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
  v_company public.company_payment_accounts;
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
  select * into v_company
  from public.company_payment_accounts
  where company_id = p_company_id;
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
    'verified_currency', v_company.verified_currency
  );
end;
$$;

create or replace function public.company_payment_route(
  p_company_id uuid,
  p_currency text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_account public.company_payment_accounts;
  v_capability public.company_payment_provider_capabilities;
  v_currency text := internal.normalize_currency_code(p_currency);
  v_recorded text[];
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'company_payments_forbidden';
  end if;
  if v_currency is null then
    return jsonb_build_object('eligible', false, 'reason', 'currency_unsupported');
  end if;

  select * into v_account
  from public.company_payment_accounts
  where company_id = p_company_id;
  if v_account.id is null
     or v_account.connection_status <> 'verified'
     or not ('card' = any (v_account.enabled_methods)) then
    return jsonb_build_object('eligible', false, 'reason', 'currency_unsupported');
  end if;

  select * into v_capability
  from public.company_payment_provider_capabilities
  where provider = v_account.provider
    and country_code = v_account.country_code;
  if v_capability.provider is null or v_capability.implemented is distinct from true then
    return jsonb_build_object('eligible', false, 'reason', 'currency_unsupported');
  end if;

  if v_account.provider = 'sandbox' then
    if v_account.mode <> 'test' then
      return jsonb_build_object('eligible', false, 'reason', 'currency_unsupported');
    end if;
    select coalesce(array_agg(upper(btrim(value))), '{}'::text[])
      into v_recorded
    from jsonb_array_elements_text(coalesce(v_account.public_config->'supported_currencies', '[]'::jsonb)) as value
    where upper(btrim(value)) ~ '^[A-Z]{3}$';
    if v_account.verified_currency is not null then
      v_recorded := array_append(v_recorded, btrim(v_account.verified_currency));
    end if;
    if cardinality(v_recorded) > 0 and not (v_currency = any (v_recorded)) then
      return jsonb_build_object('eligible', false, 'reason', 'currency_unsupported');
    end if;
    return jsonb_build_object(
      'eligible', true,
      'provider', v_account.provider,
      'currency', v_currency
    );
  end if;

  if v_account.provider = 'paymob' then
    if v_account.country_code not in ('EG', 'SA', 'AE', 'OM') then
      return jsonb_build_object('eligible', false, 'reason', 'currency_unsupported');
    end if;
    if not (v_currency = any (v_capability.documented_currencies)) then
      return jsonb_build_object('eligible', false, 'reason', 'currency_unsupported');
    end if;
    if v_account.verified_currency is null then
      return jsonb_build_object('eligible', false, 'reason', 'currency_unverified');
    end if;
    if btrim(v_account.verified_currency) is distinct from v_currency then
      return jsonb_build_object('eligible', false, 'reason', 'currency_unsupported');
    end if;
    return jsonb_build_object(
      'eligible', true,
      'provider', v_account.provider,
      'currency', v_currency
    );
  end if;

  return jsonb_build_object('eligible', false, 'reason', 'currency_unsupported');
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
  v_currency text;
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
  v_currency := internal.normalize_currency_code(v_booking.currency);
  if v_currency is null then
    raise exception 'currency_unavailable';
  end if;
  return jsonb_build_object(
    'companyId', v_company_id,
    'bookingId', v_booking.id,
    'amount', round(coalesce(v_booking.amount_cents, 0)::numeric / 100, 2),
    'currency', v_currency,
    'paymentStatus', v_booking.payment_status
  );
end;
$$;

revoke all on table public.company_payment_provider_capabilities from public, anon, authenticated;
grant select on table public.company_payment_provider_capabilities to service_role;

revoke all on function public.company_payment_account_store_verified_currency(uuid, text) from public, anon, authenticated;
revoke all on function public.company_payment_route(uuid, text) from public, anon, authenticated;
grant execute on function public.company_payment_account_store_verified_currency(uuid, text) to service_role;
grant execute on function public.company_payment_route(uuid, text) to service_role;

revoke all on function public.company_payment_credentials_for_provider(uuid) from public, anon, authenticated;
grant execute on function public.company_payment_credentials_for_provider(uuid) to service_role;
revoke all on function public.restaurant_payment_credentials_for_provider(uuid) from public, anon, authenticated;
grant execute on function public.restaurant_payment_credentials_for_provider(uuid) to service_role;
revoke all on function public.company_payment_account_mark_verified(uuid, boolean, text, timestamptz) from public, anon, authenticated;
grant execute on function public.company_payment_account_mark_verified(uuid, boolean, text, timestamptz) to service_role;
revoke all on function public.website_public_booking_payment_target(text, uuid, text) from public;
grant execute on function public.website_public_booking_payment_target(text, uuid, text) to anon, authenticated, service_role;
