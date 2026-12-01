# ValueOR — Production Repair Plan (End-to-End Prep)

**Mode:** Prepare / rehearse / validate — **no Production mutation in this pass**  
**Project:** `lfbtnskmvibikalsxwsm`  
**Decision this pass:** **`BLOCKED`** (see gates) — forward SQL designed & locally rehearsed; Production apply not authorized.

## Cloud-proven gaps (operator Diagnostics)

Missing: website tables/RPCs/features/perms; catalog tax/aliases; 416 split RLS/enforce.  
Present: `catalog_products` (1×`product`); `company-branding` (13 objects); tip `447`/`whatsapp_connection_lifecycle` + numeric `20260728222949`.

## Chosen repair shape

**One forward migration** (do not blind-replay historical 398–424 via `--include-all`):

| Item | Value |
|------|--------|
| File | `supabase/migrations/20261118144500_valueor_website_catalog_cloud_repair.sql` |
| Version | `20261118144500` (> `20260728222949`) |
| SHA256 | `e0fbfcf879e3abd7bcf646ae2affe55e6b330dd91683b5577b3f685bcd568799` |
| Sources inlined | 398→409, **416**, 420, 422, 424 |
| Excluded | 410, 418, 419, 421, 423, 434, **447** |

### Expected resulting objects (high level)

- Features/permissions: `web_presence_page`, `web_chat_widget`, `web_presence.view|manage`
- Tables: `web_presence_pages`, `web_chat_widgets`, visitor sessions, message submissions, rate_limit_buckets
- RPCs: `website_public_resolve`, products, slug, booking catalog (+ contact/surface helpers)
- Catalog: split RLS (416), `price_tax_mode`/`tax_percent` (420), `aliases` (422), unspecified mode (424)
- Storage: gallery insert/delete policies on existing `company-branding` only

## Local SQL order inside forward file

398 entitlements → 399 tables/RLS → 400 chat backend → 401 staff guard → 402 rate limit → 403 public surface → 404 gallery → 405 branding resolve → 406 studio content → 407 booking → 408 products → 409 slug → **416 RLS** → **420 tax** → 422 aliases → 424 unspecified.

## CLI evidence (rehearsal)

`supabase db push --dry-run` against local stack **FAILS** scope gate: suggests `--include-all` and lists **forward file + `447_whatsapp_connection_lifecycle.sql`**.  
⇒ Unscoped CLI push is **unsafe** for Production.

## Intended Production procedure (requires separate approval)

1. Verified backup (+ Storage awareness).  
2. Explicit approval of this filename + SHA256.  
3. Execute **only** this file’s SQL in SQL Editor (or single-file execute) — **not** `db push --include-all`.  
4. Separately approved history recording method (must not re-run 447; must not forge unrun versions).  
5. Postverify + smokes.  
6. Separate Contabo B.2 deploy approval.

## Related artifacts

- `FORWARD-MIGRATION-STRATEGY.md`
- `FORWARD-MIGRATION-REHEARSAL-REPORT.md`
- `PRODUCTION-EXECUTION-APPROVAL.md` (blocked template)
- `PRODUCTION-ROLLBACK-PLAN.md`
- `PRODUCTION-POSTVERIFY-REPORT.md` (template; pending execute)
