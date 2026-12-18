# ValueOR Local Dashboard — Functional Verification Report

**Environment:** Local only (`D:\ValueOR\_recon_prs\ci-fix-prod-baseline`)  
**Branch:** `release/prod-baseline-c2245-2026-12-18`  
**Date:** 2026-12-18  
**Verdict:** **Not fully complete** — redesigned dashboard was exercised against real Local APIs/DB with multiple personas and locales; several defects block a clean pass.

---

## Safety / topology confirmation

| Check | Result |
|---|---|
| Frontend | `http://127.0.0.1:5180` → 200 (Vite already running) |
| API | `http://127.0.0.1:3001/api/health` → 200 |
| Database | `127.0.0.1:54322` (Supabase local `postgres`) listening |
| Supabase API | `http://127.0.0.1:54321` |
| Prod hosts in `.env.localstack` / `artifacts/login-app/.env.local` | **none** (`valueor.org` / Contabo not present) |
| Observed browser/network origins during dashboard use | `127.0.0.1:5180`, `localhost:3001` (`/api/data/query` 200s) |
| Production URL / API / DB / credentials used | **No** |
| Production modified / deploy performed | **No** |
| Mock data used to claim success | **No** — widgets driven by Local DB + `/api/data/query` |

---

## Personas exercised (real Local logins)

| Persona | Email | Role / notes |
|---|---|---|
| Tenant admin | `demo-gamma-admin@vaultos.local` | DEMO Gamma Admin — broad operational perms |
| Limited ops | `demo-employee@vaultos.local` | DEMO Beta Employee — `customers.view`, `bookings.view` only (no invoices) |
| Billing-ish | `demo-finance@vaultos.local` | DEMO Beta Finance Manager — billing.own\* only (no `invoices.view` / `customers.view`) |
| Sales | `demo-sales@vaultos.local` | DEMO Gamma Sales Manager — customers/bookings/invoices/reports + creates |
| Super Admin | `demo-platform@vaultos.local` | `is_super_admin=true`, `company_id` null |

Password for all demo personas: Local demo seed `DemoVault2026!`.

---

## Passed

1. **Local stack available** — FE `:5180`, API `:3001`, DB `:54322` healthy; no Production endpoints in active env.
2. **Redesigned home renders for tenant users** — Attention, Key performance, Analytics, Latest activity, Today’s appointments, Quick actions, date-range combobox.
3. **Real API data path** — After date-range change, fetch traffic hit `http://localhost:3001/api/data/query` with HTTP 200 (not mocked).
4. **Customer KPI vs DB (Gamma)** — UI Total customers **3** matches SQL `count(*)` on Gamma customers.
5. **Date filter behavior** — Switching Gamma from **Last 30 days** → **This year** changed New customers **0 (−100%)** → **3 (+100%)**.
6. **Empty states** — Bookings chart empty copy; Today’s appointments empty copy observed on Gamma.
7. **Loading state** — Transient **REFRESHING** banner observed while summary reloads.
8. **Permission gating — Employee** — Sees customers/bookings KPIs + growth/bookings charts; **no** Collected revenue / Outstanding / Outstanding invoices attention; **no** finance quick actions. Sidebar limited (Customers + Settings).
9. **Permission gating — Finance Manager** — Greeting + date filter only on home (no operational KPI/attention/chart widgets), consistent with missing `customers.view` / `invoices.view` / `bookings.view`.
10. **Permission gating — Sales** — Finance + customers + bookings widgets + create quick actions present (matches role perms).
11. **Arabic RTL** — After profile language `ar`: `dir=rtl`, `lang=ar`, Arabic smart strings (e.g. يحتاج إلى إجراء, مؤشرات الأداء, فواتير مستحقة).
12. **English LTR** — `dir=ltr`, `lang=en` on baseline Gamma session.
13. **German LTR** — After profile language `de`: `dir=ltr`, `lang=de`, German smart strings (e.g. Benötigt Ihre Aufmerksamkeit, Leistungskennzahlen, Offene Rechnungen).
14. **Super Admin platform strip visible** — Section **Platform companies** renders separately from tenant KPI strip.
15. **Responsive (390×844)** — Mobile chrome (hamburger), single-column cards, `overflowX=false`.
16. **Console (session-hooked)** — No captured `console.error` / unhandledrejection during hooked windows; network sample on date-filter refresh had **0** failed `/api/data/query` calls.
17. **Collected revenue KPI vs completed payments** — Gamma UI **$0** matches SQL completed `customer_payments` sum **0**.
18. **Outstanding balance KPI vs open math** — Gamma UI **$0** matches open outstanding cents **0** (status `paid`).

---

## Failed

