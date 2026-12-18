# LOCAL Dashboard UX Correction + Designer Pass Report

**Scope:** Local only (`http://127.0.0.1:5180`, API `127.0.0.1:3001`, DB `127.0.0.1:54322`)  
**Branch:** `release/prod-baseline-c2245-2026-12-18`  
**Date:** 2026-12-18  
**Constraint:** No Production / Contabo / Deploy / Merge. Migration `517` untouched.

---

## 0. Middle band redesign (latest)

Rebuilt the **middle command center** (not the KPI hero / trend Insights):

| Layer | What it shows |
|---|---|
| Focus strip | Colorful chips when live; **thin clear banner** when empty (no mega empty card) |
| Inbox command | **Channel donut + conversation status donut** + preview ≤3 from live RLS data |
| Service pulse | Colored module tiles (unread / pending bookings / leads / products) + products mini-donut **or** empty-catalog CTA (no fake 0/0/0 card) |
| Quick actions | Compact horizontal row with per-action color accents |
| Latest activity | Dense timeline with type-colored markers (under My Work) |
| Insights (bottom) | Trend charts only (revenue / bookings / pipeline / growth) — channel/status **not duplicated** |

**Data correctness (Gamma Admin Local):** channel WhatsApp=1, status Assigned=1 matches the single visible conversation; products empty catalog is genuine; focus empty is correct (nothing assigned to this user).

**Measured:** main scroll ~1642px. Screenshots: `mid-redesign-hero.png`, `mid-redesign-band.png`, `mid-redesign-insights.png`.

---

## 1. Files changed

| File | Change |
|---|---|
| `artifacts/login-app/src/pages/dashboard/home-page.tsx` | Designer composition: welcome chips, My Work 7-col / Services 5-col, charts-if-data |
| `artifacts/login-app/src/lib/dashboard/home/use-home-dashboard-summary.ts` | Assigned / waiting-on-me aggregates |
| `artifacts/login-app/src/lib/dashboard/home/widget-registry.ts` | `resolveHomeWorkspaceDestination`; bookings shortcut → `/bookings` |
| `artifacts/login-app/src/lib/dashboard/home/widget-registry.test.ts` | CTA destination tests |
| `artifacts/login-app/src/components/dashboard/home/home-welcome-panel.tsx` | Gradient hero + focus chips |
| `artifacts/login-app/src/components/dashboard/home/home-kpi-card.tsx` | Accent-rail KPI cards |
| `artifacts/login-app/src/components/dashboard/home/home-my-focus.tsx` | **Added** waiting/assigned focus rail |
| `artifacts/login-app/src/components/dashboard/home/home-section-header.tsx` | **Added** editorial section headers |
| `artifacts/login-app/src/components/dashboard/home/home-products-compact.tsx` | Products stats strip |
| `artifacts/login-app/src/components/dashboard/home/home-ops-widgets.tsx` | Compact quick actions / inbox / activity |
| `artifacts/login-app/src/components/dashboard/home/home-*-chart.tsx` | Tighter chart card heights |
| `artifacts/login-app/src/locales/{en,ar,de}/common.json` | Focus / services / KPI / charts copy |

Unrelated dirty worktree files (realtime, sidebar, migrations, other docs) were **not** modified in this pass beyond the home dashboard stack above.

---

## 2. Before → after layout (desktop 1440×900)

| | Before (rejected) | After |
|---|---|---|
| Welcome | ~260–300px hero (~40% width) | Full-width **110–125px** header |
| KPIs | Up to 8 cards, tall | **Exactly 4** permission-ranked cards (~120–140px) |
| Attention | Huge empty card | **Hidden when empty**; ≤180px when items exist |
| Quick Actions | Large grid | ≤4 actions, ≤180px |
| Inbox + Products | Mixed with duplicate overviews | Side-by-side; products compact stats |
| Analytics | Many empty chart frames | **Only charts with real data (or loading)** |
| Activity | Tall list | ≤5 events, ≤200px; excludes inbox IDs |
| Page scroll height | ~3267px | **~1366px** (measured) |

---

## 3. Open Workspace — root cause & fix

**Root cause:** CTA navigated to `/operations`, which requires `operations.read` + commercial feature `operations`.  
DEMO Gamma Admin has `bookings.view` / `customers.view` / `ai.conversations.view` but **not** `operations.read` → Access Denied.

**Fix:** `resolveHomeWorkspaceDestination(access)` picks the first authorized shortcut:

1. Inbox `/omnichannel`  
2. Customers `/customers`  
3. Bookings `/bookings` (not `/operations`)  
4. Products / leads / opportunities / invoices / tickets  

