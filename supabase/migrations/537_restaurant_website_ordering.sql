-- =============================================================================
-- 537 — Restaurant website ordering (Phase 5)
-- =============================================================================
-- Public website visitors read the published menu and, after checkout, a
-- token-gated order summary. Checkout sessions and tracking tokens are written
-- only by service_role. Anonymous roles get no table privileges and no policies.
--
-- Raw session tokens and tracking tokens are never stored. The API keeps the
-- session token in an HttpOnly cookie and the CSRF synchronizer secret on the
-- session row. Order tracking returns the raw token once at confirm.
--
-- Does not add channel adapters or a payment provider.
-- Does not grant anon execute on restaurant_cart_* or restaurant_order_*.
-- website_public_products continues to exclude restaurant_menu items.
-- Branch list is embedded in the menu payload; there is no second public RPC.
-- =============================================================================

create table if not exists public.restaurant_website_checkout_sessions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  website_slug text not null
    check (
      website_slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
      and char_length(website_slug) <= 48
    ),
  branch_id uuid references public.branches(id) on delete set null,
  cart_id uuid references public.restaurant_carts(id) on delete set null,
  session_token_hash text not null
    check (session_token_hash ~ '^[0-9a-f]{64}$'),
  csrf_secret text not null
    check (char_length(csrf_secret) between 32 and 200),
  tracking_token_hash text
    check (tracking_token_hash is null or tracking_token_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  order_id uuid references public.restaurant_orders(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint restaurant_website_checkout_sessions_token_hash_key unique (session_token_hash)
);

comment on table public.restaurant_website_checkout_sessions is
  'Website checkout session. Raw cookie token is stored only as a SHA-256 hash. csrf_secret is the synchronizer token compared to the x-csrf-token header. No anon or authenticated policies.';

comment on column public.restaurant_website_checkout_sessions.session_token_hash is
  'SHA-256 hex of the raw vor_rw_sess cookie. The raw token is never stored.';

comment on column public.restaurant_website_checkout_sessions.csrf_secret is
  'Synchronizer CSRF secret returned once to the browser and required on state-changing requests. It is not a second cookie.';

comment on column public.restaurant_website_checkout_sessions.tracking_token_hash is
  'SHA-256 hex of the post-checkout tracking token, set when the order is confirmed. The raw token is returned once and is not stored.';

create index if not exists idx_restaurant_website_checkout_sessions_company
  on public.restaurant_website_checkout_sessions (company_id, expires_at);

create index if not exists idx_restaurant_website_checkout_sessions_cart
  on public.restaurant_website_checkout_sessions (cart_id)
  where cart_id is not null;

create table if not exists public.restaurant_order_tracking_tokens (
  order_id uuid primary key references public.restaurant_orders(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  token_hash text not null
    check (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  constraint restaurant_order_tracking_tokens_token_hash_key unique (token_hash)
);

comment on table public.restaurant_order_tracking_tokens is
  'One SHA-256 tracking token per restaurant order. Service_role writes it. Anon reads nothing from this table; tracking goes through website_public_restaurant_order_track.';

create index if not exists idx_restaurant_order_tracking_tokens_company
  on public.restaurant_order_tracking_tokens (company_id, expires_at);

create or replace function internal.restaurant_website_session_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and (
    new.company_id is distinct from old.company_id
    or new.website_slug is distinct from old.website_slug
    or new.session_token_hash is distinct from old.session_token_hash
  ) then
    raise exception 'session_identity_immutable';
  end if;

  if new.branch_id is not null and not exists (
    select 1
    from public.branches b
    where b.id = new.branch_id
      and b.company_id = new.company_id
      and b.deleted_at is null
  ) then
    raise exception 'branch_not_found';
  end if;

  if new.cart_id is not null and not exists (
    select 1
    from public.restaurant_carts c
    where c.id = new.cart_id
      and c.company_id = new.company_id
  ) then
    raise exception 'cart_forbidden';
  end if;

  if new.order_id is not null and not exists (
    select 1
    from public.restaurant_orders o
    where o.id = new.order_id
      and o.company_id = new.company_id
  ) then
    raise exception 'order_forbidden';
  end if;

  return new;
end;
$$;

create or replace function internal.restaurant_order_tracking_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company_id uuid;
begin
  select o.company_id into v_company_id
  from public.restaurant_orders o
  where o.id = new.order_id;

  if v_company_id is null then
    raise exception 'order_not_found';
  end if;

  if tg_op = 'UPDATE' and new.order_id is distinct from old.order_id then
    raise exception 'tracking_identity_immutable';
  end if;

  new.company_id := v_company_id;
  return new;
end;
$$;

drop trigger if exists restaurant_website_checkout_sessions_updated_at
  on public.restaurant_website_checkout_sessions;
create trigger restaurant_website_checkout_sessions_updated_at
  before update on public.restaurant_website_checkout_sessions
  for each row execute function public.set_updated_at();

drop trigger if exists restaurant_website_checkout_sessions_guard
  on public.restaurant_website_checkout_sessions;
create trigger restaurant_website_checkout_sessions_guard
  before insert or update on public.restaurant_website_checkout_sessions
  for each row execute function internal.restaurant_website_session_guard();

drop trigger if exists restaurant_order_tracking_tokens_guard
  on public.restaurant_order_tracking_tokens;
create trigger restaurant_order_tracking_tokens_guard
  before insert or update on public.restaurant_order_tracking_tokens
  for each row execute function internal.restaurant_order_tracking_guard();

revoke all on function internal.restaurant_website_session_guard() from public, anon, authenticated;
revoke all on function internal.restaurant_order_tracking_guard() from public, anon, authenticated;

alter table public.restaurant_website_checkout_sessions enable row level security;
alter table public.restaurant_order_tracking_tokens enable row level security;

revoke all on table public.restaurant_website_checkout_sessions from public, anon, authenticated;
revoke all on table public.restaurant_order_tracking_tokens from public, anon, authenticated;
grant select, insert, update, delete on table public.restaurant_website_checkout_sessions to service_role;
grant select, insert, update, delete on table public.restaurant_order_tracking_tokens to service_role;

-- SHA-256 hex of a raw website token. Short or oversized inputs hash to null
-- so a lookup cannot match. Raw tokens are never persisted.
create or replace function internal.restaurant_website_token_hash(p_token text)
returns text
language sql
immutable
set search_path = internal, public, extensions
as $$
  select case
    when p_token is null
      or char_length(p_token) < 32
      or char_length(p_token) > 256
      or p_token ~ '[[:space:]]'
      then null
    else encode(extensions.digest(p_token, 'sha256'), 'hex')
  end;
$$;

comment on function internal.restaurant_website_token_hash(text) is
  'SHA-256 hex for website session and order-tracking tokens. Service-side only. Null when the token is missing, too short, too long, or contains whitespace.';

revoke all on function internal.restaurant_website_token_hash(text) from public, anon, authenticated;
grant execute on function internal.restaurant_website_token_hash(text) to service_role;

-- Preferred public section key is restaurant. restaurant_menu remains an alias.
create or replace function internal.restaurant_website_section_enabled(p_sections jsonb)
returns boolean
language sql
immutable
as $$
  select coalesce((p_sections->>'restaurant')::boolean, false)
      or coalesce((p_sections->>'restaurant_menu')::boolean, false);
$$;

comment on function internal.restaurant_website_section_enabled(jsonb) is
  'True when the published website enables restaurant ordering. The preferred key is sections.restaurant; sections.restaurant_menu is accepted as an alias.';

revoke all on function internal.restaurant_website_section_enabled(jsonb) from public, anon, authenticated;
grant execute on function internal.restaurant_website_section_enabled(jsonb) to service_role;

-- Service-role checkout context. Not a public RPC. Returns the company id the
-- API must bind server-side. Anon cannot execute this.
create or replace function public.restaurant_website_service_context(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_ctx record;
  v_settings public.restaurant_settings;
  v_currency text;
begin
  select * into v_ctx from internal.website_published_context(p_slug) limit 1;
  if not found then
    return null;
  end if;
  if not internal.restaurant_website_section_enabled(v_ctx.sections) then
    return null;
  end if;
  if not public.is_feature_enabled(v_ctx.company_id, 'restaurants') then
    return null;
  end if;
  if not internal.restaurant_module_enabled(v_ctx.company_id) then
    return null;
  end if;

  select * into v_settings
  from public.restaurant_settings s
  where s.company_id = v_ctx.company_id;
  if not found then
    return null;
  end if;

  v_currency := coalesce(nullif(upper(btrim(coalesce(v_settings.default_currency, ''))), ''), 'USD');

  return jsonb_build_object(
    'companyId', v_ctx.company_id,
    'slug', v_ctx.slug,
    'companyName', v_ctx.name,
    'cartTtlMinutes', coalesce(v_settings.cart_ttl_minutes, internal.restaurant_cart_default_ttl_minutes()),
    'defaultLanguage', v_settings.default_content_language,
    'currency', v_currency
  );
end;
$$;

comment on function public.restaurant_website_service_context(text) is
  'Service-role website checkout context. Resolves the published slug to a company. Not granted to anon or authenticated and not a public RPC.';

revoke all on function public.restaurant_website_service_context(text) from public, anon, authenticated;
grant execute on function public.restaurant_website_service_context(text) to service_role;

create or replace function public.website_public_restaurant_menu(
  p_slug text,
  p_language text default null,
  p_branch_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_ctx record;
  v_settings public.restaurant_settings;
  v_language text;
  v_default_language text;
  v_currency text;
  v_company_id uuid;
  v_branches jsonb := '[]'::jsonb;
  v_categories jsonb := '[]'::jsonb;
  v_items jsonb := '[]'::jsonb;
  v_category_ids uuid[] := '{}'::uuid[];
  v_row record;
  v_variants jsonb;
  v_modifiers jsonb;
  v_images jsonb;
  v_price numeric(12,2);
  v_category_id uuid;
begin
  select * into v_ctx from internal.website_published_context(p_slug) limit 1;
  if not found then
    return null;
  end if;
  if not internal.restaurant_website_section_enabled(v_ctx.sections) then
    return null;
  end if;
  if not public.is_feature_enabled(v_ctx.company_id, 'restaurants') then
    return null;
  end if;
  if not internal.restaurant_module_enabled(v_ctx.company_id) then
    return null;
  end if;

  select * into v_settings
  from public.restaurant_settings s
  where s.company_id = v_ctx.company_id;
  if not found then
    return null;
  end if;

  v_company_id := v_ctx.company_id;
  v_default_language := v_settings.default_content_language;
  v_language := nullif(lower(btrim(coalesce(p_language, ''))), '');
  if v_language is not null and v_language not in ('ar', 'en', 'de') then
    v_language := null;
  end if;
  v_currency := coalesce(nullif(upper(btrim(coalesce(v_settings.default_currency, ''))), ''), 'USD');

  if p_branch_id is not null and not exists (
    select 1
    from public.branches b
    where b.id = p_branch_id
      and b.company_id = v_company_id
      and b.deleted_at is null
      and b.status = 'active'
  ) then
    return null;
  end if;

  select coalesce(jsonb_agg(branch.payload order by branch.name), '[]'::jsonb)
    into v_branches
  from (
    select
      b.name,
      jsonb_strip_nulls(jsonb_build_object(
        'id', b.id,
        'name', b.name,
        'address', nullif(concat_ws(', ',
          nullif(btrim(coalesce(b.address_line1, '')), ''),
          nullif(btrim(coalesce(b.address_line2, '')), ''),
          nullif(btrim(coalesce(b.city, '')), ''),
          nullif(btrim(coalesce(b.country, '')), '')
        ), ''),
        'hours', coalesce(bs.hours, '{}'::jsonb),
        'pickupEnabled', bs.pickup_enabled,
        'deliveryEnabled', bs.delivery_enabled,
        'acceptingOrders', bs.accepting_orders,
        'deliveryZones', case
          when bs.delivery_enabled then coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', z.id,
              'name', z.name,
              'fee', z.delivery_fee
            ) order by z.sort_order, z.name)
            from public.restaurant_delivery_zones z
            where z.company_id = v_company_id
              and z.branch_id = b.id
              and z.is_active
          ), '[]'::jsonb)
          else '[]'::jsonb
        end
      )) as payload
    from public.branches b
    join public.restaurant_branch_settings bs
      on bs.branch_id = b.id
     and bs.company_id = v_company_id
    where b.company_id = v_company_id
      and b.deleted_at is null
      and b.status = 'active'
  ) branch;

  for v_row in
    select
      p.id,
      p.name,
      p.description,
      p.base_price,
      p.currency,
      p.image_urls,
      ip.sort_order,
      c.id as category_id
    from public.catalog_products p
    join public.restaurant_item_profiles ip
      on ip.product_id = p.id
     and ip.company_id = p.company_id
    join public.restaurant_menu_versions mv
      on mv.id = ip.menu_version_id
     and mv.company_id = p.company_id
     and mv.status = 'published'
    left join public.product_categories c
      on c.id = p.category_id
     and c.company_id = p.company_id
     and c.deleted_at is null
     and c.is_active
    left join public.restaurant_branch_item_overrides o
      on p_branch_id is not null
     and o.branch_id = p_branch_id
     and o.product_id = p.id
     and o.company_id = p.company_id
    where p.company_id = v_company_id
      and p.product_type = 'restaurant_menu'
      and p.deleted_at is null
      and p.is_active
      and ip.is_published
      and (
        p_branch_id is null
        or o.product_id is null
        or (o.is_available and o.is_listed)
      )
    order by ip.sort_order, p.name, p.id
  loop
    if p_branch_id is null then
      v_price := round(v_row.base_price, 2);
    else
      select round(coalesce(o.price_override, v_row.base_price), 2)
        into v_price
      from public.restaurant_branch_item_overrides o
      where o.branch_id = p_branch_id
        and o.product_id = v_row.id
        and o.company_id = v_company_id;
      if not found then
        v_price := round(v_row.base_price, 2);
      end if;
    end if;

    v_category_id := v_row.category_id;
    if v_category_id is not null and not (v_category_id = any (v_category_ids)) then
      v_category_ids := v_category_ids || v_category_id;
    end if;

    select coalesce(jsonb_agg(jsonb_build_object(
      'id', grouped.id,
      'name', grouped.group_name,
      'required', grouped.required,
      'minSelect', grouped.min_select,
      'maxSelect', grouped.max_select,
      'options', grouped.options
    ) order by grouped.sort_order, grouped.group_name), '[]'::jsonb)
      into v_variants
    from (
      select
        g.id,
        g.sort_order,
        g.required,
        g.min_select,
        g.max_select,
        internal.restaurant_resolve_text(
          v_company_id, 'restaurant_variant_group', g.id, 'name',
          v_language, v_default_language, g.name
        ) as group_name,
        coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', opt.id,
            'name', opt.option_name,
            'priceDelta', opt.price_delta
          ) order by opt.sort_order, opt.option_name)
          from (
            select
              v.id,
              v.sort_order,
              round(v.price_delta, 2) as price_delta,
              internal.restaurant_resolve_text(
                v_company_id, 'restaurant_variant', v.id, 'name',
                v_language, v_default_language, v.name
              ) as option_name
            from public.restaurant_variants v
            where v.group_id = g.id
              and v.company_id = v_company_id
              and v.is_available
              and (
                p_branch_id is null
                or not exists (
                  select 1
                  from public.restaurant_branch_variant_overrides bo
                  where bo.branch_id = p_branch_id
                    and bo.variant_id = v.id
                    and bo.company_id = v_company_id
                    and bo.is_available is not true
                )
              )
          ) opt
        ), '[]'::jsonb) as options
      from public.restaurant_variant_groups g
      where g.product_id = v_row.id
        and g.company_id = v_company_id
    ) grouped;

    select coalesce(jsonb_agg(jsonb_build_object(
      'id', grouped.id,
      'name', grouped.group_name,
      'minSelect', grouped.min_select,
      'maxSelect', grouped.max_select,
      'options', grouped.options
    ) order by grouped.sort_order, grouped.group_name), '[]'::jsonb)
      into v_modifiers
    from (
      select
        g.id,
        g.sort_order,
        g.min_select,
        g.max_select,
        internal.restaurant_resolve_text(
          v_company_id, 'restaurant_modifier_group', g.id, 'name',
          v_language, v_default_language, g.name
        ) as group_name,
        coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', opt.id,
            'name', opt.option_name,
            'price', opt.price
          ) order by opt.sort_order, opt.option_name)
          from (
            select
              m.id,
              m.sort_order,
              round(m.price, 2) as price,
              internal.restaurant_resolve_text(
                v_company_id, 'restaurant_modifier', m.id, 'name',
                v_language, v_default_language, m.name
              ) as option_name
            from public.restaurant_modifiers m
            where m.group_id = g.id
              and m.company_id = v_company_id
              and m.is_available
              and (
                p_branch_id is null
                or not exists (
                  select 1
                  from public.restaurant_branch_modifier_overrides bo
                  where bo.branch_id = p_branch_id
                    and bo.modifier_id = m.id
                    and bo.company_id = v_company_id
                    and bo.is_available is not true
                )
              )
          ) opt
        ), '[]'::jsonb) as options
      from public.restaurant_modifier_groups g
      where g.product_id = v_row.id
        and g.company_id = v_company_id
    ) grouped;

    select coalesce(jsonb_agg(photo.img order by photo.ord), '[]'::jsonb)
      into v_images
    from (
      select img, ord
      from unnest(coalesce(v_row.image_urls, '{}'::text[])) with ordinality as listed(img, ord)
      where img ~ '^(https://[^[:space:]]+|http://(localhost|127\.0\.0\.1)(:[0-9]+)?/storage/v1/object/public/company-branding/[^[:space:]]+)$'
      limit 5
    ) photo;

    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'id', v_row.id,
      'categoryId', v_category_id,
      'name', internal.restaurant_resolve_text(
        v_company_id, 'catalog_product', v_row.id, 'name',
        v_language, v_default_language, v_row.name
      ),
      'description', internal.restaurant_resolve_text(
        v_company_id, 'catalog_product', v_row.id, 'description',
        v_language, v_default_language, v_row.description
      ),
      'price', v_price,
      'currency', coalesce(nullif(btrim(v_row.currency), ''), v_currency),
      'imageUrls', coalesce(v_images, '[]'::jsonb),
      'variants', coalesce(v_variants, '[]'::jsonb),
      'modifiers', coalesce(v_modifiers, '[]'::jsonb),
      'availableAtBranch', case when p_branch_id is null then null else true end
    ));
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id,
    'name', internal.restaurant_resolve_text(
      v_company_id, 'product_category', c.id, 'name',
      v_language, v_default_language, c.name
    ),
    'description', internal.restaurant_resolve_text(
      v_company_id, 'product_category', c.id, 'description',
      v_language, v_default_language, c.description
    ),
    'sortOrder', c.sort_order
  ) order by c.sort_order, c.name), '[]'::jsonb)
    into v_categories
  from public.product_categories c
  where c.company_id = v_company_id
    and c.id = any (v_category_ids)
    and c.deleted_at is null
    and c.is_active;

  return jsonb_build_object(
    'companyName', v_ctx.name,
    'defaultLanguage', v_default_language,
    'currency', v_currency,
    'taxMode', v_settings.tax_mode,
    'taxPercent', v_settings.tax_percent,
    'branches', coalesce(v_branches, '[]'::jsonb),
    'categories', coalesce(v_categories, '[]'::jsonb),
    'items', coalesce(v_items, '[]'::jsonb)
  );
