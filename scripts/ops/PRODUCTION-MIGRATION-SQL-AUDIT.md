# ValueOR — Production Migration SQL Audit

**Phase:** Production Migration SQL Audit only  
**Date (local):** 2026-11-18  
**Cloud project:** `lfbtnskmvibikalsxwsm`  
**Scope:** Local SQL review of versions  
`398, 399, 400, 401, 402, 403, 404, 405, 406, 407, 408, 409, 410, 418, 419, 420, 422, 424, 434`  
**Not performed:** remote execution, schema changes, `schema_migrations` edits, deploy, DNS/Auth/env changes.

## Remote evidence used (operator-provided; not re-fetched)

| Fact | Value |
|------|--------|
| Applied rows | 317 |
| Tip | `447` / `whatsapp_connection_lifecycle` |
| Target rows 398–424 | empty (Reconcile + Preflight) |
| Blocking website/catalog objects | missing (except `catalog_products` table) |
| Rule | Never re-run **447**; never hand-write `schema_migrations` |

## Files reviewed

| Version | File |
|--------:|------|
| 398 | `supabase/migrations/398_web_presence_entitlements.sql` |
| 399 | `supabase/migrations/399_web_presence_data_foundation.sql` |
| 400 | `supabase/migrations/400_web_chat_public_backend.sql` |
| 401 | `supabase/migrations/401_web_chat_public_staff_reply_guard.sql` |
| 402 | `supabase/migrations/402_web_chat_shared_rate_limit.sql` |
| 403 | `supabase/migrations/403_website_public_surface.sql` |
| 404 | `supabase/migrations/404_website_gallery.sql` |
| 405 | `supabase/migrations/405_website_public_branding.sql` |
| 406 | `supabase/migrations/406_website_studio_content.sql` |
| 407 | `supabase/migrations/407_website_booking_branches.sql` |
| 408 | `supabase/migrations/408_website_public_products.sql` |
| 409 | `supabase/migrations/409_website_slug_available.sql` |
| 410 | `supabase/migrations/410_website_service_pricing.sql` |
| 418 | `supabase/migrations/418_catalog_product_type_real_estate.sql` |
| 419 | `supabase/migrations/419_website_public_product_images.sql` |
| 420 | `supabase/migrations/420_catalog_product_price_tax.sql` |
| 422 | `supabase/migrations/422_catalog_product_aliases.sql` |
| 424 | `supabase/migrations/424_catalog_product_price_tax_unspecified.sql` |
| 434 | `supabase/migrations/434_web_widget_enable_restores_channel.sql` |

**Related out-of-scope but material:** `416_catalog_products_permission_rls.sql` (see § Conflicts).  
**Local duplicate (out of apply set):** `447_preferred_language_allow_de.sql` vs remote/local `447_whatsapp_connection_lifecycle.sql`.

---

## Dependency graph (proposed)

```text
398 entitlements/permissions
 └── 399 tables: web_presence_pages, web_chat_widgets, web_chat_visitor_sessions + RLS
      ├── 400 message submissions + public web_chat RPCs (service_role)
      │    ├── 401 staff-reply trigger on conversation_messages
      │    ├── 402 rate_limit_buckets + consume RPC (service_role; DELETE inside fn)
      │    └── 434 replaces validate_refs + sync_channel_state (after 399/400)
      ├── 403 website_public_resolve + contact + internal.website_published_context
      │    ├── 404 gallery column + storage policies + resolve replace
      │    │    └── 405 branding resolve replace
      │    │         └── 406 content column + resolve replace
      ├── 407 website_booking_catalog (reads web_presence_pages)
      ├── 408 website_public_products
      │    └── 419 products RPC replace + tool_definitions description UPDATE
      │         └── 420 products RPC replace again (tax-aware) + tax columns
      │              └── 424 extends price_tax_mode check
      ├── 409 website_slug_available
      └── 410 website_service_pricing (reads web_presence_pages)

418 catalog product_type check (+ real_estate)     [independent of website chain]
422 catalog aliases column                         [independent; needs catalog_products]
```

**RPC final winners if full chain runs:**  
- `website_public_resolve` ← **406** (latest among 403–406)  
- `website_public_products` ← **420** (latest among 408→419→420)  
- `internal.web_chat_widgets_*` ← **434** (latest vs 399/400)

---

## Per-migration audit

