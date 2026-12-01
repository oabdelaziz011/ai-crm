-- =============================================================================
-- FORWARD MIGRATION — ValueOR Website / Web Chat / Catalog Tax Cloud Repair
-- Version: 20261118144500
-- Tip must be newer than remote numeric tip 20260728222949.
-- Purpose: single forward apply for Production hole (398–424 never recorded).
-- Excludes: 410, 418, 419, 421, 423, 434, 447.
-- Order preserves 416 catalog RLS before 420 tax-aware enforce/RPC replace.
-- =============================================================================

-- >>>>> BEGIN SOURCE 398_web_presence_entitlements.sql <<<<<
-- =============================================================================
-- 398 — Web Presence entitlements + RBAC (Phase 1 foundation)
-- =============================================================================
-- Feature codes:
--   web_presence_page — Business Page (public page config)
--   web_chat_widget   — public Web Chat widget (dedicated channel identity)
-- Permissions:
--   web_presence.view   — view Web Presence page + widget configuration
--   web_presence.manage — edit Web Presence page + widget configuration
--
-- Does NOT:
--   - grant any company entitlement (no plan_features / company_feature_overrides)
--   - attach any entitlement to the generic web_chat channel key (stays
--     non-commercial; internal AI chat unaffected)
--   - expose anything publicly
-- =============================================================================

insert into public.feature_definitions (
  code, category, label, description, default_enabled, is_billable, requires_subscription, sort_order, is_active
)
values
  (
    'web_presence_page',
    'sales',
    'Business Page',
    'Company public Business Page configuration (Web Presence).',
    false,
    true,
    true,
    76,
    true
  ),
  (
    'web_chat_widget',
    'channels',
    'Web Chat Widget',
    'Public website chat widget on a dedicated company channel (Web Presence). Separate from the internal web_chat channel.',
    false,
    true,
    true,
    197,
    true
  )
on conflict (code) do update
set category = excluded.category,
    label = excluded.label,
    description = excluded.description,
    default_enabled = excluded.default_enabled,
    is_billable = excluded.is_billable,
    requires_subscription = excluded.requires_subscription,
    sort_order = excluded.sort_order,
    is_active = excluded.is_active;

insert into public.feature_flags (feature_code, label, is_globally_enabled)
select v.code, v.label, true
from (values
  ('web_presence_page', 'Business Page'),
  ('web_chat_widget', 'Web Chat Widget')
) as v(code, label)
where not exists (select 1 from public.feature_flags f where f.feature_code = v.code);

insert into public.permissions (code, category, module, action, description)
values
  ('web_presence.view', 'Web Presence', 'Web Presence', 'View', 'View Web Presence Business Page and Web Chat widget configuration'),
  ('web_presence.manage', 'Web Presence', 'Web Presence', 'Manage', 'Configure Web Presence Business Page and Web Chat widget')
on conflict (code) do update
set category = excluded.category,
    module = excluded.module,
    action = excluded.action,
    description = excluded.description,
    updated_at = now();

insert into public.feature_definition_permissions (feature_code, permission_code)
values
  ('web_presence_page', 'web_presence.view'),
  ('web_presence_page', 'web_presence.manage'),
  ('web_chat_widget', 'web_presence.view'),
  ('web_chat_widget', 'web_presence.manage')
on conflict (feature_code, permission_code) do nothing;

insert into public.platform_role_template_permissions (template_key, permission_code)
select v.template_key, v.permission_code
from (
  values
    ('admin', 'web_presence.view'),
    ('admin', 'web_presence.manage'),
    ('manager', 'web_presence.view')
) as v(template_key, permission_code)
where exists (select 1 from public.permissions p where p.code = v.permission_code)
on conflict (template_key, permission_code) do nothing;

-- Existing company system Admin roles (same targeting as 365).
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
cross join public.permissions p
where r.company_id is not null
  and r.is_system is true
  and (
    r.name ilike '%admin%'
    or coalesce(r.description, '') ilike '%administrator%'
    or coalesce(r.template_key, '') = 'admin'
  )
  and p.code in ('web_presence.view', 'web_presence.manage')
on conflict do nothing;

do $$
declare
  v_missing integer;
begin
  select count(*)::int into v_missing
  from (values ('web_presence_page'), ('web_chat_widget')) as required(code)
  where not exists (select 1 from public.feature_definitions f where f.code = required.code);
  if v_missing <> 0 then
    raise exception '398 fail-closed: missing Web Presence feature definitions';
  end if;

  select count(*)::int into v_missing
  from (values ('web_presence.view'), ('web_presence.manage')) as required(code)
  where not exists (select 1 from public.permissions p where p.code = required.code);
  if v_missing <> 0 then
    raise exception '398 fail-closed: missing Web Presence permissions';
  end if;

  if internal.resolve_channel_commercial_feature_code('web_chat') is not null
     or not internal.is_noncommercial_channel_catalog_key('web_chat') then
    raise exception '398 fail-closed: web_chat must remain non-commercial';
  end if;
end $$;

-- >>>>> END SOURCE 398_web_presence_entitlements.sql <<<<<

-- >>>>> BEGIN SOURCE 399_web_presence_data_foundation.sql <<<<<
-- =============================================================================
-- 399 — Web Presence data foundation (Phase 1, staff-only, no public exposure)
-- =============================================================================
-- Tables (company-scoped, authenticated staff RLS, suspended lock, no anon):
--   web_presence_pages         — "what is visible" config; slug stays owned by
--                                customer_portal_settings (referenced, not copied)
--   web_chat_widgets           — public widget identity on a dedicated
--                                company_channels row (provider valueor.web_widget)
--   web_chat_visitor_sessions  — visitor sessions; token stored as SHA-256 hash only
--
-- Channel foundation:
--   - dedicated rows reuse the web_chat catalog key with provider
--     'valueor.web_widget'; generic.web_chat / internal AI chat unchanged
--   - widget channel rows can never be the company default and cannot be
--     enabled/activated in this phase (no inbox, no dispatch, no public traffic)
--
-- Does NOT: create public RPCs/endpoints, grant anon anything, change the
-- web_chat catalog, channel commercial mapping, portal slug namespace, or any
-- Meta / Email / SMS behavior.
-- =============================================================================

-- ── Helpers ─────────────────────────────────────────────────────────────────

create or replace function internal.web_presence_access(
  p_company_id uuid,
  p_feature_code text,
  p_manage boolean
)
returns boolean
language sql
stable
security definer
set search_path to internal, public
as $$
  select
    auth.role() = 'authenticated'
    and (
      public.is_super_admin()
      or (
        p_company_id is not null
        and public.is_feature_enabled(p_company_id, p_feature_code)
        and (
          internal.company_has_permission(p_company_id, 'web_presence.manage')
          or (
            not p_manage
            and internal.company_has_permission(p_company_id, 'web_presence.view')
          )
        )
      )
    );
$$;

comment on function internal.web_presence_access(uuid, text, boolean) is
  'Web Presence staff gate: tenant + RBAC (web_presence.view/manage) + table feature (web_presence_page / web_chat_widget). Super-admin bypass.';

revoke all on function internal.web_presence_access(uuid, text, boolean) from public, anon;
grant execute on function internal.web_presence_access(uuid, text, boolean) to authenticated, service_role;

create or replace function internal.web_chat_origin_valid(p_origin text)
returns boolean
language sql
immutable
set search_path to internal, public
as $$
  select p_origin is not null
    and char_length(p_origin) <= 253
    and (
      p_origin ~ '^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:[0-9]{1,5})?$'
      or p_origin ~ '^http://(localhost|127\.0\.0\.1)(:[0-9]{1,5})?$'
    );
$$;

create or replace function internal.web_chat_origins_valid(p_origins text[])
returns boolean
language sql
immutable
set search_path to internal, public
as $$
  select coalesce(cardinality(p_origins), 0) <= 50
    and not exists (
      select 1 from unnest(coalesce(p_origins, '{}'::text[])) as o(origin)
      where not internal.web_chat_origin_valid(o.origin)
    );
$$;

revoke all on function internal.web_chat_origin_valid(text) from public, anon;
revoke all on function internal.web_chat_origins_valid(text[]) from public, anon;
grant execute on function internal.web_chat_origin_valid(text) to authenticated, service_role;
grant execute on function internal.web_chat_origins_valid(text[]) to authenticated, service_role;

create or replace function internal.web_chat_generate_public_key()
returns text
language sql
volatile
set search_path to internal, public, extensions
as $$
  select 'wcw_' || encode(extensions.gen_random_bytes(24), 'hex');
$$;

revoke all on function internal.web_chat_generate_public_key() from public, anon;
grant execute on function internal.web_chat_generate_public_key() to authenticated, service_role;

create or replace function internal.web_chat_visitor_token_hash(p_token text)
returns text
language sql
immutable
set search_path to internal, public, extensions
as $$
  select encode(extensions.digest(p_token, 'sha256'), 'hex');
$$;

comment on function internal.web_chat_visitor_token_hash(text) is
  'SHA-256 hex of a raw visitor token. Raw tokens are never persisted.';

revoke all on function internal.web_chat_visitor_token_hash(text) from public, anon, authenticated;
grant execute on function internal.web_chat_visitor_token_hash(text) to service_role;

-- ── Dedicated widget channel guard (company_channels) ──────────────────────

create or replace function internal.guard_web_widget_company_channel()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_key text;
begin
  if tg_op = 'UPDATE'
     and old.provider is distinct from new.provider
     and (old.provider = 'valueor.web_widget' or new.provider = 'valueor.web_widget') then
    raise exception 'Web widget channel provider is immutable';
  end if;

  if new.provider is distinct from 'valueor.web_widget' then
    return new;
  end if;

  select ch.key into v_key
  from public.communication_channels ch
  where ch.id = new.channel_id;

  if v_key is distinct from 'web_chat' then
    raise exception 'Web widget channel must use the web_chat catalog key';
  end if;

  if new.is_default then
    raise exception 'Web widget channel cannot be the default company channel';
  end if;

  if new.is_enabled or new.status = 'active' then
    raise exception 'Web widget channel activation is not available';
  end if;

  return new;
end;
$$;

drop trigger if exists company_channels_guard_web_widget on public.company_channels;
create trigger company_channels_guard_web_widget
  before insert or update on public.company_channels
  for each row execute function internal.guard_web_widget_company_channel();

-- ── web_chat_widgets ────────────────────────────────────────────────────────

create table if not exists public.web_chat_widgets (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  company_channel_id uuid not null references public.company_channels(id) on delete restrict,
  public_key text not null,
  name text not null default 'Website chat',
  enabled boolean not null default false,
  allowed_origins text[] not null default '{}'::text[],
  theme jsonb not null default '{}'::jsonb,
  config jsonb not null default '{}'::jsonb,
  greeting text not null default '',
  ai_employee_id uuid references public.ai_employees(id) on delete set null,
  contact_capture_policy text not null default 'optional'
    check (contact_capture_policy in ('disabled', 'optional', 'required')),
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint web_chat_widgets_public_key_format check (public_key ~ '^wcw_[0-9a-f]{48}$'),
  constraint web_chat_widgets_name_len check (char_length(btrim(name)) between 1 and 120),
  constraint web_chat_widgets_greeting_len check (char_length(greeting) <= 1000),
  constraint web_chat_widgets_origins_valid check (internal.web_chat_origins_valid(allowed_origins)),
  constraint web_chat_widgets_theme_object check (jsonb_typeof(theme) = 'object'),
  constraint web_chat_widgets_config_object check (jsonb_typeof(config) = 'object')
);

comment on table public.web_chat_widgets is
  'Web Presence public chat widget identity. public_key is random and public (never company_id). Staff-only in Phase 1.';

create unique index if not exists idx_web_chat_widgets_public_key
  on public.web_chat_widgets (public_key);
create unique index if not exists idx_web_chat_widgets_company_channel
  on public.web_chat_widgets (company_channel_id);
create index if not exists idx_web_chat_widgets_company
  on public.web_chat_widgets (company_id);

drop trigger if exists web_chat_widgets_updated_at on public.web_chat_widgets;
create trigger web_chat_widgets_updated_at
  before update on public.web_chat_widgets
  for each row execute function public.set_updated_at();

create or replace function internal.web_chat_widgets_guard_immutables()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    new.public_key := internal.web_chat_generate_public_key();
    return new;
  end if;

  if new.company_id is distinct from old.company_id then
    raise exception 'web_chat_widgets.company_id is immutable';
  end if;
  if new.company_channel_id is distinct from old.company_channel_id then
    raise exception 'web_chat_widgets.company_channel_id is immutable';
  end if;
  if new.public_key is distinct from old.public_key
     and current_user in ('authenticated', 'anon') then
    raise exception 'web_chat_widgets.public_key cannot be changed by clients';
  end if;
  return new;
end;
$$;

drop trigger if exists web_chat_widgets_guard_immutables on public.web_chat_widgets;
create trigger web_chat_widgets_guard_immutables
  before insert or update on public.web_chat_widgets
  for each row execute function internal.web_chat_widgets_guard_immutables();

create or replace function internal.web_chat_widgets_validate_refs()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_channel_company uuid;
  v_channel_key text;
  v_channel_provider text;
  v_channel_deleted timestamptz;
  v_employee_company uuid;
  v_employee_status text;
  v_employee_deleted timestamptz;
