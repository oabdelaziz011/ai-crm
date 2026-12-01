# ValueOR — Operator SQL Package (read-only gates only)

**Project:** `lfbtnskmvibikalsxwsm`  
**Editor:** https://supabase.com/dashboard/project/lfbtnskmvibikalsxwsm/sql/new  
**No schema-changing SQL in this package.** Paste each file in order. Return each JSON result in chat.

## Step 1 — Reconcile (required)

File: `scripts/ops/g1-readonly-migration-history-reconcile.sql`  
Returns: `b5_reconcile` with `format_stats`, `target_probe`, `versions_390_to_450_or_website_named`, `name_keyword_hits`.

## Step 2 — Backup evidence (Dashboard / dump — not SQL)

1. Open https://supabase.com/dashboard/project/lfbtnskmvibikalsxwsm/database/backups  
2. Record: plan, PITR on/off, latest completed **backup ID + UTC**.  
3. Optional offsite: Session-pooler `pg_dump --format=custom` → filename + UTC + SHA256 only.

## Step 3 — Preflight (required before approval)

File: `scripts/ops/repair-preflight-readonly.sql`  
Returns: `repair_preflight` with `migration_targets`, `blocking_objects`, `remote_447`, `go_no_go_rules`.  
**STOP** on history/object mismatch.

## Step 4 — After approved apply (not now)

File: `scripts/ops/repair-postverify-readonly.sql`  
All `required_true` must be true; `remote_447_unchanged.name` must stay `whatsapp_connection_lifecycle`.

## Apply order (only after Steps 1–3 + written approval)

See `PRODUCTION-REPAIR-PACKAGE.md`. Skip any version already recorded. Never forge history. Never re-run 447.
