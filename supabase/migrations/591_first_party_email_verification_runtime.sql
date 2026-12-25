-- 591 — First-party login reads email verification exemptions and policy.
-- Fresh databases that stop at the current main schema do not create these
-- app_runtime objects, so the login lookup fails closed as invalid credentials.
-- Additive only: create missing tables/columns. Do not rewrite users or passwords.

create schema if not exists app_runtime;

create table if not exists app_runtime.email_verification_policy (
  id text primary key,
  activated_at timestamptz not null,
  grace_days integer not null default 30,
  enforcement_state text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists app_runtime.email_verification_exemptions (
  user_id uuid primary key references auth.users(id),
  reason text not null,
  created_at timestamptz not null default now()
);

alter table app_runtime.auth_email_tokens
  add column if not exists company_id uuid;

revoke all on table app_runtime.email_verification_policy from public, anon, authenticated;
revoke all on table app_runtime.email_verification_exemptions from public, anon, authenticated;

grant usage on schema app_runtime to postgres, service_role;
grant select, insert, update, delete on table app_runtime.email_verification_policy to postgres, service_role;
grant select, insert, update, delete on table app_runtime.email_verification_exemptions to postgres, service_role;
