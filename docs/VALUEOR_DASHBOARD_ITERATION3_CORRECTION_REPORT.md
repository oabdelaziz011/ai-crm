# ValueOR Dashboard — Iteration 3 Correction Report

**Date:** 2026-12-18  
**Local only** · FE `:5180` · API `:3001` · DB `:54322`  
**No production · No deploy · No merge**

---

## Previous root cause of constrained content width

1. **Earlier:** `max-w-[1600px] mx-auto` on the home root (removed in iteration 2).
2. **Primary reason only 3 KPIs / 2 charts / 3 ops appeared:** not a missing UI implementation — **DEMO Gamma Admin role lacked permission codes** for modules that are commercially entitled:
   - Missing: `opportunities.view`, `ai.conversations.view`, `channels.view`, `tickets.view`, `invoices.create`, etc.
   - Commercial features `opportunities`, `omnichannel`, `ticketing` were already **enabled** for DEMO Gamma.
3. **Sidebar:** expanded width was `17rem` (272px); target ~230px.
4. **Partial errors:** inbox used `conversations.status` (actual column is `state`); products queried non-existent `products` (actual: `catalog_products`).

Measured after correction @ 1440×900:

| Pane | Width |
|------|-------|
| Sidebar | **232px** (`14.5rem`) |
| Main content | **1198px** (fills remainder) |
| Home `max-width` | **none** |

---

## Files / components changed

| File | Change |
|------|--------|
| `app-sidebar.tsx` | Expanded width `17rem` → `14.5rem` (~232px) |
| `home-page.tsx` | Full-width root (`max-w-none`, `px-6`); welcome content-sized + attention flex-1; desktop `xl:grid-cols-5/3/4` |
| `home-attention-strip.tsx` | Compact 5-up chip grid |
| `home-ops-widgets.tsx` | Balanced min-heights |
| `use-home-dashboard-summary.ts` | `state` for unassigned inbox; `catalog_products` for product counts |
| **Local DB only** | Granted missing permission codes to DEMO Gamma Admin role (entitled modules) |

---

## Rendered counts @ 1440 (DEMO Gamma Admin, after Local permission grant)

| Section | Count | Status |
|---------|-------|--------|
| Attention chips | **5** | Pending, Unread, Outstanding, Follow-up, Tickets |
| KPI cards | **5** | Customers, Revenue, Bookings, Opportunities, Conversion |
| Analytics cards | **3** | Bookings bar, Revenue trend, Conversations donut |
| Operational widgets | **4** | Quick actions, Today, Unified inbox, Latest activity |

Sidebar: **fixed correctly** at ~232px; labels readable; Home active; independent scroll preserved. No second sidebar.

---

## Browser verification

| Viewport | Result |
|----------|--------|
| 1440×900 | **Passed** — four rows, 5/3/4 cards, full main width |
| 1024×768 | **Passed** with reflow — KPIs use 3-col below `xl` to avoid clipped titles |
| 390×844 | **Passed** — stacked mobile; hamburger shell |

### Screenshots

- `docs/dashboard-verification/dashboard-i3-complete-1440.png`
- `docs/dashboard-verification/dashboard-i3-full-1440.png`
- `docs/dashboard-verification/dashboard-i3-1024.png`
- `docs/dashboard-verification/dashboard-i3-mobile-390.png`

---

## Remaining issues

1. **Sparse Local demo metrics** — many zeros / empty chart states are real Local data, not placeholders.
2. **Conversion rate `—`** — no closed-won/lost opportunities in range (null, not fabricated %).
3. **Local permission seed** — DEMO Gamma Admin grants were applied in Local DB for this verification; they are not a production migration. Persist via demo seed if required long-term.
4. **Arabic visual pass this pass** — verified structure in EN; AR RTL shell behavior unchanged from prior pass.
5. **Responsive design chrome** — device-emulation frames can look like side gutters; measured CSS width fills the main pane.

---

## Passed / Failed / Blocked / Not Tested

- **Passed:** Full-width main pane; 4-row desktop IA; 5 KPIs; 3 analytics; 4 ops; sidebar ~232px; query error banner cleared  
- **Failed:** None blocking acceptance for structure/width  
- **Blocked:** Rich chart values need denser Local demo data  
- **Not Tested:** German UI this pass; Contabo/Production (intentionally out of scope)
