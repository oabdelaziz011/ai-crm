-- 627 - Country-based payment gateway catalog, routing preferences, and payment-link history.
-- Existing merchant accounts, encrypted credentials, attempts, prices, and currencies are preserved.
-- Local only. Do not apply to production without explicit approval.

alter table public.company_payment_provider_capabilities
  add column if not exists recommended boolean not null default false,
  add column if not exists sandbox_available boolean not null default false,
  add column if not exists api_region text,
  add column if not exists onboarding_requirements text,
  add column if not exists availability_reason text,
  add column if not exists display_name text;

create table if not exists public.company_payment_countries (
  country_code char(2) primary key check (country_code ~ '^[A-Z]{2}$'),
  name text not null,
  default_currency char(3) check (default_currency is null or default_currency ~ '^[A-Z]{3}$'),
  recommended_provider text
);

insert into public.company_payment_countries (country_code, name, default_currency, recommended_provider) values
  ('EG', 'Egypt', 'EGP', 'paymob'),
  ('SA', 'Saudi Arabia', 'SAR', 'paymob'),
  ('AE', 'United Arab Emirates', 'AED', 'paymob'),
  ('OM', 'Oman', 'OMR', 'paymob'),
  ('PK', 'Pakistan', 'PKR', null),
  ('US', 'United States', 'USD', 'stripe'),
  ('GB', 'United Kingdom', 'GBP', 'stripe'),
  ('DE', 'Germany', 'EUR', 'stripe'),
  ('FR', 'France', 'EUR', 'stripe')
on conflict (country_code) do update
set name = excluded.name,
    default_currency = excluded.default_currency,
    recommended_provider = excluded.recommended_provider;

-- Stripe merchant accounts are available only where Stripe lists the business country.
-- Egypt, Saudi Arabia, Oman, and Pakistan are not on that list.
update public.company_payment_provider_countries
set implemented = false
where provider = 'stripe'
  and country_code in ('EG', 'SA', 'OM', 'PK');

update public.company_payment_provider_capabilities
set implemented = false,
    recommended = false,
    availability_reason = 'Stripe does not currently offer merchant accounts for businesses registered in this country.'
where provider = 'stripe'
  and country_code in ('EG', 'SA', 'OM', 'PK');

-- Paymob documentation lists Egypt, Saudi Arabia, the UAE, and Oman.
update public.company_payment_provider_countries
set implemented = false
where provider = 'paymob'
  and country_code = 'PK';

update public.company_payment_provider_capabilities
set implemented = false,
    recommended = false,
    documented_currencies = '{}'::text[],
    availability_reason = 'Paymob documentation no longer lists Pakistan as a supported merchant region.'
where provider = 'paymob'
  and country_code = 'PK';

update public.company_payment_provider_capabilities
set recommended = true,
    sandbox_available = true,
    api_region = case country_code
      when 'EG' then 'egypt'
      when 'SA' then 'ksa'
      when 'AE' then 'uae'
      when 'OM' then 'oman'
      else country_code
    end,
    display_name = case country_code
      when 'EG' then 'Paymob Egypt'
      when 'SA' then 'Paymob KSA'
      when 'AE' then 'Paymob UAE'
      when 'OM' then 'Paymob Oman'
      else 'Paymob'
    end,
    onboarding_requirements = 'Paymob merchant account, dashboard access, API key, HMAC secret, integration ID, iframe ID, and completed business verification.',
    availability_reason = null
where provider = 'paymob'
  and country_code in ('EG', 'SA', 'AE', 'OM');

update public.company_payment_provider_capabilities
set recommended = country_code in ('US', 'GB', 'DE', 'FR'),
    sandbox_available = true,
    api_region = 'global',
    display_name = 'Stripe',
    onboarding_requirements = 'Stripe account in a supported business country, secret key, and webhook signing secret.',
    availability_reason = null
where provider = 'stripe'
  and country_code in ('AE', 'US', 'GB', 'DE', 'FR');

