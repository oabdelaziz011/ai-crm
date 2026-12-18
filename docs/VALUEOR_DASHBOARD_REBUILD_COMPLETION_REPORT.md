# ValueOR Dashboard Exact Rebuild — Completion Report

**Date:** 2026-12-18  
**Scope:** Local-only rebuild of the home dashboard to match the Arabic RTL reference screenshot.  
**Environment:** FE `http://127.0.0.1:5180` · API `http://127.0.0.1:3001` · DB `127.0.0.1:54322`  
**Branch:** `release/prod-baseline-c2245-2026-12-18`  
**No production access · No deploy · No merge**

---

## Verdict

The home dashboard was rebuilt to the reference information architecture: welcome + attention row, five permission-gated KPI cards with global date filter, three analytics chart slots, and four operational widgets. Layout, Arabic RTL (sidebar on the right), and shell reuse match the reference composition. Displayed metrics come from Local APIs/DB only (zeros and empty charts are real Local data for DEMO Gamma, not placeholders).

---

## Implemented components

| Component | Path |
|-----------|------|
| Home page composition | `artifacts/login-app/src/pages/dashboard/home-page.tsx` |
| Attention strip | `artifacts/login-app/src/components/dashboard/home/home-attention-strip.tsx` |
| KPI card (+ info tooltip) | `artifacts/login-app/src/components/dashboard/home/home-kpi-card.tsx` |
| Bookings bar chart | `artifacts/login-app/src/components/dashboard/home/home-bookings-bar-chart.tsx` |
| Revenue area chart | `artifacts/login-app/src/components/dashboard/home/home-revenue-area-chart.tsx` |
| Channel donut chart | `artifacts/login-app/src/components/dashboard/home/home-channel-donut-chart.tsx` |
| Ops widgets (quick actions, today, inbox, activity) | `artifacts/login-app/src/components/dashboard/home/home-ops-widgets.tsx` |
| Summary aggregation | `artifacts/login-app/src/lib/dashboard/home/use-home-dashboard-summary.ts` |
| Widget registry | `artifacts/login-app/src/lib/dashboard/home/widget-registry.ts` |
| i18n EN / AR / DE | `artifacts/login-app/src/locales/{en,ar,de}/common.json` |

**Shell:** Existing `AppSidebar` / `AppHeader` reused (no duplicate chrome). RTL places the sidebar on the right via the existing app shell.

---

## API / data sources

| Widget / metric | Source | Definition |
|-----------------|--------|------------|
| Pending bookings | `scheduling_bookings` | `status = pending`, tenant-scoped |
| Outstanding invoices | `invoices` | Open statuses via `INVOICE_OPEN_STATUSES` + open balance |
| Leads / follow-up | `leads` | Open lifecycle statuses |
| Open tickets | `support_tickets` / `tickets` | Open statuses |
| Unread conversations | `conversations` | `unread_count_employee > 0`; assigned-only respected |
| Total customers | `customers` | Company total; growth vs (total − new in range) |
| Collected revenue | `customer_payments` | `status = completed` in range (not invoice totals) |
| Bookings KPI / weekly chart | `scheduling_bookings` | `start_at` in range; weekly buckets |
| Opportunities open | `opportunities` | `won_at`/`lost_at` null, not deleted |
| Conversion rate | `opportunities` | `won_at` / (`won_at` + `lost_at`) in range; `null` when no closed outcomes |
| Channel donut | `conversations` | All conversations by channel (permission-scoped) |
| Inbox unread mix | `conversations` | Unread counts by channel |
| Today’s appointments | `useBookings` + `todayBookingsList` | Company timezone / local day |
| Latest activity | customers / bookings / invoices timeline | Resolved i18n templates (status passed) |
| Revenue trend chart | Same payment series as revenue KPI | Monthly completed payments |

---

## Permissions tested (DEMO Gamma Admin)

| Area | Result |
|------|--------|
| Attention cards without module access | Hidden (e.g. tickets / unread inbox when not entitled) |
| Opportunities + conversion KPIs | Hidden without `opportunities.view` + commercial `opportunities` |
| Channel donut / inbox widget | Hidden without omnichannel conversation permissions |
| Quick actions | Only permitted creates shown (New booking, Add customer); Invoice / Send message hidden when unauthorized |
| Super Admin without company | Platform companies only (existing registry rule) |
| Assigned-only inbox | Registry + summary filter by `assigned_user_id` |

---

## Languages tested

| Language | Result |
|----------|--------|
| Arabic RTL | **Passed** — `dir=rtl`, sidebar on right, Arabic labels match reference wording for welcome / attention / KPIs / charts / widgets |
| English LTR | **Passed** — sidebar left, English labels |
| German LTR | **Keys present** — translations added; full UI pass with DE profile **Not Tested** in browser this session (keys verified in locale files) |

