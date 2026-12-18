# ValueOR Dashboard Redesign — Implementation Report

**Environment:** Local only (`D:\ValueOR\_recon_prs\ci-fix-prod-baseline`)  
**Branch:** `release/prod-baseline-c2245-2026-12-18`  
**HEAD SHA (pre-commit workspace):** `a07e0cb5a32bd49369db2ad496dd83a68c36b02a`  
**Date:** 2026-12-18  

**Safety confirmation**

- No Production APIs, SSH, deploy, or Contabo access.
- No WhatsApp / email / customer notifications sent.
- No production DB writes or env/secret changes.
- Unrelated dirty files (`.tmp-*`, audit docs) preserved.

---

## 1. Summary of implemented changes

Redesigned the main home dashboard into a permission-aware, multilingual (AR/EN/DE) layout aligned with the approved mockup:

1. **Attention center** — actionable counts only when authorized and non-zero.
2. **KPI cards** — customers, collected revenue (payments), outstanding, bookings, sales/tickets/products when permitted.
3. **Charts** — revenue / bookings / customer growth + unread-by-channel mix.
4. **Ops / inbox / activity / quick actions** — gated by exact permissions + commercial entitlements.
5. **Platform companies strip** — `companies.view` / Super Admin only.
6. **Date range selector** — today → this year; applied to compatible KPIs; live ops metrics stay state-based.
7. **Financial status fix** — Title Case `Paid`/`Unpaid`/`Overdue` replaced with normalized lowercase statuses; collected revenue prefers `customer_payments` completed via `RevenueReportService`.

Sidebar navigation was **not** redesigned.

---

## 2. Files created / modified

### Created

| Path | Purpose |
|---|---|
| `artifacts/login-app/src/lib/dashboard/home/invoice-financial-status.ts` | Canonical invoice status helpers |
| `artifacts/login-app/src/lib/dashboard/home/invoice-financial-status.test.ts` | Unit tests |
| `artifacts/login-app/src/lib/dashboard/home/widget-registry.ts` | Widget + quick-action registry |
| `artifacts/login-app/src/lib/dashboard/home/widget-registry.test.ts` | RBAC visibility unit tests |
| `artifacts/login-app/src/lib/dashboard/home/date-range.ts` | Dashboard date windows |
| `artifacts/login-app/src/lib/dashboard/home/use-home-dashboard-summary.ts` | Aggregated head-count / payments summary hook |
| `artifacts/login-app/src/components/dashboard/home/home-kpi-card.tsx` | KPI card UI |
| `docs/VALUEOR_DASHBOARD_REDESIGN_IMPLEMENTATION_REPORT.md` | This report |

### Modified

| Path | Purpose |
|---|---|
| `artifacts/login-app/src/pages/dashboard/home-page.tsx` | Full smart dashboard layout |
| `artifacts/login-app/src/lib/dashboard/executive-metrics.ts` | Use normalized invoice statuses |
| `artifacts/login-app/src/lib/types.ts` | InvoiceStatus includes `partially_paid` / `paid` / etc. |
| `artifacts/login-app/src/locales/{en,ar,de}/common.json` | `dashboard.home.smart.*` strings |
| `artifacts/login-app/src/hooks/use-sidebar-badge-counts.ts` | Invoice badge uses open lowercase statuses (same finance fix) |

---

## 3. Widget inventory & permission map

| Widget ID | Required permission(s) | Commercial | Notes |
|---|---|---|---|
| `attention.pending_bookings` | `bookings.view` \| `operations.read` | `bookings` | Live |
| `attention.unread_conversations` | `ai.conversations.view` \| `view_assigned` | `omnichannel` | Assigned-only scoped in query |
| `attention.unassigned_conversations` | `handoff.manage` \| `users.view` **and** `ai.conversations.view` | `omnichannel` | Admin/full inbox |
| `attention.outstanding_invoices` | `invoices.view` | `finance` | Live open count |
| `attention.open_tickets` | `tickets.view` | `ticketing` | |
| `attention.leads_follow_up` | `leads.view` | `leads` | Open leads proxy |
| `kpi.customers_total` / `kpi.customers_new` | `customers.view` | — | New supports date range |
| `kpi.collected_revenue` | `invoices.view` \| `reports.view` | `finance` | `customer_payments` completed |
| `kpi.outstanding` | `invoices.view` | `finance` | `total_cents - paid_cents` |
| `kpi.bookings` | `bookings.view` | `bookings` | Date-filtered counts |
| `kpi.opportunities` | `opportunities.view` | `opportunities` | |
| `kpi.leads_open` | `leads.view` | `leads` | |
| `kpi.products` | `products.view` | `opportunities` | |
| `kpi.tickets_open` | `tickets.view` | `ticketing` | |
| Charts / ops / inbox / activity | matching module `.view` | as above | |
| Quick actions | exact `.create` (inbox: view \| view_assigned) | matching | No ambiguous “Send message” |
| `platform.companies` | `companies.view` | — | Platform strip |

Visibility never uses role **names**; Super Admin bypasses commercial/RBAC gates (same pattern as route registry).

---

## 4. API / data sources