update public.company_payment_provider_capabilities
set recommended = false,
    sandbox_available = true,
    api_region = 'local',
    display_name = 'Sandbox',
    onboarding_requirements = 'Local test webhook secret only.',
    availability_reason = 'Sandbox is for local testing and is not a production gateway.'
where provider = 'sandbox';

update public.company_payment_provider_capabilities
set recommended = false,
    sandbox_available = false,
    display_name = initcap(replace(provider, '_', '.')),
    availability_reason = coalesce(availability_reason, 'This provider is listed for the country and is not available to connect yet.')
where provider in ('adyen', 'checkout_com');

create table if not exists public.company_payment_routing_settings (
  company_id uuid primary key references public.companies(id) on delete cascade,
  business_country char(2) check (business_country is null or business_country ~ '^[A-Z]{2}$'),
  default_provider text check (default_provider is null or default_provider in ('paymob', 'sandbox', 'stripe')),
  automatic_fallback boolean not null default true,
  enabled_providers text[] not null default '{}'::text[],
  link_expiry_minutes integer not null default 30 check (link_expiry_minutes >= 5 and link_expiry_minutes <= 1440),
  updated_at timestamptz not null default now()
);

comment on table public.company_payment_routing_settings is
  'Company payment country and routing preferences. Empty enabled_providers means every connected provider may be used.';

alter table public.company_payment_routing_settings enable row level security;

drop policy if exists company_payment_routing_settings_select on public.company_payment_routing_settings;
create policy company_payment_routing_settings_select
  on public.company_payment_routing_settings
  for select
  to authenticated
  using (
    internal.super_admin_cross_company()
    or company_id = internal.current_company_id()
  );

revoke all on table public.company_payment_routing_settings from public, anon;
grant select on table public.company_payment_routing_settings to authenticated, service_role;

insert into public.company_payment_routing_settings (company_id, business_country)
select c.id,
       (
         select upper(btrim(b.country))
         from public.branches b
         where b.company_id = c.id
           and b.deleted_at is null
           and upper(btrim(coalesce(b.country, ''))) ~ '^[A-Z]{2}$'
         order by b.is_primary desc, b.created_at, b.id
         limit 1
       )
from public.companies c
on conflict (company_id) do nothing;

create or replace function internal.company_payment_normalize_country(p_country text)
returns text
language sql
immutable
as $$
  select case upper(btrim(coalesce(p_country, '')))
    when 'EGYPT' then 'EG'
    when 'SAUDI ARABIA' then 'SA'
    when 'UNITED ARAB EMIRATES' then 'AE'
    when 'UAE' then 'AE'
    when 'OMAN' then 'OM'
    when 'PAKISTAN' then 'PK'
    when 'UNITED STATES' then 'US'
    when 'UNITED KINGDOM' then 'GB'
    when 'GERMANY' then 'DE'
    when 'FRANCE' then 'FR'
    else case when upper(btrim(coalesce(p_country, ''))) ~ '^[A-Z]{2}$' then upper(btrim(p_country)) else null end
  end;
$$;

create or replace function internal.company_payment_company_country(p_company_id uuid)
returns text
language plpgsql
stable
security definer
set search_path to 'public', 'internal'
as $$
declare
  v_country text;
  v_currency text;
begin
  select business_country into v_country
  from public.company_payment_routing_settings
  where company_id = p_company_id;
  if v_country is not null then
    return v_country;
  end if;

  select internal.company_payment_normalize_country(b.country) into v_country
  from public.branches b
  where b.company_id = p_company_id
    and b.deleted_at is null
    and internal.company_payment_normalize_country(b.country) is not null
  order by b.is_primary desc, b.created_at, b.id
  limit 1;
  if v_country is not null then
    return v_country;
  end if;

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

