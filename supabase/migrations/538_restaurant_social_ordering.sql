-- =============================================================================
-- 538 — Restaurant social ordering (Phase 6)
-- =============================================================================
-- Per-channel ordering configuration for existing WhatsApp, Messenger, and
-- Instagram company channels, and a per-conversation order context that the
-- API reads and writes with service_role.
--
-- A branch is never chosen from a delivery address, and a conversation that
-- already has a branch keeps it unless the caller forces the change.
-- Does not add reporting, does not write sales_orders, does not enable online
-- payment, and does not merge or link customers.
-- Anonymous roles get no table privileges, no policies, and no function execute.
-- =============================================================================

create table if not exists public.restaurant_channel_ordering (
  company_channel_id uuid primary key references public.company_channels(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  enabled boolean not null default false,
  branch_mode text not null default 'shared'
    check (branch_mode in ('dedicated', 'shared')),
  dedicated_branch_id uuid references public.branches(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint restaurant_channel_ordering_branch_mode_shape
    check (
      (branch_mode = 'dedicated' and dedicated_branch_id is not null)
      or (branch_mode = 'shared' and dedicated_branch_id is null)
    )
);

comment on table public.restaurant_channel_ordering is
  'Restaurant ordering configuration for one WhatsApp, Messenger, or Instagram company channel. No row means ordering is not configured. Written through restaurant_channel_ordering_save.';

comment on column public.restaurant_channel_ordering.branch_mode is
  'dedicated binds the channel to one branch. shared leaves the branch to an explicit choice in the conversation.';

comment on column public.restaurant_channel_ordering.dedicated_branch_id is
  'Set only when branch_mode is dedicated. If the branch row is deleted the channel falls back to shared and is disabled.';

create index if not exists idx_restaurant_channel_ordering_company
  on public.restaurant_channel_ordering (company_id);

create table if not exists public.restaurant_social_order_contexts (
  conversation_id uuid primary key references public.conversations(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  company_channel_id uuid not null references public.company_channels(id),
  source_channel text not null
    check (source_channel in ('whatsapp', 'messenger', 'instagram')),
  session_key text not null
    check (char_length(session_key) between 16 and 256),
  branch_id uuid references public.branches(id) on delete set null,
  cart_id uuid references public.restaurant_carts(id) on delete set null,
  content_language text
    check (content_language is null or content_language in ('ar', 'en', 'de')),
  last_order_id uuid references public.restaurant_orders(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.restaurant_social_order_contexts is
  'Ordering context for one social conversation. service_role only. No anon or authenticated privileges and no policies.';

comment on column public.restaurant_social_order_contexts.session_key is
  'Opaque possession token that matches restaurant_carts.session_key. It is not a customer id.';

comment on column public.restaurant_social_order_contexts.branch_id is
  'Explicitly chosen branch. Never derived from a delivery address. restaurant_social_context_upsert does not switch it without p_force_branch_change.';

comment on column public.restaurant_social_order_contexts.content_language is
  'Content language preference. Changing it must not clear cart_id or cart items.';

create index if not exists idx_restaurant_social_order_contexts_company
  on public.restaurant_social_order_contexts (company_id, company_channel_id);

create index if not exists idx_restaurant_social_order_contexts_cart
  on public.restaurant_social_order_contexts (cart_id)
  where cart_id is not null;

create index if not exists idx_restaurant_social_order_contexts_last_order
  on public.restaurant_social_order_contexts (last_order_id)
  where last_order_id is not null;

create or replace function internal.restaurant_channel_ordering_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_check_branch boolean := true;
begin
  if tg_op = 'INSERT' then
    if not exists (
      select 1
      from public.company_channels cc
      join public.communication_channels ch on ch.id = cc.channel_id
      where cc.id = new.company_channel_id
        and cc.company_id = new.company_id
        and cc.deleted_at is null
        and ch.key in ('whatsapp', 'messenger', 'instagram')
    ) then
      raise exception 'channel_forbidden';
    end if;
  else
    if new.company_id is distinct from old.company_id
       or new.company_channel_id is distinct from old.company_channel_id then
      raise exception 'channel_ordering_identity_immutable';
    end if;

    -- The dedicated branch row was deleted (on delete set null). Fail closed
    -- so the channel does not quietly start serving other branches.
    if old.dedicated_branch_id is not null
       and new.dedicated_branch_id is null
       and new.branch_mode = 'dedicated'
       and not exists (
         select 1 from public.branches b where b.id = old.dedicated_branch_id
       ) then
      new.branch_mode := 'shared';
      new.enabled := false;
    end if;

    v_check_branch := new.dedicated_branch_id is distinct from old.dedicated_branch_id;
  end if;

  if v_check_branch
     and new.dedicated_branch_id is not null
     and not exists (
       select 1
       from public.branches b
       where b.id = new.dedicated_branch_id
         and b.company_id = new.company_id
         and b.deleted_at is null
     ) then
    raise exception 'branch_forbidden';
  end if;

  return new;
end;
$$;

-- Each reference is checked when it is set or changed, so foreign key
-- set-null actions and unrelated updates are not blocked by older values.
create or replace function internal.restaurant_social_context_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_check_branch boolean := true;
  v_check_cart boolean := true;
  v_check_order boolean := true;
begin
  if tg_op = 'INSERT' then
    if not exists (
      select 1
      from public.conversations c
      where c.id = new.conversation_id
        and c.company_id = new.company_id
        and c.channel_type = new.source_channel
    ) then
      raise exception 'conversation_forbidden';
    end if;
    if not exists (
      select 1
      from public.company_channels cc
      join public.communication_channels ch on ch.id = cc.channel_id
      where cc.id = new.company_channel_id
        and cc.company_id = new.company_id
        and cc.deleted_at is null
        and ch.key = new.source_channel
    ) then
      raise exception 'channel_forbidden';
    end if;
  else
    if new.conversation_id is distinct from old.conversation_id
       or new.company_id is distinct from old.company_id
       or new.company_channel_id is distinct from old.company_channel_id
       or new.source_channel is distinct from old.source_channel
       or new.session_key is distinct from old.session_key then
      raise exception 'social_context_identity_immutable';
    end if;
    v_check_branch := new.branch_id is distinct from old.branch_id;
    -- A branch being nulled (branch row deleted) must not re-check the cart,
    -- which the same delete may already have removed.
    v_check_cart := new.cart_id is distinct from old.cart_id
      or (v_check_branch and new.branch_id is not null);
    v_check_order := new.last_order_id is distinct from old.last_order_id;
  end if;

  if v_check_branch
     and new.branch_id is not null
     and not exists (
       select 1
       from public.branches b
       where b.id = new.branch_id
         and b.company_id = new.company_id
         and b.deleted_at is null
     ) then
    raise exception 'branch_forbidden';
  end if;

  if v_check_cart
     and new.cart_id is not null
     and not exists (
       select 1
       from public.restaurant_carts c
       where c.id = new.cart_id
         and c.company_id = new.company_id
         and c.session_key = new.session_key
         and (new.branch_id is null or c.branch_id = new.branch_id)
     ) then
    raise exception 'cart_forbidden';
  end if;

  if v_check_order
     and new.last_order_id is not null
     and not exists (
       select 1
       from public.restaurant_orders o
       where o.id = new.last_order_id
         and o.company_id = new.company_id
     ) then
    raise exception 'order_forbidden';
  end if;

  return new;
end;
$$;

drop trigger if exists restaurant_channel_ordering_updated_at
  on public.restaurant_channel_ordering;
create trigger restaurant_channel_ordering_updated_at
  before update on public.restaurant_channel_ordering
  for each row execute function public.set_updated_at();

drop trigger if exists restaurant_channel_ordering_guard
  on public.restaurant_channel_ordering;
create trigger restaurant_channel_ordering_guard
  before insert or update on public.restaurant_channel_ordering
  for each row execute function internal.restaurant_channel_ordering_guard();

drop trigger if exists restaurant_social_order_contexts_updated_at
  on public.restaurant_social_order_contexts;
create trigger restaurant_social_order_contexts_updated_at
  before update on public.restaurant_social_order_contexts
  for each row execute function public.set_updated_at();

drop trigger if exists restaurant_social_order_contexts_guard
  on public.restaurant_social_order_contexts;
create trigger restaurant_social_order_contexts_guard
  before insert or update on public.restaurant_social_order_contexts
  for each row execute function internal.restaurant_social_context_guard();

revoke all on function internal.restaurant_channel_ordering_guard() from public, anon, authenticated;
revoke all on function internal.restaurant_social_context_guard() from public, anon, authenticated;

alter table public.restaurant_channel_ordering enable row level security;
alter table public.restaurant_social_order_contexts enable row level security;

drop policy if exists restaurant_channel_ordering_select on public.restaurant_channel_ordering;
create policy restaurant_channel_ordering_select on public.restaurant_channel_ordering
  for select to authenticated
  using (
    internal.super_admin_cross_company()
    or (
      company_id = internal.current_company_id()
      and (
        internal.company_has_permission(company_id, 'restaurant.settings.view')
        or internal.company_has_permission(company_id, 'restaurant.settings.manage')
      )
    )
  );

revoke all on table public.restaurant_channel_ordering from public, anon, authenticated;
revoke all on table public.restaurant_social_order_contexts from public, anon, authenticated;
grant select on table public.restaurant_channel_ordering to authenticated;
grant select, insert, update on table public.restaurant_channel_ordering to service_role;
grant select, insert, update, delete on table public.restaurant_social_order_contexts to service_role;

-- Every WhatsApp, Messenger, and Instagram channel of the current company.
-- Configuration columns are null when the channel has not been configured.
create or replace function public.restaurant_channel_ordering_list()
returns table (
  company_channel_id uuid,
  company_id uuid,
  channel_key text,
  display_name text,
  channel_status text,
  channel_enabled boolean,
  enabled boolean,
  branch_mode text,
  dedicated_branch_id uuid,
  created_at timestamptz,
  updated_at timestamptz
)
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
  if not internal.company_has_permission(v_company_id, 'restaurant.settings.view')
     and not internal.company_has_permission(v_company_id, 'restaurant.settings.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_settings_forbidden';
  end if;

  return query
  select
    cc.id,
    cc.company_id,
    ch.key,
    cc.display_name,
    cc.status,
    cc.is_enabled,
    cfg.enabled,
    cfg.branch_mode,
    cfg.dedicated_branch_id,
    cfg.created_at,
    cfg.updated_at
  from public.company_channels cc
  join public.communication_channels ch on ch.id = cc.channel_id
  left join public.restaurant_channel_ordering cfg
    on cfg.company_channel_id = cc.id
   and cfg.company_id = cc.company_id
  where cc.company_id = v_company_id
    and cc.deleted_at is null
    and ch.key in ('whatsapp', 'messenger', 'instagram')
  order by ch.key, cc.display_name, cc.id;
end;
$$;

comment on function public.restaurant_channel_ordering_list() is
  'WhatsApp, Messenger, and Instagram channels of the current company with their restaurant ordering configuration. Channel secrets and provider configuration are not returned.';

create or replace function public.restaurant_channel_ordering_save(
  p_company_channel_id uuid,
  p_enabled boolean,
  p_branch_mode text,
  p_dedicated_branch_id uuid
)
returns public.restaurant_channel_ordering
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_enabled boolean := coalesce(p_enabled, false);
  v_mode text := coalesce(nullif(btrim(coalesce(p_branch_mode, '')), ''), 'shared');
  v_branch_id uuid;
  v_row public.restaurant_channel_ordering;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.settings.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_settings_forbidden';
  end if;
  if v_mode not in ('dedicated', 'shared') then
    raise exception 'invalid_branch_mode';
  end if;
  -- Turning ordering off stays possible after the module is disabled.
  if v_enabled
     and not internal.restaurant_module_enabled(v_company_id)
     and not internal.super_admin_cross_company() then
    raise exception 'module_disabled';
  end if;
  if not exists (
    select 1
    from public.company_channels cc
    join public.communication_channels ch on ch.id = cc.channel_id
    where cc.id = p_company_channel_id
      and cc.company_id = v_company_id
      and cc.deleted_at is null
      and ch.key in ('whatsapp', 'messenger', 'instagram')
  ) then
    raise exception 'channel_forbidden';
  end if;

  if v_mode = 'dedicated' then
    if p_dedicated_branch_id is null then
      raise exception 'dedicated_branch_required';
    end if;
    if not exists (
      select 1
      from public.branches b
      where b.id = p_dedicated_branch_id
        and b.company_id = v_company_id
        and b.deleted_at is null
        and b.status = 'active'
    ) or not internal.restaurant_can_access_branch(p_dedicated_branch_id) then
      raise exception 'branch_forbidden';
    end if;
    -- An enabled channel needs a branch that can take an order. A disabled
    -- channel can still be saved while the branch is closed to orders.
    if v_enabled and not exists (
      select 1
      from public.restaurant_branch_settings bs
      where bs.branch_id = p_dedicated_branch_id
        and bs.company_id = v_company_id
        and bs.accepting_orders
        and (bs.pickup_enabled or bs.delivery_enabled)
    ) then
      raise exception 'branch_not_accepting';
    end if;
    v_branch_id := p_dedicated_branch_id;
  end if;

  insert into public.restaurant_channel_ordering (
    company_channel_id, company_id, enabled, branch_mode, dedicated_branch_id
  ) values (
    p_company_channel_id,
    v_company_id,
    v_enabled,
    v_mode,
    v_branch_id
  )
  on conflict (company_channel_id) do update
  set enabled = excluded.enabled,
      branch_mode = excluded.branch_mode,
      dedicated_branch_id = excluded.dedicated_branch_id,
      updated_at = now()
  returning * into v_row;

  perform internal.restaurant_audit(
    v_company_id, 'UPDATE', 'restaurant_channel_ordering', v_row.company_channel_id::text,
    jsonb_build_object(
      'enabled', v_row.enabled,
      'branch_mode', v_row.branch_mode,
      'dedicated_branch_id', v_row.dedicated_branch_id
    )
  );
  return v_row;
end;
$$;

-- Menu for social ordering. Same payload shape as website_public_restaurant_menu,
-- keyed by company id. There is no website slug or section check.
create or replace function public.restaurant_social_menu(
  p_company_id uuid,
  p_branch_id uuid default null,
  p_language text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_name text;
  v_settings public.restaurant_settings;
  v_language text;
  v_default_language text;
  v_currency text;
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
  if p_company_id is null then
    raise exception 'company_required';
  end if;
  if coalesce(auth.role(), '') <> 'service_role'
     and not internal.super_admin_cross_company() then
    if p_company_id is distinct from internal.current_company_id()
       or not (
         internal.company_has_permission(p_company_id, 'restaurant.orders.view')
         or internal.company_has_permission(p_company_id, 'restaurant.orders.manage')
       ) then
      raise exception 'restaurant_orders_forbidden';
    end if;
  end if;

  if not public.is_feature_enabled(p_company_id, 'restaurants') then
    return null;
  end if;
  if not internal.restaurant_module_enabled(p_company_id) then
    return null;
  end if;

  select * into v_settings
  from public.restaurant_settings s
  where s.company_id = p_company_id;
  if not found then
    return null;
  end if;

  select c.name into v_company_name
  from public.companies c
  where c.id = p_company_id;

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
      and b.company_id = p_company_id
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
            where z.company_id = p_company_id
              and z.branch_id = b.id
              and z.is_active
          ), '[]'::jsonb)
          else '[]'::jsonb
        end
      )) as payload
    from public.branches b
    join public.restaurant_branch_settings bs
      on bs.branch_id = b.id
     and bs.company_id = p_company_id
    where b.company_id = p_company_id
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
    where p.company_id = p_company_id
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
        and o.company_id = p_company_id;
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
          p_company_id, 'restaurant_variant_group', g.id, 'name',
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
                p_company_id, 'restaurant_variant', v.id, 'name',
                v_language, v_default_language, v.name
              ) as option_name
            from public.restaurant_variants v
            where v.group_id = g.id
              and v.company_id = p_company_id
              and v.is_available
              and (
                p_branch_id is null
                or not exists (
                  select 1
                  from public.restaurant_branch_variant_overrides bo
                  where bo.branch_id = p_branch_id
                    and bo.variant_id = v.id
                    and bo.company_id = p_company_id
                    and bo.is_available is not true
                )
              )
          ) opt
        ), '[]'::jsonb) as options
      from public.restaurant_variant_groups g
      where g.product_id = v_row.id
        and g.company_id = p_company_id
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
          p_company_id, 'restaurant_modifier_group', g.id, 'name',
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
                p_company_id, 'restaurant_modifier', m.id, 'name',
                v_language, v_default_language, m.name
              ) as option_name
            from public.restaurant_modifiers m
            where m.group_id = g.id
              and m.company_id = p_company_id
              and m.is_available
              and (
                p_branch_id is null
                or not exists (
                  select 1
                  from public.restaurant_branch_modifier_overrides bo
                  where bo.branch_id = p_branch_id
                    and bo.modifier_id = m.id
                    and bo.company_id = p_company_id
                    and bo.is_available is not true
                )
              )
          ) opt
        ), '[]'::jsonb) as options
      from public.restaurant_modifier_groups g
      where g.product_id = v_row.id
        and g.company_id = p_company_id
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
        p_company_id, 'catalog_product', v_row.id, 'name',
        v_language, v_default_language, v_row.name
      ),
      'description', internal.restaurant_resolve_text(
        p_company_id, 'catalog_product', v_row.id, 'description',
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
      p_company_id, 'product_category', c.id, 'name',
      v_language, v_default_language, c.name
    ),
    'description', internal.restaurant_resolve_text(
      p_company_id, 'product_category', c.id, 'description',
      v_language, v_default_language, c.description
    ),
    'sortOrder', c.sort_order
  ) order by c.sort_order, c.name), '[]'::jsonb)
    into v_categories
  from public.product_categories c
  where c.company_id = p_company_id
    and c.id = any (v_category_ids)
    and c.deleted_at is null
    and c.is_active;

  return jsonb_build_object(
    'companyName', v_company_name,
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

comment on function public.restaurant_social_menu(uuid, uuid, text) is
  'Published restaurant menu for social ordering. service_role, or an authenticated user of the company with restaurant order permission. Never granted to anon. Draft versions and unpublished items are excluded.';

-- Service-role read. The valueor.company_id setting is not required. The row is
-- returned only while its company still matches the conversation's company.
create or replace function public.restaurant_social_context_get(p_conversation_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select to_jsonb(ctx)
  from public.restaurant_social_order_contexts ctx
  join public.conversations c
    on c.id = ctx.conversation_id
   and c.company_id = ctx.company_id
   and c.deleted_at is null
  where ctx.conversation_id = p_conversation_id;
$$;

comment on function public.restaurant_social_context_get(uuid) is
  'Service-role read of a social order context. Null when the conversation has no context. Not granted to anon or authenticated.';

-- Null arguments keep the stored value. On an existing row the stored
-- session_key wins, so concurrent first messages converge on one token.
-- A forced branch change drops the old branch's cart, because a cart cannot
-- move between branches. A language change never touches cart_id.
create or replace function public.restaurant_social_context_upsert(
  p_conversation_id uuid,
  p_company_id uuid,
  p_company_channel_id uuid default null,
  p_source_channel text default null,
  p_session_key text default null,
  p_branch_id uuid default null,
  p_cart_id uuid default null,
  p_content_language text default null,
  p_last_order_id uuid default null,
  p_force_branch_change boolean default false
)
returns public.restaurant_social_order_contexts
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_conversation record;
  v_row public.restaurant_social_order_contexts;
  v_exists boolean;
  v_source text := nullif(lower(btrim(coalesce(p_source_channel, ''))), '');
  v_session text := nullif(btrim(coalesce(p_session_key, '')), '');
  v_language text := nullif(lower(btrim(coalesce(p_content_language, ''))), '');
  v_branch_id uuid;
  v_cart_id uuid;
  v_branch_switched boolean := false;
begin
  if p_company_id is null then
    raise exception 'company_required';
  end if;
  if v_language is not null and v_language not in ('ar', 'en', 'de') then
    raise exception 'unsupported_language';
  end if;

  select c.company_id, c.channel_type, c.company_channel_id
    into v_conversation
  from public.conversations c
  where c.id = p_conversation_id
    and c.company_id = p_company_id
    and c.deleted_at is null;
  if not found then
    raise exception 'conversation_forbidden';
  end if;
  if not internal.restaurant_module_enabled(p_company_id) then
    raise exception 'module_disabled';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('restaurant_social_context:' || p_conversation_id::text, 0)
  );

  select * into v_row
  from public.restaurant_social_order_contexts ctx
  where ctx.conversation_id = p_conversation_id
  for update;
  v_exists := found;

  if v_exists then
    if v_row.company_id <> p_company_id then
      raise exception 'conversation_forbidden';
    end if;
    if (p_company_channel_id is not null and p_company_channel_id <> v_row.company_channel_id)
       or (v_source is not null and v_source <> v_row.source_channel) then
      raise exception 'social_context_identity_immutable';
    end if;
    v_source := v_row.source_channel;
    v_session := v_row.session_key;
  else
    if p_company_channel_id is null then
      raise exception 'company_channel_required';
    end if;
    if v_source is null or v_source not in ('whatsapp', 'messenger', 'instagram') then
      raise exception 'invalid_source_channel';
    end if;
    if v_session is null or char_length(v_session) not between 16 and 256 then
      raise exception 'invalid_session_key';
    end if;
    if v_conversation.channel_type is distinct from v_source then
      raise exception 'source_channel_mismatch';
    end if;
    if v_conversation.company_channel_id is not null
       and v_conversation.company_channel_id <> p_company_channel_id then
      raise exception 'channel_forbidden';
    end if;
  end if;

  v_branch_id := v_row.branch_id;
  v_cart_id := v_row.cart_id;

  if p_branch_id is not null and p_branch_id is distinct from v_row.branch_id then
    if v_row.branch_id is not null then
      if not coalesce(p_force_branch_change, false) then
        raise exception 'restaurant_social_branch_locked';
      end if;
      v_branch_switched := true;
    end if;
    if not exists (
      select 1
      from public.branches b
      where b.id = p_branch_id
        and b.company_id = p_company_id
        and b.deleted_at is null
        and b.status = 'active'
    ) then
      raise exception 'branch_forbidden';
    end if;
    v_branch_id := p_branch_id;
  end if;

  if v_branch_switched then
    v_cart_id := null;
  end if;

  if p_cart_id is not null then
    if v_branch_id is null then
      raise exception 'branch_required';
    end if;
    if not exists (
      select 1
      from public.restaurant_carts c
      where c.id = p_cart_id
        and c.company_id = p_company_id
        and c.branch_id = v_branch_id
        and c.session_key = v_session
    ) then
      raise exception 'cart_forbidden';
    end if;
    v_cart_id := p_cart_id;
  end if;

  if v_exists then
    update public.restaurant_social_order_contexts ctx
    set branch_id = v_branch_id,
        cart_id = v_cart_id,
        content_language = coalesce(v_language, ctx.content_language),
        last_order_id = coalesce(p_last_order_id, ctx.last_order_id),
        updated_at = now()
    where ctx.conversation_id = p_conversation_id
    returning * into v_row;
  else
    insert into public.restaurant_social_order_contexts (
      conversation_id, company_id, company_channel_id, source_channel, session_key,
      branch_id, cart_id, content_language, last_order_id
    ) values (
      p_conversation_id,
      p_company_id,
      p_company_channel_id,
      v_source,
      v_session,
      v_branch_id,
      v_cart_id,
      v_language,
      p_last_order_id
    )
    returning * into v_row;
  end if;

  return v_row;
end;
$$;

comment on function public.restaurant_social_context_upsert(uuid, uuid, uuid, text, text, uuid, uuid, text, uuid, boolean) is
  'Service-role write of a social order context. Raises restaurant_social_branch_locked when a different branch is sent without p_force_branch_change. Not granted to anon or authenticated.';

-- Seed the conversational ordering tools. Runtime still requires tool_definitions
-- rows; handlers live in lib/ai-tool-router. Permissions stay tools.execute so a
-- webhook AI employee can call them without restaurant staff permissions.
insert into public.tool_definitions (
  key, display_name, description, category, version, is_enabled,
  required_permissions, supported_states, input_schema, output_schema, timeout_ms, retry_policy
)
values
  ('restaurant_get_ordering_context', 'Restaurant Ordering Context', 'Start a restaurant order on this channel. Returns branch, cart and last restaurant order. Never invents prices or status.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{}}'::jsonb, '{"type":"object"}'::jsonb, 15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_list_branches', 'Restaurant Branches', 'List restaurant branches that can take an order on this channel.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{}}'::jsonb, '{"type":"object"}'::jsonb, 15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_select_branch', 'Select Restaurant Branch', 'Set the branch the customer explicitly chose. Never infer a branch from an address.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"branchId":{"type":"string"},"customerConfirmedSwitch":{"type":"boolean"}},"required":["branchId"]}'::jsonb, '{"type":"object"}'::jsonb, 15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_browse_menu', 'Browse Restaurant Menu', 'Browse the published menu of the selected branch. Only offer returned dishes and prices.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"categoryId":{"type":"string"},"query":{"type":"string"}}}'::jsonb, '{"type":"object"}'::jsonb, 20000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_get_menu_item', 'Get Menu Item', 'Get one dish with variants, add-ons and server prices.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"productId":{"type":"string"}},"required":["productId"]}'::jsonb, '{"type":"object"}'::jsonb, 15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_cart_add_item', 'Add Restaurant Cart Item', 'Add a dish to the restaurant cart using the Phase 4 cart engine.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"productId":{"type":"string"},"quantity":{"type":"number"},"variantId":{"type":"string"},"modifierIds":{"type":"array"},"specialInstructions":{"type":"string"}},"required":["productId"]}'::jsonb, '{"type":"object"}'::jsonb, 20000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_cart_update_item', 'Update Restaurant Cart Item', 'Update quantity, variant, add-ons or instructions of one cart line.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"itemId":{"type":"string"},"quantity":{"type":"number"},"variantId":{"type":"string"},"modifierIds":{"type":"array"},"specialInstructions":{"type":"string"}},"required":["itemId"]}'::jsonb, '{"type":"object"}'::jsonb, 20000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_cart_remove_item', 'Remove Restaurant Cart Item', 'Remove one line from the restaurant cart.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"itemId":{"type":"string"}},"required":["itemId"]}'::jsonb, '{"type":"object"}'::jsonb, 15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_cart_summary', 'Restaurant Cart Summary', 'Return the server-priced restaurant cart. Never invent totals.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{}}'::jsonb, '{"type":"object"}'::jsonb, 15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_set_fulfillment', 'Set Restaurant Fulfillment', 'Choose pickup or delivery. Delivery needs a branch zone and address.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"method":{"type":"string"},"deliveryZoneId":{"type":"string"},"deliveryAddress":{"type":"string"},"deliveryCity":{"type":"string"}},"required":["method"]}'::jsonb, '{"type":"object"}'::jsonb, 20000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_set_guest_contact', 'Set Restaurant Guest Contact', 'Save guest contact details. Does not look up or merge CRM customers.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"name":{"type":"string"},"phone":{"type":"string"},"email":{"type":"string"}}}'::jsonb, '{"type":"object"}'::jsonb, 15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_set_language', 'Set Restaurant Menu Language', 'Set Arabic, English or German. The cart is kept.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"language":{"type":"string"}},"required":["language"]}'::jsonb, '{"type":"object"}'::jsonb, 15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_confirm_order', 'Confirm Restaurant Order', 'Place the restaurant order only after explicit customer confirmation. Payment is cash when the branch allows it.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"customerConfirmed":{"type":"boolean"}},"required":["customerConfirmed"]}'::jsonb, '{"type":"object"}'::jsonb, 30000, '{"maxAttempts":1,"backoffMs":500}'::jsonb)