end;
$$;

comment on function public.website_public_restaurant_menu(text, text, uuid) is
  'Published restaurant menu for a public website. Draft versions and unpublished items are excluded. Branch overrides filter unlisted or unavailable items. No company id is returned. Translations fall back requested, then default, then the original text.';

revoke all on function public.website_public_restaurant_menu(text, text, uuid) from public;
grant execute on function public.website_public_restaurant_menu(text, text, uuid) to anon, authenticated, service_role;

create or replace function public.website_public_restaurant_order_track(
  p_slug text,
  p_order_ref text,
  p_tracking_token text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal, extensions
as $$
declare
  v_ctx record;
  v_hash text;
  v_ref text;
  v_order public.restaurant_orders;
  v_order_id uuid;
  v_branch_name text;
  v_items jsonb;
begin
  select * into v_ctx from internal.website_published_context(p_slug) limit 1;
  if not found then
    return null;
  end if;

  v_hash := internal.restaurant_website_token_hash(p_tracking_token);
  v_ref := nullif(btrim(coalesce(p_order_ref, '')), '');
  if v_hash is null or v_ref is null or char_length(v_ref) > 80 then
    return null;
  end if;

  select o.id, b.name
    into v_order_id, v_branch_name
  from public.restaurant_orders o
  join public.restaurant_order_tracking_tokens t
    on t.order_id = o.id
   and t.company_id = o.company_id
  join public.branches b
    on b.id = o.branch_id
  where o.company_id = v_ctx.company_id
    and o.order_number = v_ref
    and t.token_hash = v_hash
    and t.expires_at > now();

  if not found then
    return null;
  end if;

  select * into v_order
  from public.restaurant_orders
  where id = v_order_id
    and company_id = v_ctx.company_id;

  if not found then
    return null;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'name', i.product_name,
    'quantity', i.quantity
  ) order by i.sort_order, i.created_at), '[]'::jsonb)
    into v_items
  from public.restaurant_order_items i
  where i.order_id = v_order.id
    and i.company_id = v_order.company_id;

  -- Contact fields stay off this payload. The tracking token is the secret.
  return jsonb_build_object(
    'orderNumber', v_order.order_number,
    'status', v_order.status,
    'fulfillmentStatus', v_order.fulfillment_status,
    'paymentStatus', v_order.payment_status,
    'fulfillmentMethod', v_order.fulfillment_method,
    'branchName', v_branch_name,
    'currency', btrim(v_order.currency),
    'subtotal', v_order.subtotal,
    'deliveryFee', v_order.delivery_fee,
    'taxAmount', v_order.tax_amount,
    'total', v_order.total,
    'items', coalesce(v_items, '[]'::jsonb)
  );