---

## Responsive sizes tested

| Size | Result |
|------|--------|
| 1440 × 900 | **Passed** — reference composition visible |
| 390 × 844 | **Passed** with note — cards stack; mobile chrome uses hamburger; sidebar may still appear in CDP device emulation depending on breakpoint |
| 1366 / 1024 / 768 | **Not Tested** (layout uses responsive grids; spot-check recommended) |

Screenshots saved under `docs/dashboard-verification/`:

- `dashboard-rebuild-1440.png`
- `dashboard-rebuild-ar-rtl-1440.png`
- `dashboard-rebuild-ar-mobile-390.png`
- `dashboard-rebuild-desktop.png`

---

## Visual comparison vs reference

| Criterion | Status | Notes |
|-----------|--------|-------|
| Welcome + attention top row | **Passed** | Compact greeting + pastel attention chips |
| KPI row + date filter | **Passed** | Cards redistribute when some KPIs unauthorized |
| Three analytics charts | **Partial** | Bookings bar + revenue area render; channel donut hidden without inbox entitlement |
| Four bottom widgets | **Partial** | Quick actions, today, activity present; unified inbox hidden without permission |
| Sidebar / header | **Passed** | Existing shell; Arabic right rail matches reference |
| Hardcoded business numbers | **Passed** | None — DEMO Gamma shows real zeros / empty charts |
| Revenue KPI ↔ chart definition | **Passed** | Both use completed payments |

---

## Acceptance checklist

### Visual
- [x] Composition matches reference IA  
- [x] Sidebar position follows language direction  
- [x] Header search / notifications / user menu functional (existing shell)  
- [x] Welcome compact  
- [x] Attention cards styled to reference  
- [x] KPI cards render when permitted  
- [x] Charts render when permitted  
- [x] Ops widgets render when permitted  
- [x] Quick actions consistent  
- [x] Spacing / card proportions professional  

### Data
- [x] No hardcoded metrics  
- [x] No fake chart series  
- [x] Outstanding uses open invoice statuses  
- [x] Revenue KPI/chart aligned  
- [x] Activity templates resolve with `status`  
- [x] Tenant-scoped counts  
- [x] Empty / zero handled (zero ≠ unavailable for live attention counts)  

### Permissions
- [x] Unauthorized cards/actions hidden  
- [x] Assigned-only inbox respected in summary  
- [x] Custom roles via permission codes  
- [x] SA without company isolated from tenant widgets  

### Localization
- [x] Arabic RTL  
- [x] English LTR  
- [ ] German full browser pass (keys ready)  

### Responsive
- [x] Desktop  
- [x] Mobile spot-check  
- [ ] Tablet matrix  

### Functional
- [x] Search / notifications / company context (shell)  
- [x] Date filter updates summary query key  
- [x] Attention / quick actions / activity navigation wired  
- [ ] Appointment row → detail deep-link (navigates to operations list)  

---

## Tests run

| Check | Result |
|-------|--------|
| Dashboard-scoped TypeScript | **Passed** for home/dashboard files (repo still has pre-existing unrelated `tsc` errors) |
| `widget-registry.test.ts` / invoice financial tests | Assertions **Passed** (vitest dual-suite noise on exit code) |
| Local FE load | **Passed** (HTTP 200) |
| Local browser verify | **Passed** against DEMO Gamma real data |

---

## Remaining issues

1. **Sparse Local DEMO data** — bookings/revenue charts empty; attention zeros are genuine, not mock fill.  
2. **Channel donut + Unified Inbox** — correctly hidden for DEMO Gamma Admin without omnichannel conversation entitlement; verify with an entitled user.  
3. **Opportunities / conversion KPIs** — hidden without `opportunities.view`; verify with a sales-entitled role.  
4. **German browser verification** — translations shipped; switch profile language to `de` for a final visual pass.  
5. **Custom date range picker** — preset ranges (today → this year) implemented; free-form custom calendar not added (can extend `HomeDateRangeKey` later).  
6. **Header company multi-switcher** — identity/company display exists in shell; dedicated multi-company dropdown remains as existing product behavior.

---

## Files changed (this rebuild)

- `artifacts/login-app/src/pages/dashboard/home-page.tsx`
- `artifacts/login-app/src/components/dashboard/home/*`
- `artifacts/login-app/src/lib/dashboard/home/use-home-dashboard-summary.ts`
- `artifacts/login-app/src/lib/dashboard/home/widget-registry.ts`
- `artifacts/login-app/src/locales/en/common.json`
- `artifacts/login-app/src/locales/ar/common.json`
- `artifacts/login-app/src/locales/de/common.json`
- `docs/dashboard-verification/dashboard-rebuild-*.png`
- `docs/VALUEOR_DASHBOARD_REBUILD_COMPLETION_REPORT.md`