begin
  select cc.company_id, ch.key, cc.provider, cc.deleted_at
    into v_channel_company, v_channel_key, v_channel_provider, v_channel_deleted
  from public.company_channels cc
  join public.communication_channels ch on ch.id = cc.channel_id
  where cc.id = new.company_channel_id;

  if v_channel_company is null or v_channel_company is distinct from new.company_id then
    raise exception 'Widget channel must belong to the same company';
  end if;
  if v_channel_key is distinct from 'web_chat'
     or v_channel_provider is distinct from 'valueor.web_widget' then
    raise exception 'Widget channel must be a dedicated valueor.web_widget channel';
  end if;
  if v_channel_deleted is not null then
    raise exception 'Widget channel is deleted';
  end if;

  if new.ai_employee_id is not null
     and (tg_op = 'INSERT' or new.ai_employee_id is distinct from old.ai_employee_id) then
    select e.company_id, e.status, e.deleted_at
      into v_employee_company, v_employee_status, v_employee_deleted
    from public.ai_employees e
    where e.id = new.ai_employee_id;

    if v_employee_company is null or v_employee_company is distinct from new.company_id then
      raise exception 'AI Employee must belong to the same company';
    end if;
    if v_employee_deleted is not null or v_employee_status = 'archived' then
      raise exception 'AI Employee is not available';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists web_chat_widgets_validate_refs on public.web_chat_widgets;
create trigger web_chat_widgets_validate_refs
  before insert or update on public.web_chat_widgets
  for each row execute function internal.web_chat_widgets_validate_refs();

-- ── web_presence_pages ──────────────────────────────────────────────────────

create table if not exists public.web_presence_pages (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null unique references public.companies(id) on delete cascade,
  portal_settings_id uuid references public.customer_portal_settings(id) on delete set null,
  enabled boolean not null default false,
  published boolean not null default false,
  sections jsonb not null default '{
    "about": true,
    "services": true,
    "hours": true,
    "location": true,
    "contact": true,
    "chat": false,
    "booking": false
  }'::jsonb,
  headline_override text,
  description_override text,
  cover_image_url text,
  social_links jsonb not null default '[]'::jsonb,
  contact_form jsonb not null default '{"enabled": false}'::jsonb,
  widget_id uuid references public.web_chat_widgets(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint web_presence_pages_published_requires check (
    not published or (enabled and portal_settings_id is not null)
  ),
  constraint web_presence_pages_sections_object check (jsonb_typeof(sections) = 'object'),
  constraint web_presence_pages_contact_form_object check (jsonb_typeof(contact_form) = 'object'),
  constraint web_presence_pages_social_links_array check (
    jsonb_typeof(social_links) = 'array' and jsonb_array_length(social_links) <= 20
  ),
  constraint web_presence_pages_headline_len check (
    headline_override is null or char_length(headline_override) <= 160
  ),
  constraint web_presence_pages_description_len check (
    description_override is null or char_length(description_override) <= 2000
  ),
  constraint web_presence_pages_cover_url check (
    cover_image_url is null
    or (char_length(cover_image_url) <= 2048 and cover_image_url ~ '^https://')
  )
);

comment on table public.web_presence_pages is
  'Business Page visibility config. Slug is owned by customer_portal_settings (referenced via portal_settings_id). Company facts are read from source tables, not copied. Staff-only in Phase 1.';

create index if not exists idx_web_presence_pages_widget
  on public.web_presence_pages (widget_id) where widget_id is not null;

drop trigger if exists web_presence_pages_updated_at on public.web_presence_pages;
create trigger web_presence_pages_updated_at
  before update on public.web_presence_pages
  for each row execute function public.set_updated_at();

create or replace function internal.web_presence_pages_validate_refs()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and new.company_id is distinct from old.company_id then
    raise exception 'web_presence_pages.company_id is immutable';
  end if;

  if new.portal_settings_id is not null and not exists (
    select 1 from public.customer_portal_settings s
    where s.id = new.portal_settings_id and s.company_id = new.company_id
  ) then
    raise exception 'Portal settings (slug) must belong to the same company';
  end if;

  if new.widget_id is not null and not exists (
    select 1 from public.web_chat_widgets w
    where w.id = new.widget_id and w.company_id = new.company_id
  ) then
    raise exception 'Widget must belong to the same company';
  end if;

  return new;
end;
$$;

drop trigger if exists web_presence_pages_validate_refs on public.web_presence_pages;
create trigger web_presence_pages_validate_refs
  before insert or update on public.web_presence_pages
  for each row execute function internal.web_presence_pages_validate_refs();

-- ── web_chat_visitor_sessions ───────────────────────────────────────────────

create table if not exists public.web_chat_visitor_sessions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  widget_id uuid not null references public.web_chat_widgets(id) on delete cascade,
  token_hash text not null,
  visitor_id text not null,
  conversation_id uuid references public.conversations(id) on delete set null,
  contact_name text,
  contact_email text,
  contact_phone text,
  verification_status text not null default 'unverified'
    check (verification_status in ('unverified', 'pending', 'verified')),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  blocked boolean not null default false,
  blocked_reason text,
  ip_hash text,
  user_agent_hash text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint web_chat_visitor_sessions_token_hash_sha256 check (token_hash ~ '^[0-9a-f]{64}$'),
  constraint web_chat_visitor_sessions_visitor_id_len check (char_length(visitor_id) between 16 and 128),
  constraint web_chat_visitor_sessions_ip_hash_sha256 check (ip_hash is null or ip_hash ~ '^[0-9a-f]{64}$'),
  constraint web_chat_visitor_sessions_ua_hash_sha256 check (
    user_agent_hash is null or user_agent_hash ~ '^[0-9a-f]{64}$'
  ),
  constraint web_chat_visitor_sessions_contact_len check (
    (contact_name is null or char_length(contact_name) <= 200)
    and (contact_email is null or char_length(contact_email) <= 320)
    and (contact_phone is null or char_length(contact_phone) <= 32)
  ),
  constraint web_chat_visitor_sessions_blocked_reason_len check (
    blocked_reason is null or char_length(blocked_reason) <= 500
  ),
  constraint web_chat_visitor_sessions_expiry check (expires_at > created_at)
);

comment on table public.web_chat_visitor_sessions is
  'Web Chat visitor sessions. token_hash = SHA-256 of a server-issued token; raw tokens are never stored. IP/UA stored only as hashes. No customer linking.';
comment on column public.web_chat_visitor_sessions.token_hash is
  'SHA-256 hex (internal.web_chat_visitor_token_hash). Never the raw token.';

create unique index if not exists idx_web_chat_visitor_sessions_token_hash
  on public.web_chat_visitor_sessions (token_hash);
create index if not exists idx_web_chat_visitor_sessions_widget
  on public.web_chat_visitor_sessions (company_id, widget_id, last_seen_at desc);
create index if not exists idx_web_chat_visitor_sessions_conversation
  on public.web_chat_visitor_sessions (conversation_id) where conversation_id is not null;

drop trigger if exists web_chat_visitor_sessions_updated_at on public.web_chat_visitor_sessions;
create trigger web_chat_visitor_sessions_updated_at
  before update on public.web_chat_visitor_sessions
  for each row execute function public.set_updated_at();

create or replace function internal.web_chat_visitor_sessions_validate_refs()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_widget_channel uuid;
  v_conv_company uuid;
  v_conv_channel_type text;
  v_conv_channel uuid;
begin
  if tg_op = 'UPDATE' then
    if new.company_id is distinct from old.company_id
       or new.widget_id is distinct from old.widget_id
       or new.token_hash is distinct from old.token_hash
       or new.visitor_id is distinct from old.visitor_id then
      raise exception 'Visitor session identity columns are immutable';
    end if;
  end if;

  select w.company_channel_id into v_widget_channel
  from public.web_chat_widgets w
  where w.id = new.widget_id and w.company_id = new.company_id;

  if v_widget_channel is null then
    raise exception 'Visitor session widget must belong to the same company';
  end if;

  if new.conversation_id is not null
     and (tg_op = 'INSERT' or new.conversation_id is distinct from old.conversation_id) then
    select c.company_id, c.channel_type, c.company_channel_id
      into v_conv_company, v_conv_channel_type, v_conv_channel
    from public.conversations c
    where c.id = new.conversation_id;

    if v_conv_company is null or v_conv_company is distinct from new.company_id then
      raise exception 'Visitor session conversation must belong to the same company';
    end if;
    if v_conv_channel_type is distinct from 'web_chat'
       or v_conv_channel is distinct from v_widget_channel then
      raise exception 'Visitor session conversation must use the widget channel';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists web_chat_visitor_sessions_validate_refs on public.web_chat_visitor_sessions;
create trigger web_chat_visitor_sessions_validate_refs
  before insert or update on public.web_chat_visitor_sessions
  for each row execute function internal.web_chat_visitor_sessions_validate_refs();

-- ── RLS ─────────────────────────────────────────────────────────────────────

alter table public.web_presence_pages enable row level security;
alter table public.web_chat_widgets enable row level security;
alter table public.web_chat_visitor_sessions enable row level security;

revoke all on public.web_presence_pages from public, anon, authenticated;
revoke all on public.web_chat_widgets from public, anon, authenticated;
revoke all on public.web_chat_visitor_sessions from public, anon, authenticated;

grant select, insert, update, delete on public.web_presence_pages to authenticated;
grant select, insert, update, delete on public.web_chat_widgets to authenticated;
grant select on public.web_chat_visitor_sessions to authenticated;
grant update (blocked, blocked_reason) on public.web_chat_visitor_sessions to authenticated;

grant all on public.web_presence_pages to service_role;
grant all on public.web_chat_widgets to service_role;
grant all on public.web_chat_visitor_sessions to service_role;

-- web_presence_pages
drop policy if exists web_presence_pages_select on public.web_presence_pages;
create policy web_presence_pages_select on public.web_presence_pages
  for select to authenticated
  using (internal.web_presence_access(company_id, 'web_presence_page', false));

drop policy if exists web_presence_pages_insert on public.web_presence_pages;
create policy web_presence_pages_insert on public.web_presence_pages
  for insert to authenticated
  with check (internal.web_presence_access(company_id, 'web_presence_page', true));

drop policy if exists web_presence_pages_update on public.web_presence_pages;
create policy web_presence_pages_update on public.web_presence_pages
  for update to authenticated
  using (internal.web_presence_access(company_id, 'web_presence_page', true))
  with check (internal.web_presence_access(company_id, 'web_presence_page', true));

drop policy if exists web_presence_pages_delete on public.web_presence_pages;
create policy web_presence_pages_delete on public.web_presence_pages
  for delete to authenticated
  using (internal.web_presence_access(company_id, 'web_presence_page', true));

drop policy if exists rls_workspace_lock_suspended_web_presence_pages on public.web_presence_pages;
create policy rls_workspace_lock_suspended_web_presence_pages on public.web_presence_pages
  as restrictive for all to authenticated
  using (public.company_workspace_unlocked(company_id))
  with check (public.company_workspace_unlocked(company_id));

-- web_chat_widgets
drop policy if exists web_chat_widgets_select on public.web_chat_widgets;
create policy web_chat_widgets_select on public.web_chat_widgets
  for select to authenticated
  using (internal.web_presence_access(company_id, 'web_chat_widget', false));

drop policy if exists web_chat_widgets_insert on public.web_chat_widgets;
create policy web_chat_widgets_insert on public.web_chat_widgets
  for insert to authenticated
  with check (internal.web_presence_access(company_id, 'web_chat_widget', true));

drop policy if exists web_chat_widgets_update on public.web_chat_widgets;
create policy web_chat_widgets_update on public.web_chat_widgets
  for update to authenticated
  using (internal.web_presence_access(company_id, 'web_chat_widget', true))
  with check (internal.web_presence_access(company_id, 'web_chat_widget', true));

drop policy if exists web_chat_widgets_delete on public.web_chat_widgets;
create policy web_chat_widgets_delete on public.web_chat_widgets
  for delete to authenticated
  using (internal.web_presence_access(company_id, 'web_chat_widget', true));

drop policy if exists rls_workspace_lock_suspended_web_chat_widgets on public.web_chat_widgets;
create policy rls_workspace_lock_suspended_web_chat_widgets on public.web_chat_widgets
  as restrictive for all to authenticated
  using (public.company_workspace_unlocked(company_id))
  with check (public.company_workspace_unlocked(company_id));

-- web_chat_visitor_sessions (staff read + block only; inserts are service-side)
drop policy if exists web_chat_visitor_sessions_select on public.web_chat_visitor_sessions;
create policy web_chat_visitor_sessions_select on public.web_chat_visitor_sessions
  for select to authenticated
  using (internal.web_presence_access(company_id, 'web_chat_widget', false));

drop policy if exists web_chat_visitor_sessions_update on public.web_chat_visitor_sessions;
create policy web_chat_visitor_sessions_update on public.web_chat_visitor_sessions
  for update to authenticated
  using (internal.web_presence_access(company_id, 'web_chat_widget', true))
  with check (internal.web_presence_access(company_id, 'web_chat_widget', true));

