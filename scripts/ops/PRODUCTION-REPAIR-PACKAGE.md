# ValueOR — Production Repair Package (Master)

**Status:** Prepared only. No production mutation authorized yet.  
**Cloud:** `lfbtnskmvibikalsxwsm`  
**Live Contabo FE SHA:** `69e324db621af397a4926e627aee52b6303689db`  
**Remote tip (confirmed 2026-11-18):** version `447` / name `whatsapp_connection_lifecycle` — **do not re-run or alter 447**.  
**B.2:** preserve local load-gate; deploy only after schema verify.  
**Operator run order:** `OPERATOR-SQL-PACKAGE.md`

## Gate checklist (all required before apply)

| # | Gate | Evidence |
|---|------|----------|
| 1 | Reconcile SQL | Paste JSON from `g1-readonly-migration-history-reconcile.sql` |
| 2 | Backup | Dashboard backup ID+UTC **or** offsite dump filename+UTC+SHA256 |
| 3 | Preflight | `repair-preflight-readonly.sql` — no history/object mismatch |
| 4 | Written approval | “Apply Track A then Track B(+dependents) on Cloud.” |

## Why `migration_rows=[]` (confirmed inventory)

Exact filter `version in ('398'…'424')` returned no rows while `latest_applied=447` (`whatsapp_connection_lifecycle`) and website/tax objects are absent. That is a **history hole**, not applied-but-invisible schema. Reconcile SQL still required to rule out padding/name-only edge cases for 390–450.

## Exact apply order (skip any version reconcile marks already recorded)

| # | File | Class | Deps | Re-run? | Rollback |
|---|------|-------|------|---------|----------|
| 1 | `398_web_presence_entitlements.sql` | Additive seed (features/permissions); upsert | feature/permissions tables | Mostly yes (ON CONFLICT) | Manual delete seeds (lossy) |
| 2 | `399_web_presence_data_foundation.sql` | Create tables+RLS+triggers | 398 | Partial (`IF NOT EXISTS`) | Restore backup |
| 3 | `400_web_chat_public_backend.sql` | Tables+RPCs+grants | 399 | Partial | Restore backup |
| 4 | `401_web_chat_public_staff_reply_guard.sql` | Function replace | 400 | Yes (`CREATE OR REPLACE`) | Restore / prior fn |
| 5 | `402_web_chat_shared_rate_limit.sql` | Table+fn | 400 | Partial | Restore backup |
| 6 | `403_website_public_surface.sql` | RPC+grants (`website_public_resolve`) | 399 | Yes (replace) | Restore / prior fn |
| 7 | `404_website_gallery.sql` | Column+storage+resolve replace | 403 | Partial | Restore backup |
| 8 | `405_website_public_branding.sql` | Resolve replace | 404 | Yes | Prior fn |
| 9 | `406_website_studio_content.sql` | Column+resolve replace | 405 | Partial | Restore backup |
| 10 | `407_website_booking_branches.sql` | RPC | 399 | Yes | Drop fn |
| 11 | `408_website_public_products.sql` | RPC | 399+catalog | Yes | Drop fn |
| 12 | `409_website_slug_available.sql` | RPC | 399 | Yes | Drop fn |
| 13 | `410_website_service_pricing.sql` | RPC (if missing) | 399 | Yes | Drop fn |
| 14 | `419_website_public_product_images.sql` | Replace products RPC (if missing) | 408 | Yes | Prior fn |
| 15 | `418_catalog_product_type_real_estate.sql` | Check constraint replace (if missing) | catalog_products | Drop/recreate constraint | Restore |
| 16 | `420_catalog_product_price_tax.sql` | Columns+trigger/RPC touch | catalog; products RPC chain | Partial | Restore |
| 17 | `422_catalog_product_aliases.sql` | Column+index | catalog_products | Yes (`IF NOT EXISTS`) | Drop column |
| 18 | `424_catalog_product_price_tax_unspecified.sql` | Constraint replace | 420 | Drop/recreate | Restore |
| 19 | `434_web_widget_enable_restores_channel.sql` | Fn replace (if missing) | 399/400 | Yes | Prior fn |

**Out of scope / do not apply in this window unless product asks:** 416, 421, 423, 425–446, **447**, 448+.  
**Never** hand-insert `schema_migrations` rows to fake success.

## Execution method (when approved)

1. Prefer Supabase SQL Editor or CLI `supabase db push` / `migration up` against Cloud **only after approval**, applying **missing files in order**.  
2. After each file (or batch), confirm objects for that step before continuing.  
3. On failure: **STOP**. Do not skip ahead. Do not invent history rows.

## Verification

1. `repair-postverify-readonly.sql` — all `required_true` true; versions recorded; `remote_447` still `whatsapp_connection_lifecycle`.  
2. REST: `web_presence_pages`, `web_chat_widgets` not PGRST205; catalog tax select not 42703.  
3. RPC: `website_public_resolve`, `website_public_products`, `website_slug_available` not PGRST202.  
4. App: Website Builder leaves infinite skeleton; Web Chat widget config loads; public site resolve works for a published slug.  
5. Then separate approval: deploy Phase B.2 FE to Contabo.

## Backup / restore

See operator steps in Phase B.6 report. Repo refs:

- `docs/operations/backup-disaster-recovery.md`
- `docs/operations/production-release-preparation.md` (`rehearse-production-copy.mjs` dump/restore to `valueor_rehearsal` only)
- Dashboard: https://supabase.com/dashboard/project/lfbtnskmvibikalsxwsm/database/backups

**Limitations:** restore reverts whole DB since restore point; Storage objects not fully in DB backup; no per-migration down scripts for Track A tables.

## Rollback

1. Prefer dashboard restore / PITR to pre-repair point, or restore offsite dump into a **new** project first.  
2. Keep Contabo FE at `69e324db…`, Vercel `app`, Hetzner available.  
3. Do not DNS-cut during repair.