end;
$$;

comment on function public.website_public_restaurant_order_track(text, text, text) is
  'Public order summary for a published website. Requires the raw tracking token. Does not return guest phone, guest email, or company id. A wrong token and an unknown order both return null.';

revoke all on function public.website_public_restaurant_order_track(text, text, text) from public;
grant execute on function public.website_public_restaurant_order_track(text, text, text) to anon, authenticated, service_role;

do $$
begin
  if has_table_privilege('anon', 'public.restaurant_website_checkout_sessions', 'select')
     or has_table_privilege('anon', 'public.restaurant_website_checkout_sessions', 'insert')
     or has_table_privilege('anon', 'public.restaurant_website_checkout_sessions', 'update')
     or has_table_privilege('anon', 'public.restaurant_website_checkout_sessions', 'delete')
     or has_table_privilege('authenticated', 'public.restaurant_website_checkout_sessions', 'select')
     or has_table_privilege('authenticated', 'public.restaurant_website_checkout_sessions', 'insert')
     or has_table_privilege('anon', 'public.restaurant_order_tracking_tokens', 'select')
     or has_table_privilege('anon', 'public.restaurant_order_tracking_tokens', 'insert')
     or has_table_privilege('authenticated', 'public.restaurant_order_tracking_tokens', 'select')
     or has_table_privilege('authenticated', 'public.restaurant_order_tracking_tokens', 'insert') then
    raise exception '537 fail-closed: checkout tables are service_role only';
  end if;

  if not has_table_privilege('service_role', 'public.restaurant_website_checkout_sessions', 'insert')
     or not has_table_privilege('service_role', 'public.restaurant_order_tracking_tokens', 'insert') then
    raise exception '537 fail-closed: service_role must write checkout tables';
  end if;

  if exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename in (
        'restaurant_website_checkout_sessions',
        'restaurant_order_tracking_tokens'
      )
  ) then
    raise exception '537 fail-closed: checkout tables must not have policies';
  end if;

  if has_function_privilege('anon', 'internal.restaurant_website_token_hash(text)', 'execute')
     or has_function_privilege('authenticated', 'internal.restaurant_website_token_hash(text)', 'execute')
     or has_function_privilege('anon', 'public.restaurant_website_service_context(text)', 'execute')
     or has_function_privilege('authenticated', 'public.restaurant_website_service_context(text)', 'execute') then
    raise exception '537 fail-closed: session context and token hash stay service-side';
  end if;

  if not has_function_privilege('anon', 'public.website_public_restaurant_menu(text, text, uuid)', 'execute')
     or not has_function_privilege('anon', 'public.website_public_restaurant_order_track(text, text, text)', 'execute')
     or not has_function_privilege('service_role', 'public.restaurant_website_service_context(text)', 'execute') then
    raise exception '537 fail-closed: public menu and tracking must be executable';
  end if;

  if has_function_privilege('anon', 'public.restaurant_cart_create(uuid, text, text, text)', 'execute')
     or has_function_privilege('anon', 'public.restaurant_order_confirm(uuid, text, text)', 'execute') then
    raise exception '537 fail-closed: cart and order RPCs stay off anon';
  end if;
end $$;
