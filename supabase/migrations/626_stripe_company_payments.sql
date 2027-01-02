-- 621 — Stripe becomes an implemented company payment provider in test mode.
-- Checkout uses the Stripe account currency and never converts amounts.

insert into public.company_payment_provider_countries (country_code, provider, implemented) values
  ('EG', 'stripe', true),
  ('SA', 'stripe', true),
  ('AE', 'stripe', true),
  ('PK', 'stripe', true),
  ('OM', 'stripe', true),
  ('US', 'stripe', true),
  ('GB', 'stripe', true),
  ('DE', 'stripe', true),
  ('FR', 'stripe', true)
on conflict (country_code, provider) do update
set implemented = true;

insert into public.company_payment_provider_capabilities (
  provider, country_code, documented_currencies, methods, implemented, api_host
) values
  ('stripe', 'EG', '{EGP,USD,SAR,AED,EUR,GBP}', '{card}', true, 'https://api.stripe.com/v1'),
  ('stripe', 'SA', '{EGP,USD,SAR,AED,EUR,GBP}', '{card}', true, 'https://api.stripe.com/v1'),
  ('stripe', 'AE', '{EGP,USD,SAR,AED,EUR,GBP}', '{card}', true, 'https://api.stripe.com/v1'),
  ('stripe', 'PK', '{EGP,USD,SAR,AED,EUR,GBP}', '{card}', true, 'https://api.stripe.com/v1'),
  ('stripe', 'OM', '{EGP,USD,SAR,AED,EUR,GBP}', '{card}', true, 'https://api.stripe.com/v1'),
  ('stripe', 'US', '{EGP,USD,SAR,AED,EUR,GBP}', '{card}', true, 'https://api.stripe.com/v1'),
  ('stripe', 'GB', '{EGP,USD,SAR,AED,EUR,GBP}', '{card}', true, 'https://api.stripe.com/v1'),
  ('stripe', 'DE', '{EGP,USD,SAR,AED,EUR,GBP}', '{card}', true, 'https://api.stripe.com/v1'),
  ('stripe', 'FR', '{EGP,USD,SAR,AED,EUR,GBP}', '{card}', true, 'https://api.stripe.com/v1')
on conflict (provider, country_code) do update
set documented_currencies = excluded.documented_currencies,
    methods = excluded.methods,
    implemented = excluded.implemented,
    api_host = excluded.api_host;

alter table public.restaurant_merchant_payment_accounts
  drop constraint if exists restaurant_merchant_payment_accounts_provider_check;
alter table public.restaurant_merchant_payment_accounts
  add constraint restaurant_merchant_payment_accounts_provider_check
  check (provider in ('paymob', 'sandbox', 'stripe'));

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
  if v_provider = 'stripe' and v_mode <> 'test' then
    raise exception 'stripe_live_not_allowed';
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
    return jsonb_build_object('eligible', true, 'provider', v_account.provider, 'currency', v_currency);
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
    return jsonb_build_object('eligible', true, 'provider', v_account.provider, 'currency', v_currency);
  end if;

  if v_account.provider = 'stripe' then
    if v_account.mode <> 'test' then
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
    return jsonb_build_object('eligible', true, 'provider', v_account.provider, 'currency', v_currency);
  end if;

  return jsonb_build_object('eligible', false, 'reason', 'currency_unsupported');
end;
$$;

revoke all on function public.company_payment_account_save(text, text, text, text[], jsonb, text, text, text) from public, anon;
grant execute on function public.company_payment_account_save(text, text, text, text[], jsonb, text, text, text) to authenticated, service_role;
revoke all on function public.company_payment_route(uuid, text) from public, anon, authenticated;
grant execute on function public.company_payment_route(uuid, text) to service_role;