on conflict (key) do update
set
  display_name = excluded.display_name,
  description = excluded.description,
  category = excluded.category,
  is_enabled = excluded.is_enabled,
  required_permissions = excluded.required_permissions,
  supported_states = excluded.supported_states,
  input_schema = excluded.input_schema,
  output_schema = excluded.output_schema,
  timeout_ms = excluded.timeout_ms,
  retry_policy = excluded.retry_policy,
  updated_at = now();

revoke all on function public.restaurant_channel_ordering_list() from public, anon;
revoke all on function public.restaurant_channel_ordering_save(uuid, boolean, text, uuid) from public, anon;
revoke all on function public.restaurant_social_menu(uuid, uuid, text) from public, anon;
revoke all on function public.restaurant_social_context_get(uuid) from public, anon, authenticated;
revoke all on function public.restaurant_social_context_upsert(uuid, uuid, uuid, text, text, uuid, uuid, text, uuid, boolean) from public, anon, authenticated;

grant execute on function public.restaurant_channel_ordering_list() to authenticated, service_role;
grant execute on function public.restaurant_channel_ordering_save(uuid, boolean, text, uuid) to authenticated, service_role;
grant execute on function public.restaurant_social_menu(uuid, uuid, text) to authenticated, service_role;
grant execute on function public.restaurant_social_context_get(uuid) to service_role;
grant execute on function public.restaurant_social_context_upsert(uuid, uuid, uuid, text, text, uuid, uuid, text, uuid, boolean) to service_role;

