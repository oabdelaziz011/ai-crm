-- Additive first-party runtime tables for the Contabo migration.
-- Does not drop, rewrite, or disable auth, storage, realtime, or existing data.
-- Do not apply to Production until staging validation and explicit cutover approval.

create schema if not exists app_runtime;

create table if not exists app_runtime.auth_sessions (
  id text primary key,
  user_id uuid not null references auth.users(id),
  refresh_token_hash text not null unique,
  company_id uuid null references public.companies(id),
  expires_at timestamptz not null,
  revoked_at timestamptz null,
  created_at timestamptz not null default now()
);

create index if not exists auth_sessions_user_id_idx
  on app_runtime.auth_sessions (user_id);

create table if not exists app_runtime.auth_email_tokens (
  id uuid primary key default gen_random_uuid(),
  purpose text not null check (purpose in ('verification', 'password_reset', 'invitation')),
  token_hash text not null,
  user_id uuid not null references auth.users(id),
  email text not null,
  expires_at timestamptz not null,
  consumed_at timestamptz null,
  created_at timestamptz not null default now(),
  unique (purpose, token_hash)
);

create index if not exists auth_email_tokens_user_id_idx
  on app_runtime.auth_email_tokens (user_id);

revoke all on schema app_runtime from public;
revoke all on all tables in schema app_runtime from public, anon, authenticated;
grant usage on schema app_runtime to postgres, service_role;
grant select, insert, update, delete on all tables in schema app_runtime to postgres, service_role;

comment on schema app_runtime is
  'First-party session and email-token store. Production auth remains on GoTrue until cutover approval.';