### 398 — REQUIRED
- **Purpose:** Seed `web_presence_page` / `web_chat_widget` features + `web_presence.view|manage` permissions; attach to admin/manager templates and existing system Admin roles.
- **SQL class:** Additive DML (`INSERT … ON CONFLICT`); fail-closed `DO` block; one `GRANT` path via prior patterns / template inserts.
- **Destructive:** No `DROP TABLE` / `TRUNCATE` / bare `DELETE`.
- **Data impact:** Inserts permission rows for matching Admin roles (additive).
- **Deps:** `feature_definitions`, `permissions`, `roles`, `role_permissions`, `platform_role_template_permissions`, `internal.resolve_channel_commercial_feature_code`, `internal.is_noncommercial_channel_catalog_key`.
- **Idempotent:** Mostly yes (`ON CONFLICT`); re-run safe if seeds already present.
- **Rollback:** Manual seed removal (lossy); prefer backup restore.

### 399 — REQUIRED
- **Purpose:** Create `web_chat_widgets`, `web_presence_pages`, `web_chat_visitor_sessions`; helpers; RLS; grants; `web_presence_provision_widget`.
- **SQL class:** `CREATE TABLE IF NOT EXISTS`; many `CREATE OR REPLACE FUNCTION`; `DROP TRIGGER/POLICY IF EXISTS` then recreate; RLS enable; `REVOKE`/`GRANT`.
- **Destructive:** No table drops. Policy/trigger replace only.
- **Data impact:** No mass UPDATE/DELETE of tenant rows at apply time. Provision function can INSERT channels/widgets when called later.
- **Deps:** 398; `company_channels`, `communication_channels` (`web_chat`), `set_updated_at` (or equivalent), workspace lock helpers.
- **Idempotent:** Partial (IF NOT EXISTS / OR REPLACE). Partial failure mid-file can leave incomplete objects — stop and restore.
- **Rollback:** Backup restore.

### 400 — REQUIRED
- **Purpose:** `web_chat_message_submissions` + public web chat service RPCs; sync widget→channel trigger (contains `UPDATE company_channels` inside function body).
- **Grants:** Authenticated select on submissions; service_role execute on public RPCs; anon denied on tables.
- **Deps:** 399.
- **Idempotent:** Partial. Re-run mostly OK via OR REPLACE / IF NOT EXISTS.
- **Risk:** Replaces `internal.web_chat_widgets_sync_channel_state` (later superseded by 434 if applied).

### 401 — REQUIRED (Web Chat integrity)
- **Purpose:** Trigger preventing unsafe staff replies on public web chat conversations.
- **Deps:** 400 + `conversation_messages`.
- **Idempotent:** Yes (`CREATE OR REPLACE` + drop/create trigger).
- **Data:** None at apply time.

### 402 — REQUIRED (matches missing `web_chat_rate_limit_buckets`)
- **Purpose:** Rate-limit table + `web_chat_rate_limit_consume`.
- **DELETE/UPDATE:** Only inside the consume function (runtime), not a one-shot production backfill.
- **Deps:** 400 (operationally); service_role only.
- **Idempotent:** Partial.

### 403 — REQUIRED
- **Purpose:** `internal.website_published_context`, `website_public_resolve`, `website_public_submit_contact` (can INSERT leads when called).
- **Grants:** anon/authenticated execute on public RPCs; internal context service_role only.
- **Deps:** 399 (+ leads/pipeline assumptions in contact RPC).
- **Idempotent:** Yes for functions.
- **Risk:** Contact RPC writes leads at runtime (by design).

### 404 — REQUIRED (gallery column + storage policies + resolve)
- **Purpose:** `web_presence_pages.gallery`; storage policies on `company-branding`; replace resolve.
- **Deps:** 403; storage bucket `company-branding` must exist.
- **DROP:** constraint if exists; drop/recreate two storage policies.
- **Idempotent:** Partial.
- **Risk:** Requires existing branding bucket; policy replace is intentional.

### 405 — REQUIRED
- **Purpose:** Resolve includes brand center fields.
- **Deps:** 404 (ordered); brand tables/functions already on Cloud (assumed — catalog/companies exist).
- **Idempotent:** Yes (`CREATE OR REPLACE`).

### 406 — REQUIRED
- **Purpose:** `web_presence_pages.content` + final resolve shape for studio.
- **Deps:** 405.
- **Idempotent:** Partial (`ADD COLUMN IF NOT EXISTS` + replace fn).

### 407 — REQUIRED (public booking catalog RPC; inventory gap for public site)
- **Purpose:** `website_booking_catalog`.
- **Deps:** 399 (+ branches/offers tables already present).
- **Idempotent:** Yes.

### 408 — REQUIRED
- **Purpose:** Initial `website_public_products`.
- **Deps:** 399 + `catalog_products` + `internal.website_published_context` (403+).
- **Idempotent:** Yes (later replaced by 419/420).