Button is **hidden** if no destination is authorized. RBAC was not weakened.

**Browser test (Gamma Admin):** Click → `http://127.0.0.1:5180/dashboard/omnichannel` — **PASS** (no Access Denied).

---

## 4. Widget → permission mapping (content ownership)

| Widget | Primary ownership | Permissions / entitlement |
|---|---|---|
| Welcome CTA | Operational entry | First visible workspace shortcut |
| KPI ×4 | Period metrics (unique) | Ranked: collected → customers → bookings → leads (+fallbacks) |
| Attention | Actionable live counts only | Pending bookings, unread, overdue invoices, leads, tickets |
| Quick Actions | Create flows | Exact create/reply permission codes |
| Unified Inbox | Conversations | `ai.conversations.view` \| `view_assigned` + omnichannel |
| Products | Catalog counts | `products.view` + opportunities entitlement |
| Charts | Analytics only if data | Matching finance/bookings/sales/customers/inbox gates |
| Latest Activity | Non-inbox business events | customers/bookings/invoices view |
| Platform companies | Platform only | Never on tenant dashboards |

Dedup: conversation IDs from inbox are excluded from Latest Activity.

---

## 5. Data sources

| Display | Source |
|---|---|
| Collected revenue | `customer_payments` status=`completed` |
| Customers / new | `customers` counts |
| Bookings | `scheduling_bookings` in date window |
| Open leads | `leads` open lifecycle statuses |
| Unread / inbox preview | `conversations` via SELECT RLS |
| Products active/inactive | `catalog_products` |
| Revenue / customer growth charts | Monthly aggregates from payments / customer created_at |
| Channel chart | Conversation channel mix (when counts > 0) |
| Pipeline chart | Open opps × stages (only if stages have counts) |

Zeros shown for bookings/leads/products on Gamma demo are **genuine empty aggregates**, not fabricated placeholders. Empty charts are **not rendered**.

---

## 6. Removed / hidden

- Oversized welcome + attention band  
- Duplicate overview KPI cards (finance/pipeline/leads/support strip)  
- Follow-ups / today’s appointments as separate tall sections  
- Empty chart frames (revenue/bookings/pipeline/status when no data)  
- Attention empty mega-card  
- Hardcoded `/operations` CTA  

---

## 7. Functional verification

| Test | Result |
|---|---|
| Open Workspace destination | **PASS** → Omnichannel |
| Quick actions visible (≤4, permission-gated) | **PASS** |
| KPI row = 4 cards | **PASS** |
| Unified Inbox preview | **PASS** |
| Products overview visible | **PASS** (0/0/0 real catalog empty) |
| Charts only with data | **PASS** (channel + customer growth when present; others hidden) |
| No Access Denied on CTA | **PASS** |
| Arabic RTL | **PASS** (`dir=rtl`) |
| English LTR | **PASS** |
| German LTR | **PASS** (locale strings; prior session visual) |
| Desktop 1440 | **PASS** |
| Tablet 768 | **PASS** |
| Mobile 390 | **PASS** |
| Employee A/B inbox isolation E2E | **NOT TESTED** this pass |
| Custom date-range picker | **BLOCKED** (presets only) |
| Unit tests widget-registry + invoice status | **PASS** 13/13 |

---

## 8. Screenshots

- `docs/dashboard-verification/mid-redesign-hero.png`
- `docs/dashboard-verification/mid-redesign-band.png`
- `docs/dashboard-verification/mid-redesign-insights.png`
- `docs/dashboard-verification/designer-pass-hero.png`
- `docs/dashboard-verification/designer-pass-mid.png`
- `docs/dashboard-verification/designer-pass-charts.png`
- `docs/dashboard-verification/ux-correct-desktop-en-1440.png`
- `docs/dashboard-verification/ux-correct-desktop-ar-1440.png`
- `docs/dashboard-verification/ux-correct-tablet-en-768.png`
- `docs/dashboard-verification/ux-correct-mobile-en-390.png`

---

## 9. Tests / typecheck

```
pnpm --dir artifacts/login-app exec node --import tsx --test \
  src/lib/dashboard/home/widget-registry.test.ts \
  src/lib/dashboard/home/invoice-financial-status.test.ts
→ 13 pass / 0 fail
```

Full-app `tsc` was not re-run end-to-end in this pass; no new home-dashboard test failures introduced.

---

## 10. Environment confirmation

- Work confined to Local worktree `ci-fix-prod-baseline`.  
- Used only Local FE `:5180`, API `:3001`, Postgres `:54322`.  
- **No** Production, Contabo, production DB, deploy, merge, or outbound messaging.  
- Migration `517` not modified.
