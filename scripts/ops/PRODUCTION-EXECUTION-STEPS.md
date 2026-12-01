# ValueOR — Exact Production Execution Steps (no apply until approval sentence)

**Decision target:** SQL Editor single-file only  
**File:** `supabase/migrations/20261118144500_valueor_website_catalog_cloud_repair.sql`  
**SHA256:** `e0fbfcf879e3abd7bcf646ae2affe55e6b330dd91683b5577b3f685bcd568799`  
**Project:** `lfbtnskmvibikalsxwsm`  
**Data posture:** Production contains TEST DATA ONLY (owner-confirmed).  
**Rollback reference:** local Docker volume `supabase_db_project` + repo migrations (not Supabase Pro backup).

## Pre-apply (already done / verified)

1. Local schema reference healthy (`supabase_db_project`, tip `449`, required WB/tax objects present).  
2. Forward SHA256 matched.  
3. Local hole-fill rehearsal PASS; CLI `--include-all` rejected.  
4. History reconcile script prepared: `PRODUCTION-HISTORY-RECONCILE-20261118144500.sql`.

## Apply (only after exact approval sentence)

1. Open SQL Editor for `lfbtnskmvibikalsxwsm`.  
2. Paste **entire** contents of `20261118144500_valueor_website_catalog_cloud_repair.sql` (UTF-8, no BOM).  
3. Run once. Stop on any error — do not continue to history.  
4. On success only: run `PRODUCTION-HISTORY-RECONCILE-20261118144500.sql`.  
5. Run `repair-postverify-readonly.sql` (updated for forward-only history).  
6. Fill `PRODUCTION-POSTVERIFY-REPORT.md`.  
7. Contabo Phase B.2 FE deploy remains a **separate** approval.

## Forbidden

- `supabase db push --include-all`  
- Re-apply / repair **447**  
- Inserting forged history rows for 398–424  
- Creating a second migration file
