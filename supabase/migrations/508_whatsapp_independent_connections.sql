-- 508 — Independent WhatsApp connections per company.
-- Additive. Does not rewrite Meta credentials, phone numbers, WABA IDs, or Evolution tokens.
-- Existing Meta and Evolution rows are backfilled into connection records.

create table if not exists public.company_whatsapp_connections (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  provider_type text not null check (provider_type in ('meta_cloud', 'evolution')),
  phone_number text,
  provider_account_id text not null default '',
  connection_status text not null default 'disconnected'
    check (connection_status in ('connected', 'connecting', 'disconnected', 'error')),
  enabled boolean not null default false,
  is_default boolean not null default false,
  webhook_configured boolean not null default false,
  last_verified_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, provider_type, provider_account_id)
);

create unique index if not exists company_whatsapp_connections_provider_account_uidx
  on public.company_whatsapp_connections (provider_type, provider_account_id)
  where nullif(trim(provider_account_id), '') is not null;

create unique index if not exists company_whatsapp_connections_phone_uidx
  on public.company_whatsapp_connections (provider_type, phone_number)
  where nullif(trim(phone_number), '') is not null;

create unique index if not exists company_whatsapp_connections_one_default_uidx
  on public.company_whatsapp_connections (company_id)
  where is_default;

create index if not exists company_whatsapp_connections_company_idx
  on public.company_whatsapp_connections (company_id, provider_type);

create table if not exists public.company_whatsapp_workflow_routes (
  company_id uuid not null references public.companies(id) on delete cascade,
  workflow_key text not null
    check (workflow_key in ('appointment_reminder', 'notification', 'conversation_outbound')),
  connection_id uuid not null references public.company_whatsapp_connections(id) on delete cascade,
  updated_at timestamptz not null default now(),
  primary key (company_id, workflow_key)
);

alter table public.company_whatsapp_connections enable row level security;
alter table public.company_whatsapp_workflow_routes enable row level security;

drop policy if exists company_whatsapp_connections_select on public.company_whatsapp_connections;
create policy company_whatsapp_connections_select
  on public.company_whatsapp_connections for select
  using (
    auth.role() = 'authenticated'
    and (public.is_super_admin() or company_id = public.current_company_id())
  );

drop policy if exists company_whatsapp_workflow_routes_select on public.company_whatsapp_workflow_routes;
create policy company_whatsapp_workflow_routes_select
  on public.company_whatsapp_workflow_routes for select
  using (
    auth.role() = 'authenticated'
    and (public.is_super_admin() or company_id = public.current_company_id())
  );

grant select on table public.company_whatsapp_connections to authenticated;
grant select on table public.company_whatsapp_workflow_routes to authenticated;
grant select, insert, update, delete on table public.company_whatsapp_connections to service_role;
grant select, insert, update, delete on table public.company_whatsapp_workflow_routes to service_role;

-- Backfill Meta Cloud connections from existing settings. Credentials stay in company_whatsapp_settings.
insert into public.company_whatsapp_connections (
  company_id,
  provider_type,
  phone_number,
  provider_account_id,
  connection_status,
  enabled,
  is_default,
  webhook_configured,
  last_verified_at
)
select
  s.company_id,
  'meta_cloud',
  null,
  trim(s.phone_number_id),
  case
    when s.enabled and nullif(trim(s.phone_number_id), '') is not null then 'connected'
    else 'disconnected'
  end,
  coalesce(s.enabled, false),
  false,
  nullif(trim(s.webhook_verify_token), '') is not null,
  s.updated_at
from public.company_whatsapp_settings s
where nullif(trim(s.phone_number_id), '') is not null
on conflict (company_id, provider_type, provider_account_id) do nothing;

-- Backfill Evolution connections. Open + phone is required before status can be connected.
insert into public.company_whatsapp_connections (
  company_id,
  provider_type,
  phone_number,
  provider_account_id,
  connection_status,
  enabled,
  is_default,
  webhook_configured,
  last_verified_at,
  last_error
)
select
  e.company_id,
  'evolution',
  nullif(trim(coalesce(e.phone_number, '')), ''),
  trim(e.instance_name),
  case
    when e.connection_state = 'open' and nullif(trim(coalesce(e.phone_number, '')), '') is not null then 'connected'
    when e.connection_state = 'connecting' then 'connecting'
    else 'disconnected'
  end,
  coalesce(e.enabled, false),
  false,
  nullif(trim(e.instance_name), '') is not null,
  e.updated_at,
  e.last_error
from public.company_evolution_whatsapp_settings e
where nullif(trim(e.instance_name), '') is not null
on conflict (company_id, provider_type, provider_account_id) do nothing;

-- Prefer the legacy active provider as the default connection when that connection exists.
update public.company_whatsapp_connections c
set is_default = true,
    updated_at = now()
from public.company_whatsapp_active_provider p
where c.company_id = p.company_id
  and c.enabled
  and (
    (p.provider = 'meta_cloud' and c.provider_type = 'meta_cloud')
    or (p.provider = 'evolution_api' and c.provider_type = 'evolution')
  )
  and not exists (
    select 1
    from public.company_whatsapp_connections d
    where d.company_id = c.company_id
      and d.is_default
  );

-- Companies with a Meta connection and no default keep Meta as default.
update public.company_whatsapp_connections c
set is_default = true,
    updated_at = now()
where c.provider_type = 'meta_cloud'
  and c.enabled
  and not exists (
    select 1
    from public.company_whatsapp_connections d
    where d.company_id = c.company_id
      and d.is_default
  );