### 409 — REQUIRED
- **Purpose:** `website_slug_available`.
- **Deps:** 399.
- **Idempotent:** Yes.

### 410 — CONDITIONAL
- **Purpose:** `website_service_pricing` for published booking pricing.
- **Needed for:** Booking price display on public site / studio pricing reads.  
- **Not strictly required** to clear Website Builder infinite load / tax column 42703 / pages PGRST205.
- **Deps:** 399 + pricing tables.
- **Idempotent:** Yes.

### 418 — CONDITIONAL / default NOT REQUIRED for blocker repair
- **Purpose:** Expand `catalog_products_product_type_check` to include `real_estate`.
- **Destructive risk:** `DROP CONSTRAINT` + `ADD CONSTRAINT` — **fails** if any row has `product_type` outside the new list; also **narrows** if a later (unreviewed) constraint already allowed more types (none found after 418 in repo).
- **Deps:** `catalog_products` only.
- **Website Builder blockers:** No.
- **Idempotent:** Re-run OK if constraint text matches and data complies.

### 419 — CONDITIONAL (skippable if 420 applied immediately after 408)
- **Purpose:** Replace `website_public_products` with `imageUrls`; **UPDATE `tool_definitions`** descriptions for `search_products` / `get_product_details`.
- **Data-changing:** Yes (tool description text only; keyed update).
- **Deps:** 408; `catalog_products.image_urls` (exists since migration 249).
- **Note:** **420 fully replaces the same RPC** with tax + images. If 420 is applied, 419’s RPC body is redundant; 419’s tool_definitions UPDATEs would be skipped unless 419 is still run.
- **Recommendation:** Run **419 before 420** if AI tool copy for photos is desired; else mark optional.

### 420 — REQUIRED
- **Purpose:** Add `price_tax_mode`, `tax_percent`; replace `catalog_products_enforce_sensitive_update`; replace `website_public_products` (tax-aware).
- **DROP:** check constraints if exist, then recreate.
- **Deps:** `catalog_products`; for products RPC: 403 context + preferably 408/419 chain; **`image_urls` / `document_urls` columns** (249+).
- **Conflict:** Also defined in **416** (out of set). Applying 420 **overwrites** 416’s enforce function with a tax-aware version (forward-compatible if 416 already applied). If **416 is missing**, 420 installs enforce trigger/function but **does not** install 416’s split RLS policies (legacy permissive catalog policies may remain — security/product risk).
- **Idempotent:** Partial (`ADD COLUMN IF NOT EXISTS`; constraint drop/add; OR REPLACE).

### 422 — REQUIRED (inventory: `aliases` missing)
- **Purpose:** `aliases text[]` + GIN index.
- **Deps:** `catalog_products`.
- **Idempotent:** Yes (`IF NOT EXISTS`).
- **Data:** Default `'{}'` — non-destructive.

### 424 — REQUIRED (completes tax mode used by studio)
- **Purpose:** Allow `price_tax_mode = 'unspecified'`.
- **Deps:** 420.
- **Risk:** Constraint replace fails if illegal values exist (unlikely if 420 just applied with default `inclusive`).
- **Idempotent:** Re-run OK if definition matches.

### 434 — CONDITIONAL (strongly recommended after 399/400)
- **Purpose:** Fix widget enable → restore soft-deleted `company_channels` (`UPDATE` inside sync function).
- **Deps:** 399/400 objects.
- **Not required** to create missing tables/columns, but **required** for correct enable/disable behavior in production Web Chat.
- **Idempotent:** Yes (`CREATE OR REPLACE`).
- **Conflict with 425–447:** Only this file in 425–447 range references these widget helpers (among website keywords). Safe to apply as backfill while tip stays 447; does not touch version 447.

---

## Conflicts with 425–447 and duplicate 447

| Topic | Finding |
|-------|---------|
| Remote 447 | `whatsapp_connection_lifecycle` — **do not re-run** |
| Local duplicate 447 | Second file `447_preferred_language_allow_de.sql` must **not** be applied as 447; renumber outside this repair if ever needed |
| Function overwrite risk vs tip | Repo grep of 421–447 (excl. 434) shows **no** further replaces of `website_public_*` / `web_chat_widgets_*` / tax constraints. **416** (before hole end) is the main catalog enforce/RLS peer of **420** |
| Privilege migrations 441/442 | No direct `web_presence`/`web_chat_*` mentions; new tables from 399/400 bring their own grants — align with least-privilege intent (authenticated + RLS; anon denied) |
| Applying “old” numbers after tip 447 | Operationally a **backfill**, not a linear CLI push of everything; record versions only via normal migration apply tooling after SQL succeeds — **never forge rows** |

---

## Safety on a live tenant database