do $$
begin
  if to_regclass('public.restaurant_channel_ordering') is null
     or to_regclass('public.restaurant_social_order_contexts') is null then
    raise exception '538 fail-closed: social ordering tables missing';
  end if;

  if has_table_privilege('anon', 'public.restaurant_channel_ordering', 'select')
     or has_table_privilege('anon', 'public.restaurant_channel_ordering', 'insert')
     or has_table_privilege('authenticated', 'public.restaurant_channel_ordering', 'insert')
     or has_table_privilege('authenticated', 'public.restaurant_channel_ordering', 'update')
     or has_table_privilege('authenticated', 'public.restaurant_channel_ordering', 'delete') then
    raise exception '538 fail-closed: channel ordering is written through its RPC only';
  end if;

  if has_table_privilege('anon', 'public.restaurant_social_order_contexts', 'select')
     or has_table_privilege('anon', 'public.restaurant_social_order_contexts', 'insert')
     or has_table_privilege('anon', 'public.restaurant_social_order_contexts', 'update')
     or has_table_privilege('anon', 'public.restaurant_social_order_contexts', 'delete')
     or has_table_privilege('authenticated', 'public.restaurant_social_order_contexts', 'select')
     or has_table_privilege('authenticated', 'public.restaurant_social_order_contexts', 'insert')
     or has_table_privilege('authenticated', 'public.restaurant_social_order_contexts', 'update')
     or has_table_privilege('authenticated', 'public.restaurant_social_order_contexts', 'delete')
     or exists (
       select 1
       from pg_policies
       where schemaname = 'public'
         and tablename = 'restaurant_social_order_contexts'
     ) then
    raise exception '538 fail-closed: social order contexts are service_role only';
  end if;

  if not has_table_privilege('service_role', 'public.restaurant_channel_ordering', 'insert')
     or not has_table_privilege('service_role', 'public.restaurant_social_order_contexts', 'insert') then
    raise exception '538 fail-closed: service_role must write social ordering tables';
  end if;

  if not has_function_privilege('service_role', 'public.restaurant_channel_ordering_list()', 'execute')
     or not has_function_privilege('service_role', 'public.restaurant_channel_ordering_save(uuid, boolean, text, uuid)', 'execute')
     or not has_function_privilege('service_role', 'public.restaurant_social_menu(uuid, uuid, text)', 'execute')
     or not has_function_privilege('service_role', 'public.restaurant_social_context_get(uuid)', 'execute')
     or not has_function_privilege('service_role', 'public.restaurant_social_context_upsert(uuid, uuid, uuid, text, text, uuid, uuid, text, uuid, boolean)', 'execute') then
    raise exception '538 fail-closed: social ordering RPCs must be executable by service_role';
  end if;

  if has_function_privilege('anon', 'public.restaurant_social_menu(uuid, uuid, text)', 'execute')
     or has_function_privilege('anon', 'public.restaurant_channel_ordering_list()', 'execute')
     or has_function_privilege('anon', 'public.restaurant_channel_ordering_save(uuid, boolean, text, uuid)', 'execute')
     or has_function_privilege('anon', 'public.restaurant_social_context_get(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.restaurant_social_context_get(uuid)', 'execute')
     or has_function_privilege('anon', 'public.restaurant_social_context_upsert(uuid, uuid, uuid, text, text, uuid, uuid, text, uuid, boolean)', 'execute')
     or has_function_privilege('authenticated', 'public.restaurant_social_context_upsert(uuid, uuid, uuid, text, text, uuid, uuid, text, uuid, boolean)', 'execute') then
    raise exception '538 fail-closed: social ordering RPC grants are too wide';
  end if;
end $$;