drop policy if exists rls_workspace_lock_suspended_web_chat_visitor_sessions on public.web_chat_visitor_sessions;
create policy rls_workspace_lock_suspended_web_chat_visitor_sessions on public.web_chat_visitor_sessions
  as restrictive for all to authenticated
  using (public.company_workspace_unlocked(company_id))
  with check (public.company_workspace_unlocked(company_id));

-- ── Staff provisioning (dedicated channel + widget, both disabled) ─────────

create or replace function public.web_presence_provision_widget(
  p_company_id uuid,
  p_name text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_catalog_id uuid;
  v_channel_id uuid;
  v_widget_id uuid;
  v_name text := coalesce(nullif(btrim(coalesce(p_name, '')), ''), 'Website chat');
begin
  if p_company_id is null then
    raise exception 'company_id is required';
  end if;

  if auth.role() is distinct from 'service_role' then
    if not internal.web_presence_access(p_company_id, 'web_chat_widget', true)
       or not public.company_workspace_unlocked(p_company_id) then
      raise exception 'Forbidden';
    end if;
  end if;

  select ch.id into v_catalog_id
  from public.communication_channels ch
  where ch.key = 'web_chat' and ch.is_active = true
  limit 1;

  if v_catalog_id is null then
    raise exception 'web_chat catalog channel unavailable';
  end if;

  insert into public.company_channels (
    company_id, channel_id, display_name, status, provider, configuration, is_default, is_enabled
  ) values (
    p_company_id,
    v_catalog_id,
    left(v_name, 120),
    'pending',
    'valueor.web_widget',
    jsonb_build_object('surface', 'public_web_widget'),
    false,
    false
  )
  returning id into v_channel_id;

  insert into public.web_chat_widgets (company_id, company_channel_id, name)
  values (p_company_id, v_channel_id, left(v_name, 120))
  returning id into v_widget_id;

  return v_widget_id;
end;
$$;

revoke all on function public.web_presence_provision_widget(uuid, text) from public, anon;
grant execute on function public.web_presence_provision_widget(uuid, text) to authenticated, service_role;

do $$
begin
  if has_table_privilege('anon', 'public.web_presence_pages', 'select')
     or has_table_privilege('anon', 'public.web_chat_widgets', 'select')
     or has_table_privilege('anon', 'public.web_chat_visitor_sessions', 'select') then
    raise exception '399 fail-closed: anon has access to Web Presence tables';
  end if;
  if internal.resolve_channel_commercial_feature_code('web_chat') is not null then
    raise exception '399 fail-closed: web_chat must remain non-commercial';
  end if;
end $$;

-- >>>>> END SOURCE 399_web_presence_data_foundation.sql <<<<<

-- >>>>> BEGIN SOURCE 400_web_chat_public_backend.sql <<<<<
-- =============================================================================
-- 400 — Public Web Chat backend (Phase 2, feature-gated, service-role only)
-- =============================================================================
-- Server-side primitives for /api/public/web-chat (api-server, service role):
--   - widget channel activation follows web_chat_widgets.enabled
--   - web_chat_message_submissions: idempotency ledger (session_id + client_message_id)
--   - web_chat_public_* RPCs: widget resolution + availability, visitor session
--     create/authorize, atomic conversation provisioning, message claim/complete,
--     AI-failure fallback message, visitor-safe message read
--
-- Every RPC is EXECUTE-granted to service_role only (never anon/authenticated).
-- Availability = widget enabled + dedicated channel enabled
--              + is_feature_enabled(company, 'web_chat_widget')
--              + internal.company_publicly_unlocked(company)
-- Conversations are created here (not via ChannelConversationPort.createConversation),
-- so no ConversationStarted smart-capture lead is created for anonymous visitors.
--
-- Does NOT: grant anon anything, change generic.web_chat / internal AI chat,
-- the web_chat catalog, channel commercial mapping, or Meta / Email / SMS.
-- =============================================================================

-- ── Widget channel guard: activation allowed (default + provider guards kept) ──

create or replace function internal.guard_web_widget_company_channel()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_key text;
begin
  if tg_op = 'UPDATE'
     and old.provider is distinct from new.provider
     and (old.provider = 'valueor.web_widget' or new.provider = 'valueor.web_widget') then
    raise exception 'Web widget channel provider is immutable';
  end if;

  if new.provider is distinct from 'valueor.web_widget' then
    return new;
  end if;

  select ch.key into v_key
  from public.communication_channels ch
  where ch.id = new.channel_id;

  if v_key is distinct from 'web_chat' then
    raise exception 'Web widget channel must use the web_chat catalog key';
  end if;

  if new.is_default then
    raise exception 'Web widget channel cannot be the default company channel';
  end if;

  return new;
end;
$$;

create or replace function internal.web_chat_widgets_sync_channel_state()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' or new.enabled is distinct from old.enabled then
    update public.company_channels cc
    set is_enabled = new.enabled,
        status = case when new.enabled then 'active' else 'pending' end
    where cc.id = new.company_channel_id
      and cc.company_id = new.company_id
      and cc.provider = 'valueor.web_widget'
      and (cc.is_enabled is distinct from new.enabled
           or cc.status is distinct from case when new.enabled then 'active' else 'pending' end);
  end if;
  return new;
end;
$$;

drop trigger if exists web_chat_widgets_sync_channel_state on public.web_chat_widgets;
create trigger web_chat_widgets_sync_channel_state
  after insert or update of enabled on public.web_chat_widgets
  for each row execute function internal.web_chat_widgets_sync_channel_state();

-- ── Helpers ─────────────────────────────────────────────────────────────────

create or replace function internal.web_chat_widget_available(p_widget_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, internal
as $$
  select p_widget_id is not null and exists (
    select 1
    from public.web_chat_widgets w
    join public.company_channels cc on cc.id = w.company_channel_id
    join public.communication_channels ch on ch.id = cc.channel_id
    where w.id = p_widget_id
      and w.enabled
      and cc.company_id = w.company_id
      and cc.provider = 'valueor.web_widget'
      and ch.key = 'web_chat'
      and cc.is_enabled
      and cc.deleted_at is null
      and internal.company_publicly_unlocked(w.company_id)
      and public.is_feature_enabled(w.company_id, 'web_chat_widget')
  );
$$;

comment on function internal.web_chat_widget_available(uuid) is
  'Public Web Chat availability: widget enabled + dedicated channel enabled + web_chat_widget entitlement + company not suspended. Evaluated on every public request.';

create or replace function internal.web_chat_widget_employee_id(p_widget_id uuid)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select e.id
  from public.web_chat_widgets w
  join public.ai_employees e on e.id = w.ai_employee_id
  where w.id = p_widget_id
    and e.company_id = w.company_id
    and e.status = 'published'
    and e.published_version_id is not null
    and e.deleted_at is null;
$$;

comment on function internal.web_chat_widget_employee_id(uuid) is
  'Only the AI Employee explicitly bound to the widget, same company, published, not deleted/archived. Never falls back to another employee.';

revoke all on function internal.web_chat_widget_available(uuid) from public, anon, authenticated;
revoke all on function internal.web_chat_widget_employee_id(uuid) from public, anon, authenticated;
grant execute on function internal.web_chat_widget_available(uuid) to service_role;
grant execute on function internal.web_chat_widget_employee_id(uuid) to service_role;

-- ── Idempotency ledger ──────────────────────────────────────────────────────

create table if not exists public.web_chat_message_submissions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  session_id uuid not null references public.web_chat_visitor_sessions(id) on delete cascade,
  client_message_id text not null,
  status text not null default 'processing'
    check (status in ('processing', 'completed', 'failed')),
  outcome text,
  incoming_message_id uuid references public.conversation_messages(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint web_chat_message_submissions_client_id_format
    check (client_message_id ~ '^[A-Za-z0-9_.:-]{8,100}$'),
  constraint web_chat_message_submissions_outcome_len
    check (outcome is null or char_length(outcome) <= 40),
  constraint web_chat_message_submissions_unique unique (session_id, client_message_id)
);

comment on table public.web_chat_message_submissions is
  'Public Web Chat idempotency ledger. One row per (session_id, client_message_id); prevents duplicate messages and duplicate AI runs. Not a message store.';

create index if not exists idx_web_chat_message_submissions_company
  on public.web_chat_message_submissions (company_id, created_at desc);

drop trigger if exists web_chat_message_submissions_updated_at on public.web_chat_message_submissions;
create trigger web_chat_message_submissions_updated_at
  before update on public.web_chat_message_submissions
  for each row execute function public.set_updated_at();

alter table public.web_chat_message_submissions enable row level security;
revoke all on public.web_chat_message_submissions from public, anon, authenticated;
grant select on public.web_chat_message_submissions to authenticated;
grant all on public.web_chat_message_submissions to service_role;

drop policy if exists web_chat_message_submissions_select on public.web_chat_message_submissions;
create policy web_chat_message_submissions_select on public.web_chat_message_submissions
  for select to authenticated
  using (internal.web_presence_access(company_id, 'web_chat_widget', false));

drop policy if exists rls_workspace_lock_suspended_web_chat_message_submissions on public.web_chat_message_submissions;
create policy rls_workspace_lock_suspended_web_chat_message_submissions on public.web_chat_message_submissions
  as restrictive for all to authenticated
  using (public.company_workspace_unlocked(company_id))
  with check (public.company_workspace_unlocked(company_id));

-- ── Public RPCs (service_role only) ─────────────────────────────────────────

create or replace function public.web_chat_public_resolve_widget(p_public_key text)
returns table (
  widget_id uuid,
  company_id uuid,
  company_channel_id uuid,
  allowed_origins text[],
  ai_employee_id uuid,
  greeting text,
  config jsonb
)
language sql
stable
security definer
set search_path = public, internal
as $$
  select w.id, w.company_id, w.company_channel_id, w.allowed_origins,
         internal.web_chat_widget_employee_id(w.id), w.greeting, w.config
  from public.web_chat_widgets w
  where p_public_key ~ '^wcw_[0-9a-f]{48}$'
    and w.public_key = p_public_key
    and internal.web_chat_widget_available(w.id);
$$;

create or replace function public.web_chat_public_create_session(
  p_widget_id uuid,
  p_token_hash text,
  p_visitor_id text,
  p_ip_hash text,
  p_user_agent_hash text,
  p_ttl_seconds integer,
  p_max_active_per_ip integer
)
returns uuid
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_active integer;
  v_id uuid;
  v_ttl integer := least(greatest(coalesce(p_ttl_seconds, 86400), 300), 604800);
  v_max integer := least(greatest(coalesce(p_max_active_per_ip, 5), 1), 100);
begin
  if not internal.web_chat_widget_available(p_widget_id) then
    raise exception 'web_chat_unavailable';
  end if;

  select w.company_id into v_company_id
  from public.web_chat_widgets w
  where w.id = p_widget_id;

  if p_ip_hash is not null then
    perform pg_advisory_xact_lock(hashtextextended(p_widget_id::text || ':' || p_ip_hash, 0));

    select count(*) into v_active
    from public.web_chat_visitor_sessions s
    where s.widget_id = p_widget_id
      and s.ip_hash = p_ip_hash
      and not s.blocked
      and s.expires_at > now();

    if v_active >= v_max then
      raise exception 'web_chat_session_limit';
    end if;
  end if;

  insert into public.web_chat_visitor_sessions (
    company_id, widget_id, token_hash, visitor_id, ip_hash, user_agent_hash, expires_at
  ) values (
    v_company_id, p_widget_id, p_token_hash, p_visitor_id, p_ip_hash, p_user_agent_hash,
    now() + make_interval(secs => v_ttl)
  )
  returning id into v_id;

  return v_id;
end;
$$;

create or replace function public.web_chat_public_resume_session(
  p_widget_id uuid,
  p_token_hash text
)
returns table (session_id uuid, expires_at timestamptz)
language plpgsql
security definer
set search_path = public, internal
as $$
#variable_conflict use_column
begin
  if not internal.web_chat_widget_available(p_widget_id) then
    return;
  end if;

  return query
  with touched as (
    update public.web_chat_visitor_sessions s
    set last_seen_at = now()
    where s.token_hash = p_token_hash
      and s.widget_id = p_widget_id
      and not s.blocked
      and s.expires_at > now()
    returning s.id, s.expires_at
  )
  select t.id, t.expires_at from touched t;
end;
$$;

create or replace function public.web_chat_public_authorize_session(
  p_session_id uuid,
  p_token_hash text
)
returns table (
  session_id uuid,
  company_id uuid,
  widget_id uuid,
  company_channel_id uuid,
  conversation_id uuid,
  allowed_origins text[],
  ai_employee_id uuid,
  config jsonb,
  available boolean
)
language sql
stable
security definer
set search_path = public, internal
as $$
  select s.id, s.company_id, s.widget_id, w.company_channel_id, s.conversation_id,
         w.allowed_origins, internal.web_chat_widget_employee_id(w.id), w.config,
         internal.web_chat_widget_available(w.id)
  from public.web_chat_visitor_sessions s
  join public.web_chat_widgets w on w.id = s.widget_id and w.company_id = s.company_id
  where s.id = p_session_id
    and s.token_hash = p_token_hash
    and not s.blocked
    and s.expires_at > now();
$$;

-- CORS preflight cannot carry the visitor token; returns origins only for an active
-- session on an available widget (unknown/expired/blocked → empty, same as not allowed).
create or replace function public.web_chat_public_session_allowed_origins(p_session_id uuid)
returns text[]
language sql
stable
security definer
set search_path = public, internal
as $$
  select coalesce((
    select w.allowed_origins
    from public.web_chat_visitor_sessions s
    join public.web_chat_widgets w on w.id = s.widget_id and w.company_id = s.company_id
    where s.id = p_session_id
      and not s.blocked
      and s.expires_at > now()
      and internal.web_chat_widget_available(w.id)
  ), '{}'::text[]);
$$;

create or replace function public.web_chat_public_ensure_conversation(p_session_id uuid)
returns table (conversation_id uuid, channel_session_id uuid, external_thread_id text)
language plpgsql
security definer
set search_path = public, internal
as $$
#variable_conflict use_column
declare
  v_session public.web_chat_visitor_sessions%rowtype;
  v_widget public.web_chat_widgets%rowtype;
  v_thread text;
  v_assistant_id uuid;
  v_employee_id uuid;
  v_employee record;
  v_metadata jsonb;
  v_conversation_id uuid;
  v_channel_session_id uuid;
begin
  select * into v_session
  from public.web_chat_visitor_sessions s
  where s.id = p_session_id
  for update;

  if not found or v_session.blocked or v_session.expires_at <= now() then
    raise exception 'web_chat_unavailable';
  end if;

  select * into v_widget
  from public.web_chat_widgets w
  where w.id = v_session.widget_id and w.company_id = v_session.company_id;

  if not found or not internal.web_chat_widget_available(v_widget.id) then
    raise exception 'web_chat_unavailable';
  end if;

  v_thread := 'webchat:' || v_session.id::text;

  if v_session.conversation_id is not null then
    select cs.id into v_channel_session_id
    from public.channel_sessions cs
    where cs.company_channel_id = v_widget.company_channel_id
      and cs.external_thread_id = v_thread;

    if v_channel_session_id is null then
      insert into public.channel_sessions (
        company_id, company_channel_id, conversation_id, channel_key, external_thread_id, sender_external_id
      ) values (
        v_session.company_id, v_widget.company_channel_id, v_session.conversation_id, 'web_chat', v_thread, v_thread
      )
      on conflict (company_channel_id, external_thread_id) do nothing
      returning id into v_channel_session_id;
    end if;

    return query select v_session.conversation_id, v_channel_session_id, v_thread;
    return;
  end if;

  select a.id into v_assistant_id
  from public.ai_assistant_settings a
  where a.company_id = v_session.company_id
    and a.deleted_at is null
  limit 1;

  if v_assistant_id is null then
    raise exception 'web_chat_unavailable';
  end if;

  v_employee_id := internal.web_chat_widget_employee_id(v_widget.id);

  v_metadata := jsonb_build_object(
    'externalThreadId', v_thread,
    'senderExternalId', v_thread,
    'publicWebChat', true,
    'channelProvider', 'valueor.web_widget',
    'webChatWidgetId', v_widget.id,
    'webChatVisitorSessionId', v_session.id,
    'channelIdentityStatus', 'anonymous_visitor',
    'trustedChannelCustomerId', null
  );

  if v_employee_id is not null then
    select e.id, e.published_version_id, coalesce(nullif(btrim(e.display_name), ''), e.name) as display_name
      into v_employee
    from public.ai_employees e
    where e.id = v_employee_id;

    v_metadata := v_metadata || jsonb_build_object(
      'aiEmployeeId', v_employee.id,
      'aiEmployeeVersionId', v_employee.published_version_id,
      'aiEmployeeDisplayName', v_employee.display_name,
      'aiEmployeeInboundSession', true
    );
  end if;

  insert into public.conversations (
    company_id, ai_assistant_id, channel_type, company_channel_id, external_thread_id, metadata
  ) values (
    v_session.company_id, v_assistant_id, 'web_chat', v_widget.company_channel_id, v_thread, v_metadata
  )
  returning id into v_conversation_id;

  insert into public.channel_sessions (
    company_id, company_channel_id, conversation_id, channel_key, external_thread_id, sender_external_id
  ) values (
    v_session.company_id, v_widget.company_channel_id, v_conversation_id, 'web_chat', v_thread, v_thread
  )
  on conflict (company_channel_id, external_thread_id)
    do update set conversation_id = excluded.conversation_id
  returning id into v_channel_session_id;

  update public.web_chat_visitor_sessions s
  set conversation_id = v_conversation_id,
      last_seen_at = now()
  where s.id = v_session.id;

  return query select v_conversation_id, v_channel_session_id, v_thread;
end;
$$;

create or replace function public.web_chat_public_claim_message(
  p_session_id uuid,
  p_client_message_id text
)
returns table (
  submission_id uuid,
  claimed boolean,
  status text,
  outcome text,
  incoming_message_id uuid
)
language plpgsql
security definer
set search_path = public, internal
as $$
#variable_conflict use_column
declare
  v_company_id uuid;
  v_row public.web_chat_message_submissions%rowtype;
begin
  select s.company_id into v_company_id
  from public.web_chat_visitor_sessions s
  where s.id = p_session_id;

  if v_company_id is null then
    raise exception 'web_chat_unavailable';
  end if;

  insert into public.web_chat_message_submissions (company_id, session_id, client_message_id)
  values (v_company_id, p_session_id, p_client_message_id)
  on conflict on constraint web_chat_message_submissions_unique do nothing
  returning * into v_row;

  if found then
    return query select v_row.id, true, v_row.status, v_row.outcome, v_row.incoming_message_id;
    return;
  end if;

  select * into v_row
  from public.web_chat_message_submissions m
  where m.session_id = p_session_id
    and m.client_message_id = p_client_message_id
  for update;

  -- Retry is only re-claimable after an unexpected failure or a crashed worker.
  if v_row.status = 'failed'
     or (v_row.status = 'processing' and v_row.updated_at < now() - interval '2 minutes') then
    update public.web_chat_message_submissions m
    set status = 'processing', outcome = null
    where m.id = v_row.id
    returning * into v_row;
    return query select v_row.id, true, v_row.status, v_row.outcome, v_row.incoming_message_id;
    return;
  end if;

  return query select v_row.id, false, v_row.status, v_row.outcome, v_row.incoming_message_id;
end;
$$;

create or replace function public.web_chat_public_complete_message(
  p_submission_id uuid,
  p_status text,
  p_outcome text,
  p_incoming_message_id uuid
)
returns void
language sql
security definer
set search_path = public, internal
as $$
  update public.web_chat_message_submissions m
  set status = case when p_status in ('completed', 'failed') then p_status else 'failed' end,
      outcome = left(p_outcome, 40),
      incoming_message_id = coalesce(
        (select cm.id
         from public.conversation_messages cm
         join public.web_chat_visitor_sessions s on s.id = m.session_id
         where cm.id = p_incoming_message_id
           and cm.conversation_id = s.conversation_id),
        m.incoming_message_id
      )
  where m.id = p_submission_id;
$$;

create or replace function public.web_chat_public_record_fallback(
  p_session_id uuid,
  p_client_message_id text,
  p_content text
)
returns uuid
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_conversation_id uuid;
  v_id uuid;
  v_external text := 'webchat-fallback:' || p_client_message_id;
begin
  select s.conversation_id into v_conversation_id
  from public.web_chat_visitor_sessions s
  where s.id = p_session_id;

  if v_conversation_id is null
     or p_content is null
     or char_length(btrim(p_content)) = 0
     or char_length(p_content) > 1000 then
    raise exception 'web_chat_unavailable';
  end if;

  insert into public.conversation_messages (
    conversation_id, message_type, content_type, content, status, external_message_id, metadata
  ) values (
    v_conversation_id, 'outgoing', 'text', p_content, 'sent', v_external,
    jsonb_build_object('webChatFallback', true, 'source', 'public_web_chat')
  )
  on conflict (conversation_id, external_message_id) where external_message_id is not null
    do nothing
  returning id into v_id;

  if v_id is null then
    select cm.id into v_id
    from public.conversation_messages cm
    where cm.conversation_id = v_conversation_id
      and cm.external_message_id = v_external;
  end if;

  return v_id;
end;
$$;

create or replace function public.web_chat_public_list_messages(
  p_session_id uuid,
  p_after bigint,
  p_limit integer
)
returns table (
  message_id uuid,
  sequence bigint,
  sender text,
  content text,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = public, internal
as $$
  select cm.id,
         cm.sequence_number,
         case
           when cm.message_type = 'incoming' then 'visitor'
           when cm.metadata ? 'runtimeExecutionId'
             or cm.metadata ? 'automationRunId'
             or cm.metadata ? 'deterministicWelcome'
             or coalesce(cm.metadata->>'webChatFallback', '') = 'true' then 'assistant'
           when cm.created_by is not null then 'agent'
           else 'assistant'
         end,
         cm.content,
         cm.created_at
  from public.web_chat_visitor_sessions s
  join public.conversations c
    on c.id = s.conversation_id
   and c.company_id = s.company_id
   and c.channel_type = 'web_chat'
   and c.deleted_at is null
  join public.web_chat_widgets w
    on w.id = s.widget_id
   and w.company_channel_id = c.company_channel_id
  join public.conversation_messages cm on cm.conversation_id = c.id
  where s.id = p_session_id
    and cm.message_type in ('incoming', 'outgoing')
    and cm.content_type = 'text'
    and not (cm.message_type = 'outgoing' and cm.status = 'failed')
    and char_length(btrim(cm.content)) > 0
    and cm.sequence_number > greatest(coalesce(p_after, 0), 0)
  order by cm.sequence_number asc
  limit least(greatest(coalesce(p_limit, 50), 1), 100);
$$;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'public.web_chat_public_resolve_widget(text)',
    'public.web_chat_public_create_session(uuid, text, text, text, text, integer, integer)',
    'public.web_chat_public_resume_session(uuid, text)',
    'public.web_chat_public_authorize_session(uuid, text)',
    'public.web_chat_public_session_allowed_origins(uuid)',
    'public.web_chat_public_ensure_conversation(uuid)',
    'public.web_chat_public_claim_message(uuid, text)',
    'public.web_chat_public_complete_message(uuid, text, text, uuid)',
    'public.web_chat_public_record_fallback(uuid, text, text)',
    'public.web_chat_public_list_messages(uuid, bigint, integer)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', v_fn);
    execute format('grant execute on function %s to service_role', v_fn);
  end loop;
end $$;

-- ── Fail-closed checks ──────────────────────────────────────────────────────

do $$
begin
  if has_function_privilege('anon', 'public.web_chat_public_resolve_widget(text)', 'execute')
     or has_function_privilege('authenticated', 'public.web_chat_public_list_messages(uuid, bigint, integer)', 'execute')
     or has_function_privilege('anon', 'public.web_chat_public_ensure_conversation(uuid)', 'execute') then
    raise exception '400 fail-closed: public web chat RPCs must be service_role only';
  end if;
  if has_table_privilege('anon', 'public.web_chat_message_submissions', 'select')
     or has_table_privilege('anon', 'public.web_chat_visitor_sessions', 'select')
     or has_table_privilege('anon', 'public.web_chat_widgets', 'select') then
    raise exception '400 fail-closed: anon has access to Web Chat tables';
  end if;
  if internal.resolve_channel_commercial_feature_code('web_chat') is not null then
    raise exception '400 fail-closed: web_chat must remain non-commercial';
  end if;
end $$;

-- >>>>> END SOURCE 400_web_chat_public_backend.sql <<<<<

-- >>>>> BEGIN SOURCE 401_web_chat_public_staff_reply_guard.sql <<<<<
-- ============================================================
-- 401 — Public Web Chat: staff replies require Web Presence access
--
-- For the public website widget (provider valueor.web_widget) persisting an
-- outgoing conversation_message IS delivery: the visitor widget polls
-- web_chat_public_list_messages. conversation_messages_insert only checks
-- ai.conversations.reply + conversation visibility, so a user granted other
-- channels could reach a website visitor without Web Chat access.
--
-- Additive guard, scoped to authenticated outgoing inserts on public widget
-- conversations. Service-role writes (visitor pipeline, AI, fallback) and every
-- other channel, internal AI chat and internal notes are unaffected.
-- ============================================================

create or replace function internal.enforce_public_web_chat_staff_reply()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_channel_type text;
  v_metadata jsonb;
begin
  if new.message_type is distinct from 'outgoing'
     or auth.role() is distinct from 'authenticated' then
    return new;
  end if;

  select c.company_id, c.channel_type, c.metadata
  into v_company_id, v_channel_type, v_metadata
  from public.conversations c
  where c.id = new.conversation_id;

  if v_channel_type = 'web_chat'
     and coalesce(v_metadata->>'publicWebChat', '') = 'true'
     and v_metadata->>'channelProvider' = 'valueor.web_widget'
     and not internal.company_has_permission(v_company_id, 'web_presence.view')
     and not internal.company_has_permission(v_company_id, 'web_presence.manage') then
    raise exception 'Web Chat access is required to reply to this conversation.'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

revoke all on function internal.enforce_public_web_chat_staff_reply() from public, anon, authenticated;

drop trigger if exists conversation_messages_public_web_chat_staff_reply on public.conversation_messages;
create trigger conversation_messages_public_web_chat_staff_reply
  before insert on public.conversation_messages
  for each row execute function internal.enforce_public_web_chat_staff_reply();

comment on function internal.enforce_public_web_chat_staff_reply() is
  'Public Web Chat (valueor.web_widget): authenticated outgoing replies require web_presence.view or web_presence.manage.';

-- >>>>> END SOURCE 401_web_chat_public_staff_reply_guard.sql <<<<<

-- >>>>> BEGIN SOURCE 402_web_chat_shared_rate_limit.sql <<<<<
-- =============================================================================
-- 402 — Shared Public Web Chat rate-limit buckets (Postgres, service_role only)
-- =============================================================================
-- Replaces process-local in-memory counters for production-safe multi-instance
-- limiting. The api-server still owns policy (keys, limits, windows); this
-- migration only stores atomic fixed-window counters with TTL prune.
--
-- Does NOT: change visitor APIs, Meta, Email, SMS, or grant anon/authenticated.
-- =============================================================================

create table if not exists public.web_chat_rate_limit_buckets (
  bucket_key text primary key,
  window_start timestamptz not null,
  window_ms integer not null
    constraint web_chat_rate_limit_buckets_window_ms_chk
      check (window_ms > 0 and window_ms <= 86400000),
  hit_count integer not null
    constraint web_chat_rate_limit_buckets_hit_count_chk
      check (hit_count >= 0),
  updated_at timestamptz not null default now()
);

comment on table public.web_chat_rate_limit_buckets is
  'Fixed-window Public Web Chat rate-limit counters. Written only via web_chat_rate_limit_consume (service_role).';

create index if not exists web_chat_rate_limit_buckets_window_start_idx
  on public.web_chat_rate_limit_buckets (window_start);

alter table public.web_chat_rate_limit_buckets enable row level security;

drop policy if exists web_chat_rate_limit_buckets_deny_all on public.web_chat_rate_limit_buckets;
create policy web_chat_rate_limit_buckets_deny_all
  on public.web_chat_rate_limit_buckets
  for all
  using (false)
  with check (false);

revoke all on table public.web_chat_rate_limit_buckets from public, anon, authenticated;
grant select, insert, update, delete on table public.web_chat_rate_limit_buckets to service_role;

create or replace function public.web_chat_rate_limit_consume(
  p_bucket_key text,
  p_limit integer,
  p_window_ms integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_start timestamptz;
  v_count integer;
  v_window integer;
  v_allowed boolean;
  v_retry integer;
  v_max_keys integer := 50000;
  v_size integer;
begin
  if p_bucket_key is null or length(p_bucket_key) < 1 or length(p_bucket_key) > 512 then
    raise exception 'invalid_rate_limit_key' using errcode = '22023';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 1000000 then
    raise exception 'invalid_rate_limit' using errcode = '22023';
  end if;
  if p_window_ms is null or p_window_ms < 100 or p_window_ms > 86400000 then
    raise exception 'invalid_rate_limit_window' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext('web_chat_rl:' || p_bucket_key));

  delete from public.web_chat_rate_limit_buckets
  where window_start + make_interval(secs => window_ms / 1000.0) <= v_now
    and bucket_key in (
      select b.bucket_key
      from public.web_chat_rate_limit_buckets b
      where b.window_start + make_interval(secs => b.window_ms / 1000.0) <= v_now
      limit 200
    );

  select count(*) into v_size from public.web_chat_rate_limit_buckets;
  if v_size >= v_max_keys then
    delete from public.web_chat_rate_limit_buckets
    where bucket_key in (
      select bucket_key
      from public.web_chat_rate_limit_buckets
      order by updated_at asc
      limit 5000
    );
  end if;

  select window_start, hit_count, window_ms
    into v_start, v_count, v_window
  from public.web_chat_rate_limit_buckets
  where bucket_key = p_bucket_key
  for update;

  if not found or (v_now - v_start) >= make_interval(secs => coalesce(v_window, p_window_ms) / 1000.0) then
    insert into public.web_chat_rate_limit_buckets (bucket_key, window_start, window_ms, hit_count, updated_at)
    values (p_bucket_key, v_now, p_window_ms, 1, v_now)
    on conflict (bucket_key) do update
      set window_start = excluded.window_start,
          window_ms = excluded.window_ms,
          hit_count = 1,
          updated_at = excluded.updated_at;
    v_start := v_now;
    v_count := 1;
    v_window := p_window_ms;
  else
    v_count := v_count + 1;
    update public.web_chat_rate_limit_buckets
    set hit_count = v_count,
        updated_at = v_now
    where bucket_key = p_bucket_key;
  end if;

  v_allowed := v_count <= p_limit;
  if v_allowed then
    v_retry := 0;
  else
    v_retry := greatest(
      1,
      ceil(extract(epoch from (v_start + make_interval(secs => v_window / 1000.0) - v_now)))::integer
    );
  end if;

  return jsonb_build_object(
    'allowed', v_allowed,
    'retry_after_seconds', v_retry,
    'count', v_count
  );
end;
$$;

comment on function public.web_chat_rate_limit_consume(text, integer, integer) is
  'Atomic fixed-window consume for Public Web Chat. service_role only. Failures must fail closed at the API.';

revoke all on function public.web_chat_rate_limit_consume(text, integer, integer) from public, anon, authenticated;
grant execute on function public.web_chat_rate_limit_consume(text, integer, integer) to service_role;

-- >>>>> END SOURCE 402_web_chat_shared_rate_limit.sql <<<<<

-- >>>>> BEGIN SOURCE 403_website_public_surface.sql <<<<<
-- =============================================================================
-- 403 — Company website public surface (phase 1)
-- =============================================================================
-- One published site per company, addressed by the portal slug already owned
-- by customer_portal_settings. Visitors read a narrow payload and may submit
-- the contact section into the company's lead pipeline.
--
-- Chat stays on the existing public web chat API. This migration does not
-- grant anon access to web_chat_widgets, sessions, or leads.
-- Does not change rate limits, RLS, or the production web chat kill switch.
-- =============================================================================

create or replace function internal.website_published_context(p_slug text)
returns table (
  company_id uuid,
  slug text,
  name text,
  headline text,
  description text,
  cover_image_url text,
  sections jsonb,
  branding jsonb,
  location jsonb,
  working_hours jsonb,
  widget_id uuid
)
language sql
stable
security definer
set search_path = public, internal
as $$
  select
    s.company_id,
    s.slug,
    coalesce(c.name, s.slug),
    coalesce(nullif(btrim(p.headline_override), ''), c.name, s.slug),
    coalesce(p.description_override, s.description, ''),
    p.cover_image_url,
    p.sections,
    s.branding,
    s.location,
    s.working_hours,
    p.widget_id
  from public.customer_portal_settings s
  join public.web_presence_pages p
    on p.company_id = s.company_id
   and p.portal_settings_id = s.id
  left join public.companies c on c.id = s.company_id
  where lower(btrim(coalesce(p_slug, ''))) ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
    and char_length(lower(btrim(p_slug))) <= 48
    and s.slug = lower(btrim(p_slug))
    and s.enabled
    and p.published
    and p.enabled
    and internal.company_publicly_unlocked(s.company_id)
    and public.is_feature_enabled(s.company_id, 'web_presence_page');
$$;

comment on function internal.website_published_context(text) is
  'Published company website row. Service-side only. Public callers use website_public_resolve.';

revoke all on function internal.website_published_context(text) from public, anon, authenticated;
grant execute on function internal.website_published_context(text) to service_role;

create or replace function public.website_public_resolve(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_ctx record;
  v_chat jsonb := null;
  v_widget public.web_chat_widgets%rowtype;
  v_services jsonb := '[]'::jsonb;
begin
  select * into v_ctx from internal.website_published_context(p_slug) limit 1;
  if not found then
    return null;
  end if;

  if coalesce((v_ctx.sections->>'services')::boolean, false) then
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'name', svc.name,
          'description', left(coalesce(svc.description, ''), 280),
          'durationMinutes', svc.duration_minutes,
          'priceCents', svc.price_cents,
          'currency', coalesce(svc.currency, 'USD')
        )
        order by svc.name
      ),
      '[]'::jsonb
    )
    into v_services
    from (
      select name, description, duration_minutes, price_cents, currency
      from public.scheduling_services
      where company_id = v_ctx.company_id
        and status = 'active'
        and deleted_at is null
      order by name
      limit 24
    ) svc;
  end if;

  if coalesce((v_ctx.sections->>'chat')::boolean, false) and v_ctx.widget_id is not null then
    select * into v_widget
    from public.web_chat_widgets w
    where w.id = v_ctx.widget_id
      and w.company_id = v_ctx.company_id;
    if found and internal.web_chat_widget_available(v_widget.id) then
      v_chat := jsonb_build_object(
        'publicKey', v_widget.public_key,
        'greeting', v_widget.greeting,
        'assistant', (
          coalesce(v_widget.config->>'aiEnabled', 'true') is distinct from 'false'
          and internal.web_chat_widget_employee_id(v_widget.id) is not null
        )
      );
    end if;
  end if;

  return jsonb_build_object(
    'slug', v_ctx.slug,
    'name', v_ctx.name,
    'headline', v_ctx.headline,
    'description', v_ctx.description,
    'coverImageUrl', v_ctx.cover_image_url,
    'sections', v_ctx.sections,
    'branding', coalesce(v_ctx.branding, '{}'::jsonb),
    'location', coalesce(v_ctx.location, '{}'::jsonb),
    'workingHours', coalesce(v_ctx.working_hours, '{}'::jsonb),
    'services', v_services,
    'reservedHost', v_ctx.slug || '.valueor.site',
    'bookingPath', '/book/' || v_ctx.slug,
    'chat', v_chat
  );
