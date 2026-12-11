# Internal schema security audit (Contabo RO — 2026-12-11)

**Scope:** read-only inspection after emergency `GRANT USAGE ON SCHEMA internal` for login/`load_user_auth_context`.  
**Production permissions were not modified by this PR.**

## Verified live grants (RO)

| Privilege | anon | authenticated | service_role |
|-----------|------|---------------|--------------|
| `USAGE` on schema `internal` | true | true | true |
| `EXECUTE` `internal.load_user_auth_context` | true | true | true |
| `EXECUTE` `public.load_user_auth_context` | true | true | true |

Definer summary (internal schema): ~146 `SECURITY DEFINER`, ~8 invoker.

Sensitive helpers also executable by anon today: `approve_company_v1`, `create_company_v1`, `current_company_id`, `is_super_admin`, `user_has_permission`.

## Root cause of the 403

Dump/restore cutover dropped schema `USAGE` while function EXECUTE grants remained. PostgREST then failed resolving `internal` objects inside `load_user_auth_context`, surfacing as auth-context 403 and false “needs company onboarding”.

Migration `495` (PR-B) re-asserts the required `USAGE` grants in Git. Live SQL was applied earlier; ledger still at 494 pending approved bookkeeping.

## Least-privilege assessment

**Keep (required for login):**

- `GRANT USAGE ON SCHEMA internal TO anon, authenticated, service_role`
- `EXECUTE` on `load_user_auth_context` for `authenticated` (and typically `anon` for pre-session RPC paths used by Auth)

**Review before any REVOKE (do not apply without staging proof):**

1. Whether `anon` needs `EXECUTE` on `approve_company_v1` / `create_company_v1` / `is_super_admin` / `user_has_permission`, or only `authenticated` + `service_role`.
2. Confirm every `SECURITY DEFINER` function sets a fixed `search_path` (no mutable `public` first).
3. Confirm no `GRANT SELECT/INSERT/...` on `internal` tables to `anon`/`authenticated` (functions only).

## Proposed follow-up migration (NOT in this PR apply path)

A future reviewed migration may:

```sql
-- Example only — DO NOT APPLY until staging login/onboarding proves safe.
-- REVOKE EXECUTE ON FUNCTION internal.is_super_admin() FROM anon;
-- REVOKE EXECUTE ON FUNCTION internal.approve_company_v1(...) FROM anon;
```

Ship only after explicit regression of: login, refresh, company create/approve, permission checks.

## Safety

- No Production REVOKE/GRANT in this workstream beyond the already-documented emergency USAGE fix.
- Cloudflare/DNS/API deploy untouched.