create or replace function public.company_payment_providers_for_country(p_country_code text)
returns jsonb
language sql
stable
security definer
set search_path = public, internal
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'provider', c.provider,
    'implemented', c.implemented,
    'recommended', coalesce(cap.recommended, false),
    'documented_currencies', to_jsonb(coalesce(cap.documented_currencies, '{}'::text[])),
    'methods', to_jsonb(coalesce(cap.methods, '{card}'::text[])),
    'sandbox_available', coalesce(cap.sandbox_available, false),
    'api_region', cap.api_region,
    'api_host', cap.api_host,
    'display_name', coalesce(cap.display_name, c.provider),
    'onboarding_requirements', cap.onboarding_requirements,
    'availability_reason', cap.availability_reason
  ) order by coalesce(cap.recommended, false) desc, c.implemented desc, c.provider), '[]'::jsonb)
  from public.company_payment_provider_countries c
  left join public.company_payment_provider_capabilities cap
    on cap.provider = c.provider and cap.country_code = c.country_code
  where c.country_code = internal.company_payment_normalize_country(p_country_code);
$$;

create or replace function public.company_payment_recommend_for_country(p_country text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_country text := internal.company_payment_normalize_country(p_country);
  v_meta public.company_payment_countries;
begin
  if v_country is null then
    return jsonb_build_object(
      'country_code', null,
      'recommended_provider', null,
      'providers', '[]'::jsonb,
      'reason', 'invalid_country'
    );
  end if;
  select * into v_meta from public.company_payment_countries where country_code = v_country;
  return jsonb_build_object(
    'country_code', v_country,
    'country_name', v_meta.name,
    'default_currency', v_meta.default_currency,
    'recommended_provider', v_meta.recommended_provider,
    'providers', public.company_payment_providers_for_country(v_country)
  );
end;
$$;

create or replace function public.company_payment_routing_settings_get()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.company_payment_routing_settings;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'settings.edit')
     and not internal.company_has_permission(v_company_id, 'restaurant.payments.view')
     and not internal.company_has_permission(v_company_id, 'restaurant.payments.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'company_payments_forbidden';
  end if;
  select * into v_row from public.company_payment_routing_settings where company_id = v_company_id;
  return jsonb_build_object(
    'business_country', coalesce(v_row.business_country, internal.company_payment_company_country(v_company_id)),
    'default_provider', v_row.default_provider,
    'automatic_fallback', coalesce(v_row.automatic_fallback, true),
    'enabled_providers', to_jsonb(coalesce(v_row.enabled_providers, '{}'::text[])),
    'link_expiry_minutes', coalesce(v_row.link_expiry_minutes, 30)
  );
end;
$$;

create or replace function public.company_payment_routing_settings_save(
  p_business_country text,
  p_default_provider text default null,
  p_automatic_fallback boolean default true,
  p_enabled_providers text[] default null,
  p_link_expiry_minutes integer default 30
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_country text := internal.company_payment_normalize_country(p_business_country);
  v_provider text := nullif(lower(btrim(coalesce(p_default_provider, ''))), '');
  v_enabled text[] := coalesce(p_enabled_providers, '{}'::text[]);
  v_expiry integer := least(greatest(coalesce(p_link_expiry_minutes, 30), 5), 1440);
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'settings.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'company_payments_forbidden';
  end if;
  if v_country is null then
    raise exception 'invalid_country';
  end if;
  if v_provider is not null and v_provider not in ('paymob', 'sandbox', 'stripe') then
    raise exception 'invalid_provider';
  end if;
  if not (v_enabled <@ array['paymob', 'sandbox', 'stripe']::text[]) then
    raise exception 'invalid_provider';
  end if;

  insert into public.company_payment_routing_settings (
    company_id, business_country, default_provider, automatic_fallback, enabled_providers, link_expiry_minutes, updated_at
  ) values (
    v_company_id, v_country, v_provider, coalesce(p_automatic_fallback, true), v_enabled, v_expiry, now()
  )
  on conflict (company_id) do update
  set business_country = excluded.business_country,
      default_provider = excluded.default_provider,
      automatic_fallback = excluded.automatic_fallback,
      enabled_providers = excluded.enabled_providers,
      link_expiry_minutes = excluded.link_expiry_minutes,
      updated_at = now();

  return public.company_payment_routing_settings_get();
end;
$$;

create or replace function public.company_payment_routing_settings_for_company(p_company_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_row public.company_payment_routing_settings;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'company_payments_forbidden';
  end if;
  select * into v_row from public.company_payment_routing_settings where company_id = p_company_id;
  return jsonb_build_object(
    'business_country', coalesce(v_row.business_country, internal.company_payment_company_country(p_company_id)),
    'default_provider', v_row.default_provider,
    'automatic_fallback', coalesce(v_row.automatic_fallback, true),
    'enabled_providers', to_jsonb(coalesce(v_row.enabled_providers, '{}'::text[])),
    'link_expiry_minutes', coalesce(v_row.link_expiry_minutes, 30)
  );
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
  v_settings public.company_payment_routing_settings;
  v_unverified boolean := false;
  v_default public.company_payment_accounts;
  v_fallback public.company_payment_accounts;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'company_payments_forbidden';
  end if;
  if v_currency is null then
    return jsonb_build_object('eligible', false, 'reason', 'currency_unsupported');
  end if;

  select * into v_settings from public.company_payment_routing_settings where company_id = p_company_id;

  for v_account in
    select *
    from public.company_payment_accounts
    where company_id = p_company_id
      and (
        v_settings.company_id is null
        or cardinality(coalesce(v_settings.enabled_providers, '{}'::text[])) = 0
        or provider = any (v_settings.enabled_providers)
      )
    order by priority, created_at, id
  loop
    if v_account.connection_status = 'verified' and v_account.verified_currency is null and v_account.provider in ('paymob', 'stripe') then
      v_unverified := true;
    end if;
    if not internal.company_payment_account_eligible(v_account, v_currency, v_company_country) then
      continue;
    end if;
    if v_settings.default_provider is not null and v_account.provider = v_settings.default_provider and v_default.id is null then
      v_default := v_account;
    elsif v_fallback.id is null then
      v_fallback := v_account;
    end if;
  end loop;

  if v_default.id is not null then
    v_account := v_default;
  elsif v_settings.default_provider is not null and coalesce(v_settings.automatic_fallback, true) is not true then
    return jsonb_build_object('eligible', false, 'reason', 'default_provider_unavailable');
  elsif v_fallback.id is not null then
    v_account := v_fallback;
  else
    v_account := null;
  end if;

  if v_account.id is not null then
    return jsonb_build_object(
      'eligible', true,
      'provider', v_account.provider,
      'account_id', v_account.id,
      'currency', v_currency,
      'priority', v_account.priority,
      'merchant_country', v_account.country_code,
      'company_country', v_company_country,
      'mode', v_account.mode,
      'fallback_used', v_settings.default_provider is not null and v_account.provider is distinct from v_settings.default_provider
    );
  end if;
  if not exists (
    select 1 from public.company_payment_accounts
    where company_id = p_company_id and connection_status = 'verified'
  ) then
    return jsonb_build_object('eligible', false, 'reason', 'payment_unavailable');
  end if;
  if v_unverified then
    return jsonb_build_object('eligible', false, 'reason', 'currency_unverified');
  end if;
  return jsonb_build_object('eligible', false, 'reason', 'currency_unsupported');
end;
$$;

create or replace function public.company_payment_links_list()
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
  if not internal.company_has_permission(v_company_id, 'settings.edit')
     and not internal.company_has_permission(v_company_id, 'restaurant.payments.view')
     and not internal.company_has_permission(v_company_id, 'restaurant.payments.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'company_payments_forbidden';
  end if;

  return coalesce((
    select jsonb_agg(link order by created_at desc)
    from (
      select jsonb_build_object(
        'id', a.id,
        'module', 'restaurant',
        'order_id', a.order_id,
        'customer', nullif(btrim(coalesce(o.guest_contact->>'name', '')), ''),
        'amount', a.amount,
        'currency', btrim(a.currency),
        'provider', a.provider,
        'account_id', a.account_id,
        'checkout_url', a.checkout_url,
        'created_at', a.created_at,
        'expires_at', a.expires_at,
        'status', case
          when a.status in ('pending', 'processing') and a.expires_at <= now() then 'expired'
          when a.status = 'processing' then 'pending'
          when a.status = 'partially_refunded' then 'refunded'
          else a.status
        end,
        'provider_order_ref', a.provider_order_ref,
        'provider_txn_ref', a.provider_txn_ref
      ) as link,
      a.created_at
      from public.restaurant_payment_attempts a
      join public.restaurant_orders o on o.id = a.order_id and o.company_id = a.company_id
      where a.company_id = v_company_id

      union all

      select jsonb_build_object(
        'id', a.id,
        'module', a.module,
        'order_id', coalesce(a.sales_order_id, a.booking_id),
        'customer', case
          when a.module = 'products' then nullif(btrim(coalesce(so.customer_name, '')), '')
          else nullif(btrim(coalesce(cu.name, '')), '')
        end,
        'amount', a.amount,
        'currency', btrim(a.currency),
        'provider', a.provider,
        'account_id', a.account_id,
        'checkout_url', a.checkout_url,
        'created_at', a.created_at,
        'expires_at', a.expires_at,
        'status', case
          when a.status in ('pending', 'processing') and a.expires_at <= now() then 'expired'
          when a.status = 'processing' then 'pending'
          when a.status = 'partially_refunded' then 'refunded'
          else a.status
        end,
        'provider_order_ref', a.provider_order_ref,
        'provider_txn_ref', a.provider_txn_ref
      ) as link,
      a.created_at
      from public.company_payment_attempts a
      left join public.sales_orders so
        on so.id = a.sales_order_id and so.company_id = a.company_id
      left join public.scheduling_bookings bk
        on bk.id = a.booking_id and bk.company_id = a.company_id
      left join public.customers cu
        on cu.id = bk.customer_id and cu.company_id = a.company_id
      where a.company_id = v_company_id
    ) links
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.company_payment_recommend_for_country(text) from public;
revoke all on function public.company_payment_routing_settings_get() from public, anon;
revoke all on function public.company_payment_routing_settings_save(text, text, boolean, text[], integer) from public, anon;
revoke all on function public.company_payment_routing_settings_for_company(uuid) from public, anon, authenticated;
revoke all on function public.company_payment_links_list() from public, anon;
grant execute on function public.company_payment_recommend_for_country(text) to anon, authenticated, service_role;
grant execute on function public.company_payment_routing_settings_get() to authenticated, service_role;
grant execute on function public.company_payment_routing_settings_save(text, text, boolean, text[], integer) to authenticated, service_role;
grant execute on function public.company_payment_routing_settings_for_company(uuid) to service_role;
grant execute on function public.company_payment_links_list() to authenticated, service_role;
grant execute on function public.company_payment_providers_for_country(text) to anon, authenticated, service_role;
grant execute on function public.company_payment_route(uuid, text) to service_role;

create or replace function internal.company_payment_sync_business_country()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_country text := internal.company_payment_normalize_country(new.country);
begin
  if v_country is null or new.deleted_at is not null then
    return new;
  end if;
  insert into public.company_payment_routing_settings (company_id, business_country)
  values (new.company_id, v_country)
  on conflict (company_id) do update
  set business_country = coalesce(public.company_payment_routing_settings.business_country, excluded.business_country),
      updated_at = now()
  where public.company_payment_routing_settings.business_country is null;
  return new;
end;
$$;

drop trigger if exists company_payment_sync_business_country on public.branches;
create trigger company_payment_sync_business_country
after insert or update of country, deleted_at, is_primary
on public.branches
for each row
execute function internal.company_payment_sync_business_country();