end;
$$;

comment on function public.website_public_resolve(text) is
  'Public company website. No company id, no widget id, no employee id. Chat key only when the section is on and the widget is available.';

revoke all on function public.website_public_resolve(text) from public;
grant execute on function public.website_public_resolve(text) to anon, authenticated, service_role;

create or replace function public.website_public_submit_contact(
  p_slug text,
  p_name text,
  p_email text,
  p_phone text,
  p_message text
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_ctx record;
  v_name text := left(btrim(coalesce(p_name, '')), 120);
  v_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  v_phone text := nullif(left(btrim(coalesce(p_phone, '')), 30), '');
  v_message text := left(btrim(coalesce(p_message, '')), 2000);
  v_pipeline uuid;
  v_stage uuid;
  v_source uuid;
  v_recent integer;
begin
  select * into v_ctx from internal.website_published_context(p_slug) limit 1;
  if not found then
    raise exception 'website_unavailable';
  end if;
  if not coalesce((v_ctx.sections->>'contact')::boolean, false) then
    raise exception 'website_unavailable';
  end if;

  if char_length(v_name) < 1
     or (v_email is null and v_phone is null)
     or (v_email is not null and (position('@' in v_email) < 2 or char_length(v_email) > 200))
     or (v_phone is not null and char_length(v_phone) < 6)
     or char_length(v_message) < 1 then
    raise exception 'website_contact_invalid';
  end if;

  select count(*)::int into v_recent
  from public.leads l
  where l.company_id = v_ctx.company_id
    and l.deleted_at is null
    and l.created_at > now() - interval '1 hour'
    and l.metadata->>'source' = 'website'
    and l.metadata->>'slug' = v_ctx.slug;

  if v_recent >= 10 then
    raise exception 'website_contact_rate_limited';
  end if;

  v_pipeline := public.lead_platform_ensure_default_pipeline(v_ctx.company_id);
  if v_pipeline is null then
    raise exception 'website_unavailable';
  end if;

  select s.id into v_stage
  from public.lead_stages s
  where s.company_id = v_ctx.company_id
    and s.pipeline_id = v_pipeline
    and s.deleted_at is null
    and s.lifecycle_status = 'new'
  order by s.sort_order asc
  limit 1;

  if v_stage is null then
    raise exception 'website_unavailable';
  end if;

  select src.id into v_source
  from public.lead_sources src
  where src.company_id = v_ctx.company_id
    and src.slug = 'website'
    and src.deleted_at is null
  limit 1;

  if v_source is null then
    insert into public.lead_sources (company_id, name, slug, channel_type)
    values (v_ctx.company_id, 'Website', 'website', 'web')
    returning id into v_source;
  end if;

  insert into public.leads (
    company_id, pipeline_id, stage_id, source_id, title, contact_name, email, phone, metadata
  ) values (
    v_ctx.company_id,
    v_pipeline,
    v_stage,
    v_source,
    left(coalesce(nullif(v_message, ''), v_name), 180),
    v_name,
    v_email,
    v_phone,
    jsonb_build_object('source', 'website', 'slug', v_ctx.slug, 'message', v_message)
  );

  return jsonb_build_object('accepted', true);
end;
$$;

comment on function public.website_public_submit_contact(text, text, text, text, text) is
  'Published website contact section → one lead on the company default pipeline. No lead id is returned. Capped at 10 website leads per slug per hour.';

revoke all on function public.website_public_submit_contact(text, text, text, text, text) from public;
grant execute on function public.website_public_submit_contact(text, text, text, text, text) to anon, authenticated, service_role;

do $$
begin
  if has_function_privilege('anon', 'internal.website_published_context(text)', 'execute')
     or has_function_privilege('authenticated', 'internal.website_published_context(text)', 'execute') then
    raise exception '403 fail-closed: website context must stay service-side';
  end if;
  if not has_function_privilege('anon', 'public.website_public_resolve(text)', 'execute') then
    raise exception '403 fail-closed: public resolve must be executable by anon';
  end if;
  if has_table_privilege('anon', 'public.web_chat_widgets', 'select')
     or has_table_privilege('anon', 'public.web_presence_pages', 'select')
     or has_table_privilege('anon', 'public.web_chat_visitor_sessions', 'select') then
    raise exception '403 fail-closed: anon must not read website or chat tables';
  end if;
  if internal.resolve_channel_commercial_feature_code('web_chat') is not null then
    raise exception '403 fail-closed: web_chat must remain non-commercial';
  end if;
end $$;

-- >>>>> END SOURCE 403_website_public_surface.sql <<<<<

-- >>>>> BEGIN SOURCE 404_website_gallery.sql <<<<<
-- =============================================================================
-- 404 — Website gallery on the published company page
-- =============================================================================
-- Slides live on the page row. Visitors receive only safe public image URLs
-- when the gallery section is on. Storage writes for website managers stay
-- inside {company}/website-gallery and do not widen brand-center access.
-- Does not change chat, booking, leads, rate limits, or the kill switch.
-- =============================================================================

alter table public.web_presence_pages
  add column if not exists gallery jsonb not null default '{"direction":"left","slides":[]}'::jsonb;

alter table public.web_presence_pages
  drop constraint if exists web_presence_pages_gallery_shape;

alter table public.web_presence_pages
  add constraint web_presence_pages_gallery_shape check (
    jsonb_typeof(gallery) = 'object'
    and coalesce(gallery->>'direction', 'left') in ('left', 'right')
    and jsonb_typeof(coalesce(gallery->'slides', '[]'::jsonb)) = 'array'
    and jsonb_array_length(coalesce(gallery->'slides', '[]'::jsonb)) <= 8
  );

comment on column public.web_presence_pages.gallery is
  'Visitor reel: direction left|right and up to 8 public image slides.';

drop policy if exists "company_branding_website_gallery_insert" on storage.objects;
create policy "company_branding_website_gallery_insert"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'company-branding'
    and (storage.foldername(name))[1] in (
      select company_id::text from public.profiles where id = auth.uid()
    )
    and (storage.foldername(name))[2] = 'website-gallery'
    and (
      public.is_super_admin()
      or public.user_has_permission('web_presence.manage')
    )
  );

