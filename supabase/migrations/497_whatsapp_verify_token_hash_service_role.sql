-- Meta webhook verification hashes the verify token through
-- public.whatsapp_verify_token_lookup_hash. The API calls that function as
-- service_role, which cannot see schema extensions, so digest() fails with
-- "function digest(text, unknown) does not exist" and verification returns 403.
-- Run as the function owner, which can execute extensions.digest.
-- Idempotent. Does not change stored verify tokens or channel rows.

create or replace function public.whatsapp_verify_token_lookup_hash(p_plaintext text)
returns text
language sql
immutable
security definer
set search_path = public, extensions
as $$
  select case
    when p_plaintext is null or length(trim(p_plaintext)) = 0 then ''
    else encode(extensions.digest(trim(p_plaintext), 'sha256'), 'hex')
  end;
$$;

revoke all on function public.whatsapp_verify_token_lookup_hash(text) from public;
grant execute on function public.whatsapp_verify_token_lookup_hash(text) to authenticated, service_role;
