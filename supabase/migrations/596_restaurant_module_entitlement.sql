-- =============================================================================
-- 596 — Keep the restaurants entitlement aligned with an enabled restaurant module
-- =============================================================================
-- restaurant_module_enabled and menu import require is_feature_enabled(..., 'restaurants').
-- Saving restaurant settings as enabled did not create that commercial grant, so
-- menu upload failed with feature_not_entitled:restaurants and driver save failed
-- with module_disabled. Enabling the module now creates the grant unless an
-- active disabled override already exists. Explicit disables stay in force.
-- =============================================================================

create or replace function internal.restaurant_ensure_restaurants_grant(p_company_id uuid)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_id uuid;
  v_state text;
  v_source text;
begin
  if p_company_id is null then
    return;
  end if;
  if public.is_feature_enabled(p_company_id, 'restaurants') then
    return;
  end if;

  select o.id, o.override_state, o.source
    into v_id, v_state, v_source
  from public.company_feature_overrides o
  where o.company_id = p_company_id
    and o.feature_code = 'restaurants'
    and o.is_active = true
  limit 1;

  -- An explicit disable, or an expired trial, stays closed.
  if found and (v_state = 'disabled' or v_source = 'trial') then
    return;
  end if;

  if found and v_state = 'enabled' then
    update public.company_feature_overrides
    set starts_at = least(starts_at, now()),
        expires_at = null,
        updated_at = now()
    where id = v_id;
    return;
  end if;

  insert into public.company_feature_overrides (
    company_id,
    feature_code,
    override_state,
    reason,
    source,
    starts_at,
    is_active
  ) values (
    p_company_id,
    'restaurants',
    'enabled',
    'Restaurant module enabled',
    'system',
    now(),
    true
  );
end;
$$;

revoke all on function internal.restaurant_ensure_restaurants_grant(uuid) from public, anon, authenticated;

do $$
declare
  v_company_id uuid;
begin
  for v_company_id in
    select s.company_id
    from public.restaurant_settings s
    where s.enabled = true
      and s.status = 'active'
  loop
    perform internal.restaurant_ensure_restaurants_grant(v_company_id);
  end loop;
end $$;

create or replace function public.restaurant_settings_save(
  p_enabled boolean,
  p_business_type text,
  p_default_currency text,
  p_default_content_language text,
  p_tax_mode text,
  p_tax_percent numeric,
  p_cart_ttl_minutes integer,
  p_description text,
  p_ordering_instructions text,
  p_tax_enabled boolean default null,
  p_service_enabled boolean default null,
  p_service_percent numeric default null
)
returns public.restaurant_settings
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.restaurant_settings;
  v_currency text := nullif(upper(btrim(coalesce(p_default_currency, ''))), '');
  v_language text := nullif(btrim(coalesce(p_default_content_language, '')), '');
  v_tax_mode text := nullif(btrim(coalesce(p_tax_mode, '')), '');
  v_tax_enabled boolean;
  v_service_enabled boolean;
  v_service_percent numeric(6,3);
  v_existing public.restaurant_settings;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.settings.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_settings_forbidden';
  end if;
  if coalesce(p_business_type, '') not in ('restaurant', 'cafe') then
    raise exception 'invalid_business_type';
  end if;
  if v_language is not null and v_language not in ('ar', 'en', 'de') then
    raise exception 'unsupported_language';
  end if;
  if v_tax_mode is not null and v_tax_mode not in ('inclusive', 'exclusive') then
    raise exception 'invalid_tax_mode';
  end if;
  if p_tax_percent is null or p_tax_percent < 0 or p_tax_percent > 100 then
    raise exception 'invalid_tax_percent';
  end if;
  if p_cart_ttl_minutes is not null and p_cart_ttl_minutes <= 0 then
    raise exception 'invalid_cart_ttl';
  end if;
  if v_currency is not null and v_currency !~ '^[A-Z]{3}$' then
    raise exception 'invalid_currency';
  end if;
  if p_service_percent is not null and (p_service_percent < 0 or p_service_percent > 100) then
    raise exception 'invalid_service_percent';
  end if;

  select * into v_existing
  from public.restaurant_settings
  where company_id = v_company_id;

  v_tax_enabled := coalesce(p_tax_enabled, v_existing.tax_enabled, false);
  v_service_enabled := coalesce(p_service_enabled, v_existing.service_enabled, false);
  v_service_percent := coalesce(p_service_percent, v_existing.service_percent, 0);

  if v_tax_enabled and (v_tax_mode is null or p_tax_percent <= 0) then
    raise exception 'invalid_tax_percent';
  end if;
  if not v_tax_enabled then
    v_tax_mode := null;
  end if;

  insert into public.restaurant_settings (
    company_id, enabled, business_type, default_currency, default_content_language,
    tax_mode, tax_percent, tax_enabled, service_enabled, service_percent,
    cart_ttl_minutes, description, ordering_instructions, status
  ) values (
    v_company_id,
    coalesce(p_enabled, false),
    p_business_type,
    v_currency,
    v_language,
    v_tax_mode,
    case when v_tax_enabled then p_tax_percent else 0 end,
    v_tax_enabled,
    v_service_enabled,
    case when v_service_enabled then v_service_percent else 0 end,
    p_cart_ttl_minutes,
    nullif(btrim(coalesce(p_description, '')), ''),
    nullif(btrim(coalesce(p_ordering_instructions, '')), ''),
    case when coalesce(p_enabled, false) then 'active' else 'disabled' end
  )
  on conflict (company_id) do update
  set enabled = excluded.enabled,
      business_type = excluded.business_type,
      default_currency = excluded.default_currency,
      default_content_language = excluded.default_content_language,
      tax_mode = excluded.tax_mode,
      tax_percent = excluded.tax_percent,
      tax_enabled = excluded.tax_enabled,
      service_enabled = excluded.service_enabled,
      service_percent = excluded.service_percent,
      cart_ttl_minutes = excluded.cart_ttl_minutes,
      description = excluded.description,
      ordering_instructions = excluded.ordering_instructions,
      status = excluded.status,
      updated_at = now()
  returning * into v_row;

  perform internal.restaurant_apply_currency(v_company_id, v_row.default_currency);

  if v_row.enabled then
    perform internal.restaurant_ensure_restaurants_grant(v_company_id);
    if not public.is_feature_enabled(v_company_id, 'restaurants') then
      raise exception 'feature_not_entitled:restaurants';
    end if;
  end if;

  return v_row;
end;
$$;

revoke all on function public.restaurant_settings_save(boolean, text, text, text, text, numeric, integer, text, text, boolean, boolean, numeric) from public, anon;
grant execute on function public.restaurant_settings_save(boolean, text, text, text, text, numeric, integer, text, text, boolean, boolean, numeric) to authenticated, service_role;