drop policy if exists "company_branding_website_gallery_delete" on storage.objects;
create policy "company_branding_website_gallery_delete"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'company-branding'
    and (storage.foldername(name))[1] in (
      select company_id::text from public.profiles where id = auth.uid()
    )
    and (storage.foldername(name))[2] = 'website-gallery'
    and (
      public.is_super_admin()
      or public.user_has_permission('web_presence.manage')
    )
  );

create or replace function public.website_public_resolve(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_ctx record;
  v_chat jsonb := null;
  v_widget public.web_chat_widgets%rowtype;
  v_services jsonb := '[]'::jsonb;
  v_gallery jsonb := jsonb_build_object('direction', 'left', 'slides', '[]'::jsonb);
begin
  select * into v_ctx from internal.website_published_context(p_slug) limit 1;
  if not found then
    return null;
  end if;

  if coalesce((v_ctx.sections->>'services')::boolean, false) then
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'name', svc.name,
          'description', left(coalesce(svc.description, ''), 280),
          'durationMinutes', svc.duration_minutes,
          'priceCents', svc.price_cents,
          'currency', coalesce(svc.currency, 'USD')
        )
        order by svc.name
      ),
      '[]'::jsonb
    )
    into v_services
    from (
      select name, description, duration_minutes, price_cents, currency
      from public.scheduling_services
      where company_id = v_ctx.company_id
        and status = 'active'
        and deleted_at is null
      order by name
      limit 24
    ) svc;
  end if;

  if coalesce((v_ctx.sections->>'gallery')::boolean, false) then
    select jsonb_build_object(
      'direction', case when p.gallery->>'direction' = 'right' then 'right' else 'left' end,
      'slides', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'url', filtered.url,
            'alt', filtered.alt
          )
          order by filtered.ord
        )
        from (
          select
            slide->>'url' as url,
            left(coalesce(slide->>'alt', ''), 120) as alt,
            ord
          from jsonb_array_elements(coalesce(p.gallery->'slides', '[]'::jsonb)) with ordinality as item(slide, ord)
          where coalesce(slide->>'url', '') ~ '^(https://[^[:space:]]+|http://(localhost|127\.0\.0\.1)(:[0-9]+)?/storage/v1/object/public/company-branding/[^[:space:]]+)$'
          order by ord
          limit 8
        ) filtered
      ), '[]'::jsonb)
    )
    into v_gallery
    from public.web_presence_pages p
    where p.company_id = v_ctx.company_id;
  end if;

  if coalesce((v_ctx.sections->>'chat')::boolean, false) and v_ctx.widget_id is not null then
    select * into v_widget
    from public.web_chat_widgets w
    where w.id = v_ctx.widget_id
      and w.company_id = v_ctx.company_id;
    if found and internal.web_chat_widget_available(v_widget.id) then
      v_chat := jsonb_build_object(
        'publicKey', v_widget.public_key,
        'greeting', v_widget.greeting,
        'assistant', (
          coalesce(v_widget.config->>'aiEnabled', 'true') is distinct from 'false'
          and internal.web_chat_widget_employee_id(v_widget.id) is not null
        )
      );
    end if;
  end if;

  return jsonb_build_object(
    'slug', v_ctx.slug,
    'name', v_ctx.name,
    'headline', v_ctx.headline,
    'description', v_ctx.description,
    'coverImageUrl', v_ctx.cover_image_url,
    'sections', v_ctx.sections,
    'branding', coalesce(v_ctx.branding, '{}'::jsonb),
    'location', coalesce(v_ctx.location, '{}'::jsonb),
    'workingHours', coalesce(v_ctx.working_hours, '{}'::jsonb),
    'services', v_services,
    'gallery', coalesce(v_gallery, jsonb_build_object('direction', 'left', 'slides', '[]'::jsonb)),
    'reservedHost', v_ctx.slug || '.valueor.site',
    'bookingPath', '/book/' || v_ctx.slug,
    'chat', v_chat
  );
