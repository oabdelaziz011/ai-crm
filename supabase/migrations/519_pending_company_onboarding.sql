-- Keep the self-serve company draft on the server so email confirmation on
-- another device can finish onboarding without asking for the same details again.

create table if not exists app_runtime.pending_company_onboardings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  payload jsonb not null,
  branches jsonb null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

revoke all on table app_runtime.pending_company_onboardings from public, anon, authenticated;
grant select, insert, update, delete on table app_runtime.pending_company_onboardings to postgres, service_role;

comment on table app_runtime.pending_company_onboardings is
  'Server-side company onboarding draft saved at registration and consumed after the first confirmed login.';
