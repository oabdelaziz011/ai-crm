-- Re-assert schema USAGE grants required after dump/restore cutovers.
-- Migration 289 originally granted these; Contabo restore left them missing,
-- which broke public.load_user_auth_context (403 permission denied for schema internal)
-- and forced first-time company onboarding for valid users.
-- Idempotent.

grant usage on schema internal to postgres;
grant usage on schema internal to service_role;
grant usage on schema internal to authenticated;
grant usage on schema internal to anon;