| Metric family | Source |
|---|---|
| Collected revenue / outstanding | `RevenueReportService` + `customer_payments` / `invoices` (company scoped) |
| Customers / bookings / leads / products / tickets / companies | Supabase `count` head queries (no full-list KPI math) |
| Inbox unread / unassigned / channel mix | `conversations` with RLS; assigned filter when `view_assigned` only |
| Activity / today bookings lists | Existing list hooks (permission-gated display; bookings `enabled` flag) |
| Charts (7-month) | Existing `executive-metrics` helpers on bounded lists (revenue uses fixed `paid` status) |

**Not mounted:** new HTTP `/dashboard/summary` API. Aggregation runs in the login-app via existing Supabase client + `RevenueReportService` (tenant RLS + permission-gated fetches).

---

## 5. Financial calculation fixes

| Before | After |
|---|---|
| Filter `status === "Paid"` | `isInvoicePaidStatus` → normalized `paid` |
| Filter `Unpaid` / `Overdue` | `isInvoiceOutstandingStatus` → not in `paid\|cancelled\|refunded` |
| Home “revenue” from invoice status | Summary KPI uses **completed `customer_payments`** cents |
| Outstanding amount from list `amount` | Summary uses `RevenueReportService.outstandingCents` |

Unit tests: `invoice-financial-status.test.ts` — **pass (4/4)**.

---

## 6. Platform Super Admin widgets

Implemented strip: total / new 7d / pending approval / suspended / trial — visible when `companies.view` or Super Admin. Links to `/companies`. No cross-tenant private operational data beyond company directory counts allowed by RLS for platform operators.

---

## 7. Localization status

| Locale | Status |
|---|---|
| English | `dashboard.home.smart.*` added |
| Arabic | Full RTL-oriented copy added |
| German | Professional DE copy added |

Direction still follows existing i18n (`supportedLngs: en|ar|de`). Logical CSS (`text-start`, `end`/`start` utilities) used in new cards.

**Verified:** keys present in all three `common.json` files.  
**Not E2E-tested:** full visual pass in each language in the browser for this report.

---

## 8. Testing status

| Area | Status |
|---|---|
| Invoice status unit tests | **Unit tested — pass** |
| Widget registry RBAC unit tests | **Unit tested — pass** (admin/finance-hide/assigned-only/unassigned/platform/quick actions) |
| TypeScript home-page errors | **Fixed** for emptyLabel + modals; project-wide `tsc` still has unrelated errors |
| Local FE/API health | **Build verified** — `:5180` and `:3001` returned 200 before/during work |
| Browser E2E of redesigned home | **Not tested** in automated suite this session |
| Tenant isolation live probe | **Not tested** (relies on existing RLS + company_id filters) |
| Integration / v1 metrics wiring | **Not used directly** from home (FE aggregates instead) |
| Production | **Not touched** |

---

## 9. Known limitations / remaining gaps

1. Omnichannel **route** still requires `ai.conversations.view`; desk agents with only `view_assigned` get home inbox widgets if commercial allows, but may still be blocked from `/omnichannel` until that registry gate is widened (documented earlier).
2. Ticket table name fallback (`support_tickets` → `tickets`) — depends on local schema.
3. Opportunity/product count queries may return null if table/status columns differ — widgets hide nulls.
4. Chart series still use bounded client lists for trend shapes; KPI totals use head counts / payments.
5. German long labels — CSS truncates via layout; full visual QA pending.
6. Background cloud agent may have been started in parallel; this report reflects the Local workspace implementation above.
7. No new DB migration applied.
8. Changes are **uncommitted** (per standing rule: commit only on request).

---

## 10. How to verify locally

1. Open `http://localhost:5180` (API `http://127.0.0.1:3001`).
2. Sign in as company admin → expect attention + KPIs + charts for entitled modules.
3. Switch language EN / AR / DE in app settings — confirm `dashboard.home.smart` strings.
4. User with only `customers.view` → no finance/inbox widgets.
5. Platform operator with `companies.view` → platform companies strip.
6. Run:  
   `npx tsx --test src/lib/dashboard/home/invoice-financial-status.test.ts src/lib/dashboard/home/widget-registry.test.ts`

---

## 11. Definition-of-done checklist

| Criterion | Status |
|---|---|
| Visual direction close to mockup | **Implemented** (structure + ValueOR green cards) |
| Dynamic permission-aware widgets | **Implemented** |
| Custom roles via permission codes | **Implemented** (registry) |
| Tenant isolation | **Implemented** in queries; **Not live-probed** |
| Platform widgets restricted | **Implemented** |
| Financial metrics corrected | **Implemented + unit tested** |
| Inbox assigned vs view | **Implemented** in summary query |
| Reuse RevenueReportService / lists | **Implemented** |
| AR / EN / DE strings | **Implemented** |
| Responsive layout | **Implemented** (grid breakpoints); **Not device-lab tested** |
| Empty/loading/error | **Partial** (skeletons, empty copy, error banner; per-widget retry limited) |
| Automated tests | **Unit tested**; E2E **Not tested** |
| No prod / no customer messages | **Confirmed** |
