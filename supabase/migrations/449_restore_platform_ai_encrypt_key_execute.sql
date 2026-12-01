-- Restore authenticated EXECUTE on platform_ai_encrypt_key for Platform Admin UI.
-- Migration 284 revoked EXECUTE from authenticated as a blanket crypto harden pass,
-- which broke Settings → Platform AI → Save encrypted key (RPC called with user JWT).
--
-- Safety:
-- - Function body already enforces public.is_super_admin().
-- - anon / public remain without EXECUTE (migration 283).
-- - platform_ai_decrypt_key and platform_ai_crypto_secret stay service_role-only.

grant execute on function public.platform_ai_encrypt_key(text) to authenticated;

comment on function public.platform_ai_encrypt_key(text) is
  'Encrypts a Platform AI provider API key. Callable by authenticated JWTs; body requires is_super_admin(). Never returns plaintext after storage.';