end;
$$;

comment on function public.website_public_resolve(text) is
  'Public company website. Gallery slides are public image URLs only, and only when that section is on.';

-- >>>>> END SOURCE 404_website_gallery.sql <<<<<

-- >>>>> BEGIN SOURCE 405_website_public_branding.sql <<<<<
-- Public website branding comes from Brand Center (companies), not a second copy on the portal row.
-- Portal branding remains only the existing cover/logo fallback. Unpublished pages still resolve to null.

create or replace function public.website_public_resolve(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_ctx record;
  v_chat jsonb := null;
  v_widget public.web_chat_widgets%rowtype;
  v_services jsonb := '[]'::jsonb;
  v_gallery jsonb := jsonb_build_object('direction', 'left', 'slides', '[]'::jsonb);
  v_branding jsonb := '{}'::jsonb;
begin
  select * into v_ctx from internal.website_published_context(p_slug) limit 1;
  if not found then
    return null;
  end if;

  select jsonb_strip_nulls(jsonb_build_object(
    'logoUrl', coalesce(
      nullif(btrim(coalesce(c.branding #>> '{logos,main}', '')), ''),
      nullif(btrim(coalesce(c.logo_url, '')), ''),
      nullif(btrim(coalesce(v_ctx.branding->>'logoUrl', '')), '')
    ),
    'primaryColor', coalesce(
      case
        when btrim(coalesce(c.branding #>> '{colors,primary}', '')) ~ '^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$'
          then btrim(c.branding #>> '{colors,primary}')
        else null
      end,
      case
        when btrim(coalesce(v_ctx.branding->>'primaryColor', '')) ~ '^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$'
          then btrim(v_ctx.branding->>'primaryColor')
        else null
      end
    ),
    'coverImageUrl', coalesce(
      nullif(btrim(coalesce(v_ctx.branding->>'coverImageUrl', '')), ''),
      nullif(btrim(coalesce(v_ctx.cover_image_url, '')), '')
    )
  ))
  into v_branding
  from public.companies c
  where c.id = v_ctx.company_id;

  if coalesce((v_ctx.sections->>'services')::boolean, false) then
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'name', svc.name,
          'description', left(coalesce(svc.description, ''), 280),
          'durationMinutes', svc.duration_minutes,
          'priceCents', svc.price_cents,
          'currency', coalesce(svc.currency, 'USD')
        )
        order by svc.name
      ),
      '[]'::jsonb
    )
    into v_services
    from (
      select name, description, duration_minutes, price_cents, currency
      from public.scheduling_services
      where company_id = v_ctx.company_id
        and status = 'active'
        and deleted_at is null
      order by name
      limit 24
    ) svc;
  end if;

  if coalesce((v_ctx.sections->>'gallery')::boolean, false) then
    select jsonb_build_object(
      'direction', case when p.gallery->>'direction' = 'right' then 'right' else 'left' end,
      'slides', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'url', filtered.url,
            'alt', filtered.alt
          )
          order by filtered.ord
        )
        from (
          select
            slide->>'url' as url,
            left(coalesce(slide->>'alt', ''), 120) as alt,
            ord
          from jsonb_array_elements(coalesce(p.gallery->'slides', '[]'::jsonb)) with ordinality as item(slide, ord)
          where coalesce(slide->>'url', '') ~ '^(https://[^[:space:]]+|http://(localhost|127\.0\.0\.1)(:[0-9]+)?/storage/v1/object/public/company-branding/[^[:space:]]+)$'
          order by ord
          limit 8
        ) filtered
      ), '[]'::jsonb)
    )
    into v_gallery
    from public.web_presence_pages p
    where p.company_id = v_ctx.company_id;
  end if;

  if coalesce((v_ctx.sections->>'chat')::boolean, false) and v_ctx.widget_id is not null then
    select * into v_widget
    from public.web_chat_widgets w
    where w.id = v_ctx.widget_id
      and w.company_id = v_ctx.company_id;
    if found and internal.web_chat_widget_available(v_widget.id) then
      v_chat := jsonb_build_object(
        'publicKey', v_widget.public_key,
        'greeting', v_widget.greeting,
        'assistant', (
          coalesce(v_widget.config->>'aiEnabled', 'true') is distinct from 'false'
          and internal.web_chat_widget_employee_id(v_widget.id) is not null
        )
      );
    end if;
  end if;

  return jsonb_build_object(
    'slug', v_ctx.slug,
    'name', v_ctx.name,
    'headline', v_ctx.headline,
    'description', v_ctx.description,
    'coverImageUrl', v_ctx.cover_image_url,
    'sections', v_ctx.sections,
    'branding', coalesce(v_branding, '{}'::jsonb),
    'location', coalesce(v_ctx.location, '{}'::jsonb),
    'workingHours', coalesce(v_ctx.working_hours, '{}'::jsonb),
    'services', v_services,
    'gallery', coalesce(v_gallery, jsonb_build_object('direction', 'left', 'slides', '[]'::jsonb)),
    'reservedHost', v_ctx.slug || '.valueor.site',
    'bookingPath', '/book/' || v_ctx.slug,
    'chat', v_chat
  );
end;
$$;

comment on function public.website_public_resolve(text) is
  'Public company website. Branding is read from companies (Brand Center); portal branding is only the existing cover/logo fallback.';

-- >>>>> END SOURCE 405_website_public_branding.sql <<<<<

-- >>>>> BEGIN SOURCE 406_website_studio_content.sql <<<<<
-- Website Studio content lives on the existing page row. Company facts stay in their source tables.
-- Unpublished pages still resolve to null.

alter table public.web_presence_pages
  add column if not exists content jsonb not null default '{}'::jsonb;

alter table public.web_presence_pages
  drop constraint if exists web_presence_pages_content_object;

alter table public.web_presence_pages
  add constraint web_presence_pages_content_object
  check (jsonb_typeof(content) = 'object' and octet_length(content::text) <= 48000);

comment on column public.web_presence_pages.content is
  'Presentation for this company website: section order, CTAs, selected service ids, and color overrides. Catalog, hours, location, and logo stay in their source tables.';

