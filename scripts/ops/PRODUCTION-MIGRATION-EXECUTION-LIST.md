# ValueOR — Migration Execution List (Final Reconciliation)

**Date:** 2026-11-18  
**Cloud diagnostics:** consumed (8 gates)  
**Not an apply approval.** Current readiness: see `PRODUCTION-REPAIR-READINESS.md` → **`BLOCKED`**.  
**Never apply 447. Never forge `schema_migrations`. Never `db push` / `migration repair` under current authorization.**

## Evidence sources

| Kind | Source |
|------|--------|
| **Cloud-proven** | Operator Diagnostics JSON (8 gates) |
| **Local SQL** | `supabase/migrations/398*` … `447*` |
| **UNKNOWN** | Commercial helper *return values*; whether unrestricted CLI `--include-all` would pull unsafe extras |

## Final classification table

| Order | Ver | File | Class | Cloud-proven need | Deps |
|------:|----:|------|-------|-------------------|------|
| 1 | 398 | `398_web_presence_entitlements.sql` | **REQUIRED** | features/perms MISSING | feature_definitions, permissions, channel helpers EXISTS |
| 2 | 399 | `399_web_presence_data_foundation.sql` | **REQUIRED** | pages/widgets/sessions MISSING | 398 |
| 3 | 400 | `400_web_chat_public_backend.sql` | **REQUIRED** | submissions MISSING | 399 |
| 4 | 401 | `401_web_chat_public_staff_reply_guard.sql` | **REQUIRED** | Web Chat integrity | 400 |
| 5 | 402 | `402_web_chat_shared_rate_limit.sql` | **REQUIRED** | rate_limit_buckets MISSING | 400 |
| 6 | 403 | `403_website_public_surface.sql` | **REQUIRED** | resolve + published_context MISSING | 399 |
| 7 | 404 | `404_website_gallery.sql` | **REQUIRED** | gallery col UNKNOWN (pages MISSING); gallery_insert_policy=false | 403; bucket **EXISTS** |
| 8 | 405 | `405_website_public_branding.sql` | **REQUIRED** | resolve chain | 404 |
| 9 | 406 | `406_website_studio_content.sql` | **REQUIRED** | content + resolve (WB) | 405 |
| 10 | 407 | `407_website_booking_branches.sql` | **REQUIRED** | booking RPC MISSING | 399 |
| 11 | 408 | `408_website_public_products.sql` | **REQUIRED** | products RPC MISSING | 403 + catalog |
| 12 | 409 | `409_website_slug_available.sql` | **REQUIRED** | slug RPC MISSING | 399 |
| 13 | 410 | `410_website_service_pricing.sql` | **CONDITIONAL** | pricing RPC MISSING; not WB skeleton | 399 |
| 14 | 416 | `416_catalog_products_permission_rls.sql` | **REQUIRED (GATE)** | legacy tenant policy=true; split=false; enforce MISSING | catalog_products |
| 15 | 418 | `418_catalog_product_type_real_estate.sql` | **CONDITIONAL** | allowlist already OK for 1×`product`; adds `real_estate` only | catalog |
| 16 | 419 | `419_website_public_product_images.sql` | **NOT REQUIRED (current path)** | search_products/get_product_details key counts **0**; RPC superseded by 420 | skip for WB/tax |
| 17 | 420 | `420_catalog_product_price_tax.sql` | **REQUIRED** | tax cols MISSING | **416 then** catalog; ideally after 408 |
| 18 | 422 | `422_catalog_product_aliases.sql` | **REQUIRED** | aliases MISSING | catalog |
| 19 | 424 | `424_catalog_product_price_tax_unspecified.sql` | **REQUIRED** | completes tax modes for studio | 420 |
| 20 | 434 | `434_web_widget_enable_restores_channel.sql` | **CONDITIONAL** | widget fns MISSING; not WB table blocker | 399/400 |
| — | 421 | `421_sales_follow_up.sql` | **NOT REQUIRED** | out of WB/tax scope | — |
| — | 423 | `423_crm_concurrency_uniqueness.sql` | **NOT REQUIRED** | out of scope | — |
| — | 447 | `447_whatsapp_connection_lifecycle.sql` | **BLOCKED** | already recorded | — |
| — | 447 | `447_preferred_language_allow_de.sql` | **BLOCKED** | duplicate prefix vs remote | — |

## Dependency graph (final)

```text
398 → 399 → 400 → 401
              → 402
              → 434?
         → 403 → 404 → 405 → 406 → 407
                              → 408 → 420 → 424
                              → 409
                              → 410?
416 → 420   **GATE: do not run 420 alone**
418 ⟂ (optional; data-safe for current 1 row)
422 ⟂ catalog
241 bucket already EXISTS → 404 only adds gallery policies (insert policy currently false)
```

## 416 → 420 (hard rule)

Cloud-proven: `has_legacy_tenant_policy=true`, split policies false, enforce fn/trigger **MISSING**.  
Local SQL: 416 installs split RLS + enforce (no tax); 420 replaces enforce **with tax** and does **not** install 416 policies.  
**Forbidden:** apply 420 without 416 (or proven equivalent split RLS).  
**Required order:** … → **416** → 420 → 422 → 424.

## Minimal path to Website Builder + Catalog Tax

398→409, **416**, 420, 422, 424  
(+404 needs existing `company-branding` — **Cloud-proven EXISTS**)  
Optional later: 410, 418, 434. Skip 419 for this path.