1. **Attention “Outstanding invoices” count wrong (Gamma / Sales)**  
   - UI shows **1**.  
   - SQL: Gamma has **1** customer invoice with status **`paid`**; open count = **0**.  
   - Direct PostgREST `status=not.in.(paid,cancelled,refunded)` also returns count **0**.  
   - Outstanding **balance** correctly shows **$0**, so attention count is inconsistent with balance and DB.

2. **Activity feed i18n placeholder leak**  
   - Visible as `Invoice · {{status}}` and `Booking · {{status}}` in EN/AR/DE.  
   - Not a loading flicker — persisted after full load.

3. **Super Admin platform company metrics never populate**  
   - Strip shows Total / New (7d) / Awaiting approval / Suspended / On trial all as **—**.  
   - Local DB has **11** companies (and non-zero new/suspended-ish rows).  
   - Root cause: `useHomeDashboardSummary` is `enabled: Boolean(companyId)` while platform owner has `company_id = null`, so platform count queries never run.

4. **Chart axis float artifacts**  
   - Customer growth Y labels such as `3.3000000000000003`, `27.500000000000004`, `0.3`/`1.1` observed — formatting bug (not data authenticity failure, but UI defect).

5. **Collected revenue trend chart vs “Collected revenue” KPI mismatch (Gamma)**  
   - KPI (payments-based, date-filtered) = **$0**.  
   - Chart still plots a large Nov spike (~17k) labeled “Completed payments · recent months”.  
   - Indicates chart series is not aligned with the new payments KPI definition (or uses a different source/status window).

---

## Blocked

1. **Forced in-app API error banner** — Full offline emulation broke document load (`chrome-error://`), so the home-page `summary.error` banner path was not cleanly validated mid-session. Loading empty states were observed; deliberate partial API failure was not.
2. **Assigned-only inbox / handoff.manage attention chips** — No Local persona with *only* `ai.conversations.view_assigned` (without full view) was available in the seeded set; unread/unassigned attention chips were therefore not differential-tested.
3. **Commercial entitlement-off matrix** — Entitlement toggles were not flipped in DB for this pass; gating observed was permission-code based via existing demo roles.

---

## Not Tested

1. Deep click-through of every attention/KPI href destination beyond home surface.
2. Tablet breakpoint (only ~390 mobile + desktop verified).
3. DE visual QA beyond string/`dir` verification (layout polish not scored).
4. `local-dev-admin@vaultos.local` home (login works; no company attachment — similar Super Admin empty-company risk).
5. Exhaustive network audit of every Supabase REST URL vs `/api/data/query` proxy mapping for the outstanding-count bug (failure confirmed via UI↔SQL; exact proxy filter mutation not traced).
6. Accessibility (keyboard/screen reader) beyond interactive snapshot use.

---

## Widget / data-source observations (Gamma admin baseline)

| Area | Observed UI | Backing evidence |
|---|---|---|
| Attention outstanding | 1 (incorrect) | SQL open=0; PostgREST open=0 |
| KPI customers | 3 | SQL customers=3 |
| KPI collected | $0 | SQL completed payments=0 |
| KPI outstanding $ | $0 | SQL outstanding≈0 |
| KPI bookings | 0 | Empty bookings chart / today’s appointments empty |
| Charts | Revenue + growth render; bookings empty | Live Local data / empty copy |
| Activity | Demo customers + broken `{{status}}` | Seeded Gamma demo rows |
| Quick actions | Add customer, New booking | Matches `customers.create` / `bookings.create` |

---

## Permission matrix (home widgets) — verified differentials

| Widget family | Gamma Admin | Sales | Employee | Finance | Platform Super Admin |
|---|---|---|---|---|---|
| Finance KPIs / outstanding attention | Yes | Yes | **Hidden** | **Hidden** | Strip/KPIs incomplete (no company) |
| Customers / bookings KPIs | Yes | Yes | Yes | **Hidden** | Charts/activity appear; company KPIs not summary-backed |
| Quick create actions | Yes | Yes | **Hidden** | **Hidden** | Many shown (super-admin bypass) |
| Platform companies strip | Hidden | Hidden | Hidden | Hidden | **Shown but values —** |

---

## Console / network summary

- Hooked console errors during verification windows: **none captured**.
- Date-filter refresh: multiple `localhost:3001/api/data/query` **200** responses; **0** failures in that sample.
- Env URLs confirmed loopback only.

---

## Overall status

**Functional verification: PARTIAL — not full completion.**

The redesigned Local dashboard is live, permission-aware across multiple real personas, localized in AR/EN/DE with correct `dir`, and backed by Local API/DB — but it cannot be declared fully verified while outstanding-invoice attention is wrong, activity `{{status}}` leaks remain, Super Admin platform counts stay blank, and revenue chart/KPI definitions disagree.