create or replace function public.website_public_resolve(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_ctx record;
  v_chat jsonb := null;
  v_widget public.web_chat_widgets%rowtype;
  v_services jsonb := '[]'::jsonb;
  v_gallery jsonb := jsonb_build_object('direction', 'left', 'slides', '[]'::jsonb);
  v_branding jsonb := '{}'::jsonb;
  v_content jsonb := '{}'::jsonb;
  v_location jsonb := '{}'::jsonb;
  v_hours jsonb := '{}'::jsonb;
  v_branch_address text;
  v_branch_city text;
  v_branch_country text;
  v_branch_settings jsonb;
begin
  select * into v_ctx from internal.website_published_context(p_slug) limit 1;
  if not found then
    return null;
  end if;

  select coalesce(p.content, '{}'::jsonb)
  into v_content
  from public.web_presence_pages p
  where p.company_id = v_ctx.company_id;

  select jsonb_strip_nulls(jsonb_build_object(
    'logoUrl', coalesce(
      nullif(btrim(coalesce(c.branding #>> '{logos,main}', '')), ''),
      nullif(btrim(coalesce(c.logo_url, '')), ''),
      nullif(btrim(coalesce(v_ctx.branding->>'logoUrl', '')), '')
    ),
    'primaryColor', coalesce(
      case
        when btrim(coalesce(c.branding #>> '{colors,primary}', '')) ~ '^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$'
          then btrim(c.branding #>> '{colors,primary}')
        else null
      end,
      case
        when btrim(coalesce(v_ctx.branding->>'primaryColor', '')) ~ '^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$'
          then btrim(v_ctx.branding->>'primaryColor')
        else null
      end
    ),
    'coverImageUrl', coalesce(
      nullif(btrim(coalesce(v_ctx.branding->>'coverImageUrl', '')), ''),
      nullif(btrim(coalesce(v_ctx.cover_image_url, '')), '')
    )
  ))
  into v_branding
  from public.companies c
  where c.id = v_ctx.company_id;

  v_location := coalesce(v_ctx.location, '{}'::jsonb);
  v_hours := coalesce(v_ctx.working_hours, '{}'::jsonb);
  select b.address_line1, b.city, b.country, b.settings
    into v_branch_address, v_branch_city, v_branch_country, v_branch_settings
  from public.branches b
  where b.company_id = v_ctx.company_id
    and b.deleted_at is null
    and b.status = 'active'
  order by b.is_primary desc nulls last
  limit 1;
  if nullif(btrim(coalesce(v_location->>'address', '')), '') is null
     and nullif(btrim(coalesce(v_location->>'city', '')), '') is null
     and (v_branch_address is not null or v_branch_city is not null) then
    v_location := jsonb_strip_nulls(jsonb_build_object(
      'address', nullif(btrim(coalesce(v_branch_address, '')), ''),
      'city', nullif(btrim(coalesce(v_branch_city, '')), '')
    ));
  end if;
  if v_hours = '{}'::jsonb and jsonb_typeof(v_branch_settings->'weeklyHours') = 'array' then
    select coalesce(jsonb_object_agg(day_name, day_value), '{}'::jsonb)
      into v_hours
    from (
      select
        (array['sunday','monday','tuesday','wednesday','thursday','friday','saturday'])[((item->>'day_of_week')::int) + 1] as day_name,
        jsonb_build_object('open', left(item->>'opens_at', 5), 'close', left(item->>'closes_at', 5)) as day_value
      from jsonb_array_elements(v_branch_settings->'weeklyHours') item
      where (item->>'day_of_week') ~ '^[0-6]$'
        and coalesce(item->>'is_closed', '') not in ('true', 't')
        and coalesce(item->>'opens_at', '') <> ''
        and coalesce(item->>'closes_at', '') <> ''
    ) days;
  end if;

  if coalesce((v_ctx.sections->>'services')::boolean, false) then
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'id', svc.id,
          'name', svc.name,
          'description', left(coalesce(svc.description, ''), 280),
          'durationMinutes', svc.duration_minutes,
          'priceCents', svc.price_cents,
          'currency', coalesce(svc.currency, 'USD')
        )
        order by svc.name
      ),
      '[]'::jsonb
    )
    into v_services
    from (
      select id, name, description, duration_minutes, price_cents, currency
      from public.scheduling_services
      where company_id = v_ctx.company_id
        and status = 'active'
        and deleted_at is null
      order by name
      limit 24
    ) svc;
  end if;

  if coalesce((v_ctx.sections->>'gallery')::boolean, false) then
    select jsonb_build_object(
      'direction', case when p.gallery->>'direction' = 'right' then 'right' else 'left' end,
      'slides', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'url', filtered.url,
            'alt', filtered.alt
          )
          order by filtered.ord
        )
        from (
          select
            slide->>'url' as url,
            left(coalesce(slide->>'alt', ''), 120) as alt,
            ord
          from jsonb_array_elements(coalesce(p.gallery->'slides', '[]'::jsonb)) with ordinality as item(slide, ord)
          where coalesce(slide->>'url', '') ~ '^(https://[^[:space:]]+|http://(localhost|127\.0\.0\.1)(:[0-9]+)?/storage/v1/object/public/company-branding/[^[:space:]]+)$'
          order by ord
          limit 8
        ) filtered
      ), '[]'::jsonb)
    )
    into v_gallery
    from public.web_presence_pages p
    where p.company_id = v_ctx.company_id;
  end if;

  if coalesce((v_ctx.sections->>'chat')::boolean, false) and v_ctx.widget_id is not null then
    select * into v_widget
    from public.web_chat_widgets w
    where w.id = v_ctx.widget_id
      and w.company_id = v_ctx.company_id;
    if found and internal.web_chat_widget_available(v_widget.id) then
      v_chat := jsonb_build_object(
        'publicKey', v_widget.public_key,
        'greeting', v_widget.greeting,
        'assistant', (
          coalesce(v_widget.config->>'aiEnabled', 'true') is distinct from 'false'
          and internal.web_chat_widget_employee_id(v_widget.id) is not null
        )
      );
    end if;
  end if;

  return jsonb_build_object(
    'slug', v_ctx.slug,
    'name', v_ctx.name,
    'headline', v_ctx.headline,
    'description', v_ctx.description,
    'coverImageUrl', v_ctx.cover_image_url,
    'sections', v_ctx.sections,
    'branding', coalesce(v_branding, '{}'::jsonb),
    'location', coalesce(v_location, '{}'::jsonb),
    'workingHours', coalesce(v_hours, '{}'::jsonb),
    'services', v_services,
    'gallery', coalesce(v_gallery, jsonb_build_object('direction', 'left', 'slides', '[]'::jsonb)),
    'content', coalesce(v_content, '{}'::jsonb),
    'reservedHost', v_ctx.slug || '.valueor.site',
    'bookingPath', '/book/' || v_ctx.slug,
    'chat', v_chat
  );
end;
$$;

comment on function public.website_public_resolve(text) is
  'Public company website. Branding is read from companies (Brand Center); portal branding is only the existing cover/logo fallback.';

-- >>>>> END SOURCE 406_website_studio_content.sql <<<<<

-- >>>>> BEGIN SOURCE 407_website_booking_branches.sql <<<<<
-- Public booking can name a branch and the services that branch actually offers.
-- Addresses stay on branches. No second catalog.

create or replace function public.website_booking_catalog(p_company_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_allowed boolean := false;
begin
  if p_company_id is null then
    return jsonb_build_object('branches', '[]'::jsonb, 'offers', '[]'::jsonb);
  end if;

  if auth.role() = 'authenticated'
     and (public.is_super_admin() or p_company_id = public.current_company_id()) then
    v_allowed := true;
  else
    select exists (
      select 1
      from public.web_presence_pages p
      where p.company_id = p_company_id
        and p.published
        and p.enabled
    )
    into v_allowed;
  end if;

  if not v_allowed then
    return jsonb_build_object('branches', '[]'::jsonb, 'offers', '[]'::jsonb);
  end if;

  return jsonb_build_object(
    'branches', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', b.id,
        'name', b.name,
        'address', nullif(btrim(coalesce(b.address_line1, '')), ''),
        'city', nullif(btrim(coalesce(b.city, '')), ''),
        'country', nullif(btrim(coalesce(b.country, '')), '')
      ) order by b.is_primary desc nulls last, b.name)
      from public.branches b
      where b.company_id = p_company_id
        and b.status = 'active'
        and b.deleted_at is null
    ), '[]'::jsonb),
    'offers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'branchId', r.branch_id,
        'serviceId', rs.service_id,
        'resourceId', r.id
      ))
      from public.scheduling_resources r
      join public.resource_services rs
        on rs.resource_id = r.id
       and rs.deleted_at is null
      where r.company_id = p_company_id
        and r.status = 'active'
        and r.deleted_at is null
        and r.branch_id is not null
    ), '[]'::jsonb)
  );
end;
$$;

comment on function public.website_booking_catalog(uuid) is
  'Active branches and the services each branch offers, for website booking. Unpublished sites are visible only to the signed-in company.';

revoke all on function public.website_booking_catalog(uuid) from public;
grant execute on function public.website_booking_catalog(uuid) to anon, authenticated, service_role;

-- >>>>> END SOURCE 407_website_booking_branches.sql <<<<<

-- >>>>> BEGIN SOURCE 408_website_public_products.sql <<<<<
-- Published websites can show the company product catalog. Prices and photos stay on catalog_products.

create or replace function public.website_public_products(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_ctx record;
begin
  select * into v_ctx from internal.website_published_context(p_slug) limit 1;
  if not found or coalesce((v_ctx.sections->>'products')::boolean, false) is not true then
    return '[]'::jsonb;
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', item.id,
      'name', item.name,
      'description', left(coalesce(item.description, ''), 280),
      'price', item.base_price,
      'currency', coalesce(nullif(btrim(item.currency), ''), 'USD'),
      'imageUrl', item.image_url
    ) order by item.name)
    from (
      select
        p.id,
        p.name,
        p.description,
        p.base_price,
        p.currency,
        (
          select img
          from unnest(p.image_urls) as img
          where img ~ '^(https://[^[:space:]]+|http://(localhost|127\.0\.0\.1)(:[0-9]+)?/storage/v1/object/public/company-branding/[^[:space:]]+)$'
          limit 1
        ) as image_url
      from public.catalog_products p
      where p.company_id = v_ctx.company_id
        and p.is_active
        and p.deleted_at is null
      order by p.name
      limit 24
    ) item
  ), '[]'::jsonb);
end;
$$;

comment on function public.website_public_products(text) is
  'Active catalog products for a published company website. No second product store.';

revoke all on function public.website_public_products(text) from public;
grant execute on function public.website_public_products(text) to anon, authenticated, service_role;

-- >>>>> END SOURCE 408_website_public_products.sql <<<<<

-- >>>>> BEGIN SOURCE 409_website_slug_available.sql <<<<<
-- The published site address is the company name. Another company cannot take the same name.

