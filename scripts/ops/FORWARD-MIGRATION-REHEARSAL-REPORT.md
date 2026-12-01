# Forward Migration Rehearsal Report

**Environment:** local Postgres `127.0.0.1:54322/postgres` (transaction rolled back)  
**Forward file:** `20261118144500_valueor_website_catalog_cloud_repair.sql`  
**SHA256:** `e0fbfcf879e3abd7bcf646ae2affe55e6b330dd91683b5577b3f685bcd568799`  
**CLI:** supabase via npx (see dry-run)  

## SQL hole-fill rehearsal (transaction + ROLLBACK)

| Check | Result |
|-------|--------|
| Apply forward SQL after simulating Cloud hole | PASS |
| Error | — |
| web_presence_pages | true |
| web_chat_widgets | true |
| website_public_resolve | true |
| website_public_products | true |
| price_tax_mode / aliases | true / true |
| 416 split policy catalog_products_select | true |
| feature web_presence_page / perm manage | true / true |
| tax mode allows unspecified (424) | true |
| Storage branding count before→after | 0 → 0 |
| Catalog row count before→after | 0 → 0 |
| **SQL rehearsal gate** | **PASS** |
| **Storage preservation gate** | **PASS** |

## CLI dry-run scope (local default target)

| Check | Result |
|-------|--------|
| Exit status | 1 |
| Proposes `20261118144500` | true |
| Proposes historical/excluded versions | false |
| Mentions `--include-all` | true |
| **CLI migration scope gate** | **FAIL** |

### Dry-run output (truncated)

```
{"target":{"kind":"local","host":"127.0.0.1","port":54322},"_tag":"Error","error":{"code":"DbPushMissingRemoteError","message":"Found local migration files to be inserted before the last migration on remote database.","suggestion":"\nRerun the command with --include-all flag to apply these migrations:\nsupabase/migrations/20261118144500_valueor_website_catalog_cloud_repair.sql\nsupabase/migrations/447_whatsapp_connection_lifecycle.sql\n"}}

npm warn Unknown env config "devdir". This will stop working in the next major version of npm. See `npm help npmrc` for supported config options.
npm warn Unknown project config "auto-install-peers". This will stop working in the next major version of npm. See `npm help npmrc` for supported config options.
npm warn Unknown project config "strict-peer-dependencies". This will stop working in the next major version of npm. See `npm help npmrc` for supported config options.
WARN: auth.email.enable_signup is deprecated and will be removed in v4, use auth.email.enabled instead.
WARN: auth.sms.enable_signup is deprecated and will be removed in v4, use auth.sms.enabled instead.
Target: local stack (127.0.0.1:54322)
DRY RUN: migrations will *not* be pushed to the database.

```

## Notes

- Rehearsal drops website/tax objects only inside a local transaction and always `ROLLBACK` — local durable data unchanged.
- This is **not** a full Production dump restore; dependency fidelity depends on local schema completeness.
- Multi-tenant authenticated browser E2E was **not** run in this pass (mark UNKNOWN in readiness gates).
