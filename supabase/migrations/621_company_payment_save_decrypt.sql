-- 616 — Company payment save must keep stored credentials for the signed-in admin.
-- whatsapp_decrypt_secret rejects authenticated callers, so saving with empty
-- secret fields failed with Forbidden even after the permission check passed.
-- Decrypt inside this security-definer function the same way restaurant save does.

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

revoke all on function public.company_payment_account_save(text, text, text, text[], jsonb, text, text, text) from public, anon;
grant execute on function public.company_payment_account_save(text, text, text, text[], jsonb, text, text, text) to authenticated, service_role;