| Concern | Assessment |
|---------|------------|
| Mass DELETE/TRUNCATE of tenant data | **Not present** at migration apply time in this set |
| Runtime DELETE | 402 rate-limit function only |
| Runtime UPDATE | Channel sync (400/434), session/message helpers (400), tool_definitions (419) |
| Additive tables/columns | Yes for core gap |
| CHECK constraint failures | **418**, **424** (and 420 checks) can fail if dirty data |
| Partial apply | **Stop**; restore from backup; do not skip ahead |
| Idempotent re-run | Functions/policies mostly yes; prefer clean one-pass after backup |

---

## Points that can still block execution even with a documented backup

1. **No written production-apply approval** (this audit is not approval).  
2. **416 status unknown** — if missing, catalog write RLS may remain pre-416; recommend reconcile probe for `416` before/with catalog track.  
3. **Storage bucket `company-branding`** must exist before 404 policies are useful/valid.  
4. **398/399/403 fail-closed checks** depend on channel commercial helpers / anon privilege probes — failure aborts that file.  
5. **Tooling:** Supabase CLI may not auto-apply “older” missing versions when tip is 447 without an explicit include/backfill procedure — plan the apply method before execution.  
6. **History ↔ object mismatch** on any version → hard stop.  
7. **447 local duplicate** must not be confused into the apply set.

---

## Classification summary

See companion file: `scripts/ops/PRODUCTION-MIGRATION-EXECUTION-LIST.md`.

| Class | Versions |
|-------|----------|
| REQUIRED | 398, 399, 400, 401, 402, 403, 404, 405, 406, 407, 408, 409, 420, 422, 424 |
| CONDITIONAL | 410, 418, 419, 434 |
| NOT REQUIRED | (none in set for core blockers; 418 often skippable for WB) |
| BLOCKED | **447** (any variant); any hand edit of `schema_migrations`; any file already recorded with matching objects |

---

## Explicit non-actions (this phase)

- No Supabase Cloud SQL execution  
- No production DB connection  
- No migration apply  
- No `schema_migrations` modification  
- No deploy / DNS / Auth / env changes  
- No destructive git operations  

**This document is review and preparation only — not approval to change production.**

---

## Addendum — Master Readiness Audit (2026-11-18)

### Additional files reviewed

| Version | File | Classification update |
|--------:|------|------------------------|
| 416 | `416_catalog_products_permission_rls.sql` | **REQUIRED (GATE)** before 420 |
| 421 | `421_sales_follow_up.sql` | **NOT REQUIRED** (WB/tax); local/dev header |
| 423 | `423_crm_concurrency_uniqueness.sql` | **NOT REQUIRED** |
| 447 | `447_whatsapp_connection_lifecycle.sql` | **BLOCKED** (matches remote tip name) |
| 447 | `447_preferred_language_allow_de.sql` | **BLOCKED** (duplicate prefix; replaces `update_my_profile`) |
| 241 | `241_company_brand_center.sql` | Out of hole set; **creates** `company-branding` bucket that 404 assumes |

### 416 vs 420 (detail)

- 416: drops legacy `catalog_products_tenant` (and related), creates command-split policies; enforce fn **without** tax fields; same for categories/regional/bundle/history.  
- 420: `ADD COLUMN` tax fields; **CREATE OR REPLACE** same enforce fn **with** tax in `v_price_changed`; replaces `website_public_products`.  
- 420 does **not** recreate 416 policies → running 420 alone after a hole that also skipped 416 is **unsafe** for catalog authorization.

### 404 / Storage

- 404 does **not** `INSERT` into `storage.buckets`.  
- Policies reference existing public bucket `company-branding` and path `…/website-gallery`.  
- Remote bucket status: probe via `PRODUCTION-REPAIR-DIAGNOSTICS.sql`.

### Fail-closed apply-time checks

- **398:** features/permissions present; web_chat non-commercial helpers.  
- **399:** anon lacks SELECT on new tables; web_chat non-commercial.  
- **403:** internal context not executable by anon/authenticated; resolve executable by anon; anon lacks table SELECT; web_chat non-commercial.  
- Do not disable.

### 419

- Updates `tool_definitions.description` for keys `search_products` and `get_product_details` with **no** company scope → treat as HOLD until diagnostics + policy.

### Execution strategy addendum

Repo rehearsal uses `--include-all` **only** on local disposable DB. Production apply path for missing versions under tip 447 is **`EXECUTION STRATEGY: BLOCKED`** until a separate approved procedure exists (no forgery, no accidental 447).

### Decision pointer

See `PRODUCTION-REPAIR-READINESS.md` → **`BLOCKED`**.