create or replace function public.website_slug_available(p_company_id uuid, p_slug text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_slug text;
begin
  if p_company_id is null
     or auth.role() is distinct from 'authenticated'
     or not (public.is_super_admin() or p_company_id = public.current_company_id()) then
    return false;
  end if;

  v_slug := lower(btrim(coalesce(p_slug, '')));
  v_slug := regexp_replace(v_slug, '[^a-z0-9]+', '-', 'g');
  v_slug := regexp_replace(v_slug, '(^-+|-+$)', '', 'g');
  if char_length(v_slug) < 2
     or char_length(v_slug) > 48
     or v_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' then
    return false;
  end if;

  return not exists (
    select 1
    from public.customer_portal_settings portal
    where portal.slug = v_slug
      and portal.company_id <> p_company_id
  );
end;
$$;

comment on function public.website_slug_available(uuid, text) is
  'True when this company may publish its site at this name. Does not reveal which company already owns a name.';

revoke all on function public.website_slug_available(uuid, text) from public;
grant execute on function public.website_slug_available(uuid, text) to authenticated, service_role;

-- >>>>> END SOURCE 409_website_slug_available.sql <<<<<

-- >>>>> BEGIN SOURCE 416_catalog_products_permission_rls.sql <<<<<
-- Catalog write authorization.
--
-- Root cause: migration 249 created permissive FOR ALL policies that allow every
-- command when company_has_permission(company_id, 'products.view') is true.
-- A second permissive policy would be OR-ed with that policy, so the old
-- policies are dropped before the split policies are created.
--
-- This does not grant or consult the employee runtime price-disclosure flag.
-- Customer price disclosure stays on ai_employees.runtime_configuration and is enforced in the tool layer.
-- AI product tools remain read-only; this migration does not give them a write role.
-- Service role bypasses RLS. The column trigger skips non-authenticated roles so
-- existing platform jobs are not given a new denial. Authenticated writes cannot
-- use that skip.
--
-- Do not apply until the impact notes in the review are accepted.
-- Does not modify migration 414.

drop policy if exists catalog_products_tenant on public.catalog_products;
drop policy if exists catalog_products_select on public.catalog_products;
drop policy if exists catalog_products_insert on public.catalog_products;
drop policy if exists catalog_products_update on public.catalog_products;
drop policy if exists catalog_products_delete on public.catalog_products;

-- PostgreSQL applies SELECT policies to existing rows before UPDATE.
-- products.edit and products.delete are included so those permissions can
-- reach the rows they are allowed to change. They still cannot insert, and
-- the trigger below still separates price changes from other edits.
create policy catalog_products_select
  on public.catalog_products
  for select
  to authenticated
  using (
    public.company_has_permission(company_id, 'products.view')
    or public.company_has_permission(company_id, 'web_presence.manage')
    or public.company_has_permission(company_id, 'products.edit')
    or public.company_has_permission(company_id, 'products.delete')
  );

create policy catalog_products_insert
  on public.catalog_products
  for insert
  to authenticated
  with check (public.company_has_permission(company_id, 'products.create'));

create policy catalog_products_update
  on public.catalog_products
  for update
  to authenticated
  using (
    public.company_has_permission(company_id, 'products.edit')
    or public.company_has_permission(company_id, 'products.delete')
  )
  with check (
    public.company_has_permission(company_id, 'products.edit')
    or public.company_has_permission(company_id, 'products.delete')
  );

create policy catalog_products_delete
  on public.catalog_products
  for delete
  to authenticated
  using (public.company_has_permission(company_id, 'products.delete'));

create or replace function public.catalog_products_enforce_sensitive_update()
returns trigger
language plpgsql
set search_path to public
as $$
declare
  v_archive boolean;
  v_content_changed boolean;
  v_price_changed boolean;
begin
  if auth.role() is distinct from 'authenticated' then
    return new;
  end if;

  v_archive := new.deleted_at is distinct from old.deleted_at and new.deleted_at is not null;
  v_price_changed :=
    new.base_price is distinct from old.base_price
    or new.cost is distinct from old.cost
    or new.margin_percent is distinct from old.margin_percent
    or new.subscription_price is distinct from old.subscription_price
    or new.currency is distinct from old.currency
    or new.subscription_interval is distinct from old.subscription_interval;
  v_content_changed :=
    new.company_id is distinct from old.company_id
    or new.category_id is distinct from old.category_id
    or new.product_type is distinct from old.product_type
    or new.name is distinct from old.name
    or new.sku is distinct from old.sku
    or new.brand is distinct from old.brand
    or new.description is distinct from old.description
    or new.tax_class is distinct from old.tax_class
    or new.track_inventory is distinct from old.track_inventory
    or new.stock_quantity is distinct from old.stock_quantity
    or new.unit is distinct from old.unit
    or new.tags is distinct from old.tags
    or new.image_urls is distinct from old.image_urls
    or new.document_urls is distinct from old.document_urls
    or new.metadata is distinct from old.metadata
    or new.created_by is distinct from old.created_by
    or new.created_at is distinct from old.created_at
    or (new.is_active is distinct from old.is_active and not v_archive);

  if v_archive and not public.company_has_permission(old.company_id, 'products.delete') then
    raise exception 'product_permission_denied: products.delete' using errcode = '42501';
  end if;
  if v_content_changed and not public.company_has_permission(old.company_id, 'products.edit') then
    raise exception 'product_permission_denied: products.edit' using errcode = '42501';
  end if;
  if v_price_changed and not public.company_has_permission(old.company_id, 'products.pricing') then
    raise exception 'product_permission_denied: products.pricing' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.catalog_products_enforce_sensitive_update() from public;
revoke all on function public.catalog_products_enforce_sensitive_update() from anon;
grant execute on function public.catalog_products_enforce_sensitive_update() to authenticated, service_role;

drop trigger if exists catalog_products_enforce_sensitive_update on public.catalog_products;
create trigger catalog_products_enforce_sensitive_update
  before update on public.catalog_products
  for each row
  execute function public.catalog_products_enforce_sensitive_update();

drop policy if exists product_categories_tenant on public.product_categories;
drop policy if exists product_categories_select on public.product_categories;
drop policy if exists product_categories_insert on public.product_categories;
drop policy if exists product_categories_update on public.product_categories;
drop policy if exists product_categories_delete on public.product_categories;

create policy product_categories_select
  on public.product_categories for select to authenticated
  using (public.company_has_permission(company_id, 'products.view'));
create policy product_categories_insert
  on public.product_categories for insert to authenticated
  with check (public.company_has_permission(company_id, 'products.create'));
create policy product_categories_update
  on public.product_categories for update to authenticated
  using (public.company_has_permission(company_id, 'products.edit'))
  with check (public.company_has_permission(company_id, 'products.edit'));
create policy product_categories_delete
  on public.product_categories for delete to authenticated
  using (public.company_has_permission(company_id, 'products.delete'));

drop policy if exists product_regional_prices_tenant on public.product_regional_prices;
drop policy if exists product_regional_prices_select on public.product_regional_prices;
drop policy if exists product_regional_prices_insert on public.product_regional_prices;
drop policy if exists product_regional_prices_update on public.product_regional_prices;
drop policy if exists product_regional_prices_delete on public.product_regional_prices;

create policy product_regional_prices_select
  on public.product_regional_prices for select to authenticated
  using (public.company_has_permission(company_id, 'products.view'));
create policy product_regional_prices_insert
  on public.product_regional_prices for insert to authenticated
  with check (public.company_has_permission(company_id, 'products.pricing'));
create policy product_regional_prices_update
  on public.product_regional_prices for update to authenticated
  using (public.company_has_permission(company_id, 'products.pricing'))
  with check (public.company_has_permission(company_id, 'products.pricing'));
create policy product_regional_prices_delete
  on public.product_regional_prices for delete to authenticated
  using (public.company_has_permission(company_id, 'products.pricing'));

drop policy if exists product_bundle_items_tenant on public.product_bundle_items;
drop policy if exists product_bundle_items_select on public.product_bundle_items;
drop policy if exists product_bundle_items_insert on public.product_bundle_items;
drop policy if exists product_bundle_items_update on public.product_bundle_items;
drop policy if exists product_bundle_items_delete on public.product_bundle_items;

create policy product_bundle_items_select
  on public.product_bundle_items for select to authenticated
  using (public.company_has_permission(company_id, 'products.view'));
create policy product_bundle_items_insert
  on public.product_bundle_items for insert to authenticated
  with check (public.company_has_permission(company_id, 'products.edit'));
create policy product_bundle_items_update
  on public.product_bundle_items for update to authenticated
  using (public.company_has_permission(company_id, 'products.edit'))
  with check (public.company_has_permission(company_id, 'products.edit'));
create policy product_bundle_items_delete
  on public.product_bundle_items for delete to authenticated
  using (public.company_has_permission(company_id, 'products.edit'));

drop policy if exists product_history_tenant on public.product_history;
drop policy if exists product_history_select on public.product_history;
drop policy if exists product_history_insert on public.product_history;

create policy product_history_select
  on public.product_history for select to authenticated
  using (public.company_has_permission(company_id, 'products.view'));
create policy product_history_insert
  on public.product_history for insert to authenticated
  with check (
    public.company_has_permission(company_id, 'products.create')
    or public.company_has_permission(company_id, 'products.edit')
    or public.company_has_permission(company_id, 'products.delete')
    or public.company_has_permission(company_id, 'products.pricing')
  );

-- >>>>> END SOURCE 416_catalog_products_permission_rls.sql <<<<<

-- >>>>> BEGIN SOURCE 420_catalog_product_price_tax.sql <<<<<
-- Catalog selling price: inclusive vs exclusive of tax, plus the percent used
-- to derive net/gross internally. Customers only ever see the gross total.

alter table public.catalog_products
  add column if not exists price_tax_mode text not null default 'inclusive';

alter table public.catalog_products
  drop constraint if exists catalog_products_price_tax_mode_check;

alter table public.catalog_products
  add constraint catalog_products_price_tax_mode_check
  check (price_tax_mode in ('inclusive', 'exclusive'));

alter table public.catalog_products
  add column if not exists tax_percent numeric(6, 3) not null default 0;

alter table public.catalog_products
  drop constraint if exists catalog_products_tax_percent_check;

alter table public.catalog_products
  add constraint catalog_products_tax_percent_check
  check (tax_percent >= 0 and tax_percent <= 100);

comment on column public.catalog_products.price_tax_mode is
  'Whether base_price (or subscription_price) already includes tax. Customers are shown the computed gross only.';

comment on column public.catalog_products.tax_percent is
  'Tax rate used to derive net and gross. Never published as a customer-facing amount.';

create or replace function public.catalog_products_enforce_sensitive_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_archive boolean;
  v_content_changed boolean;
  v_price_changed boolean;
begin
  if auth.role() is distinct from 'authenticated' then
    return new;
  end if;

  v_archive := new.deleted_at is distinct from old.deleted_at and new.deleted_at is not null;
  v_price_changed :=
    new.base_price is distinct from old.base_price
    or new.cost is distinct from old.cost
    or new.margin_percent is distinct from old.margin_percent
    or new.subscription_price is distinct from old.subscription_price
    or new.currency is distinct from old.currency
    or new.subscription_interval is distinct from old.subscription_interval
    or new.price_tax_mode is distinct from old.price_tax_mode
    or new.tax_percent is distinct from old.tax_percent;
  v_content_changed :=
    new.company_id is distinct from old.company_id
    or new.category_id is distinct from old.category_id
    or new.product_type is distinct from old.product_type
    or new.name is distinct from old.name
    or new.sku is distinct from old.sku
    or new.brand is distinct from old.brand
    or new.description is distinct from old.description
    or new.tax_class is distinct from old.tax_class
    or new.track_inventory is distinct from old.track_inventory
    or new.stock_quantity is distinct from old.stock_quantity
    or new.unit is distinct from old.unit
    or new.tags is distinct from old.tags
    or new.image_urls is distinct from old.image_urls
    or new.document_urls is distinct from old.document_urls
    or new.metadata is distinct from old.metadata
    or new.created_by is distinct from old.created_by
    or new.created_at is distinct from old.created_at
    or (new.is_active is distinct from old.is_active and not v_archive);

  if v_archive and not public.company_has_permission(old.company_id, 'products.delete') then
    raise exception 'product_permission_denied: products.delete' using errcode = '42501';
  end if;
  if v_content_changed and not public.company_has_permission(old.company_id, 'products.edit') then
    raise exception 'product_permission_denied: products.edit' using errcode = '42501';
  end if;
  if v_price_changed and not public.company_has_permission(old.company_id, 'products.pricing') then
    raise exception 'product_permission_denied: products.pricing' using errcode = '42501';
  end if;
  return new;
end;
$$;

create or replace function public.website_public_products(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_ctx record;
begin
  select * into v_ctx from internal.website_published_context(p_slug) limit 1;
  if not found or coalesce((v_ctx.sections->>'products')::boolean, false) is not true then
    return '[]'::jsonb;
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', item.id,
      'name', item.name,
      'description', left(coalesce(item.description, ''), 280),
      'price', item.customer_price,
      'currency', coalesce(nullif(btrim(item.currency), ''), 'USD'),
      'imageUrl', item.image_url,
      'imageUrls', item.image_urls
    ) order by item.name)
    from (
      select
        p.id,
        p.name,
        p.description,
        case
          when coalesce(p.tax_percent, 0) <= 0 then p.base_price
          when coalesce(p.price_tax_mode, 'inclusive') = 'exclusive'
            then round((p.base_price * (1 + p.tax_percent / 100.0))::numeric, 2)
          else p.base_price
        end as customer_price,
        p.currency,
        (
          select img
          from unnest(p.image_urls) as img
          where img ~ '^(https://[^[:space:]]+|http://(localhost|127\.0\.0\.1)(:[0-9]+)?/storage/v1/object/public/company-branding/[^[:space:]]+)$'
          limit 1
        ) as image_url,
        coalesce((
          select jsonb_agg(photo.img order by photo.ord)
          from (
            select img, ord
            from unnest(p.image_urls) with ordinality as listed(img, ord)
            where img ~ '^(https://[^[:space:]]+|http://(localhost|127\.0\.0\.1)(:[0-9]+)?/storage/v1/object/public/company-branding/[^[:space:]]+)$'
            limit 5
          ) photo
        ), '[]'::jsonb) as image_urls
      from public.catalog_products p
      where p.company_id = v_ctx.company_id
        and p.is_active
        and p.deleted_at is null
      order by p.name
      limit 24
    ) item
  ), '[]'::jsonb);
end;
$$;

comment on function public.website_public_products(text) is
  'Active catalog products for a published company website. Price is the customer gross total only.';

-- >>>>> END SOURCE 420_catalog_product_price_tax.sql <<<<<

-- >>>>> BEGIN SOURCE 422_catalog_product_aliases.sql <<<<<
-- Phase 1: optional product aliases / synonyms for AI catalog search.
-- Additive and non-destructive: default empty array; existing rows keep working.

alter table public.catalog_products
  add column if not exists aliases text[] not null default '{}'::text[];

comment on column public.catalog_products.aliases is
  'Optional customer-facing synonyms and trade names used by AI catalog search when VALUEOR_PRODUCT_ALIAS_SEARCH is enabled. Never includes cost/margin.';

create index if not exists idx_catalog_products_aliases_gin
  on public.catalog_products using gin (aliases)
  where deleted_at is null;

-- >>>>> END SOURCE 422_catalog_product_aliases.sql <<<<<

-- >>>>> BEGIN SOURCE 424_catalog_product_price_tax_unspecified.sql <<<<<
-- Third catalog tax display mode: 'unspecified' = do not mention tax in
-- customer-facing responses. Display-only: price math matches 'inclusive'.
-- Default stays 'inclusive'; existing rows are not rewritten.

alter table public.catalog_products
  drop constraint if exists catalog_products_price_tax_mode_check;

alter table public.catalog_products
  add constraint catalog_products_price_tax_mode_check
  check (price_tax_mode in ('inclusive', 'exclusive', 'unspecified'));

comment on column public.catalog_products.price_tax_mode is
  'inclusive: price includes tax. exclusive: tax is added on top. unspecified: do not mention tax to customers (display-only; priced like inclusive). Customers are shown the computed gross only.';

-- >>>>> END SOURCE 424_catalog_product_price_tax_unspecified.sql <<<<<
