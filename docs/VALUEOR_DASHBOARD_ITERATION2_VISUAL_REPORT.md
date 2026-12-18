# ValueOR Dashboard — Iteration 2 Visual Refinement Report

**Date:** 2026-12-18  
**Scope:** Layout width, proportions, empty states, widget polish (no shell rebuild)  
**Local:** FE `:5180` · API `:3001` · DB `:54322`  
**No production · No deploy · No merge**

---

## Root causes of the compressed layout

1. **`max-w-[1600px] mx-auto`** on the home page centered and capped the content inside an already sidebar-reduced main pane, leaving unused horizontal space and a “floating page” feel.
2. **`xl:`-only welcome/attention split** delayed the balanced top row until very wide viewports.
3. **Empty analytics cards** used `flex-1` + large vertical padding (`py-10`) / tall loading skeletons (`h-[260px]`), creating oversized blank chart regions.
4. **Fixed 3-column chart / 4-column ops grids** left sparse empty columns when permission-gated widgets were hidden.

---

## Changes made

### Layout (`home-page.tsx`)
- Removed `max-w-[1600px] mx-auto`; content is `w-full min-w-0` with consistent `px-4/5/6` padding.
- Welcome / attention uses `lg:grid-cols-12` (welcome `col-span-3`, attention `col-span-9`).
- KPIs use `repeat(auto-fit, minmax(min(100%, 11.5rem), 1fr))` so available cards fill the width evenly.
- Chart and ops grids adapt column count to visible slots (2 charts → 2 columns, etc.).
- Compact welcome typography; denser section gaps.

### Widgets (contracts preserved)
- **Charts:** Compact empty state via `home-chart-empty.tsx` (icon + short copy); fixed ~180px chart height when data exists; unique revenue gradient `useId`.
- **Attention:** Auto-fit compact pastel chips; denser padding.
- **Ops widgets:** Shared min-height (~200px), tighter empty states, denser quick-action tiles.
- **KPI cards:** Slightly reduced min-height; unchanged props.

### Files touched
- `artifacts/login-app/src/pages/dashboard/home-page.tsx`
- `artifacts/login-app/src/components/dashboard/home/home-attention-strip.tsx`
- `artifacts/login-app/src/components/dashboard/home/home-bookings-bar-chart.tsx`
- `artifacts/login-app/src/components/dashboard/home/home-revenue-area-chart.tsx`
- `artifacts/login-app/src/components/dashboard/home/home-channel-donut-chart.tsx`
- `artifacts/login-app/src/components/dashboard/home/home-chart-empty.tsx` *(new)*
- `artifacts/login-app/src/components/dashboard/home/home-ops-widgets.tsx`
- `artifacts/login-app/src/components/dashboard/home/home-kpi-card.tsx`

---

## Visual verification

| Check | Result |
|-------|--------|
| Content width @ 1440 | **Passed** — main content ~1158px fills pane after sidebar (no max-width clamp) |
| Compact chart empty states | **Passed** |
| AR RTL sidebar right | **Passed** |
| EN LTR sidebar left | **Passed** |
| Mobile 390 stack + hamburger | **Passed** |
| German browser pass | **Not Tested** (locale keys unchanged this iteration) |
| Fake / hardcoded metrics | **Passed** — DEMO Gamma real zeros |

### Screenshots
- `docs/dashboard-verification/dashboard-i2-ar-1440.png`
- `docs/dashboard-verification/dashboard-i2-en-1440.png`
- `docs/dashboard-verification/dashboard-i2-en-mobile-390.png`

---

## Data / permissions

No data-layer regressions introduced. Permission-gated widgets still hide (opportunities, conversion, channel donut, inbox) for DEMO Gamma Admin. Outstanding / revenue definitions unchanged.

---

## Remaining differences vs reference

| Item | Status |
|------|--------|
| Dense enterprise full-width feel | **Improved** — much closer |
| Five attention chips when entitled | Still depends on permissions / available modules |
| Five KPIs + three charts + four ops | Partial for DEMO Gamma (entitlements); layout fills available slots |
| Populated chart visuals | Blocked by sparse Local demo data (correct empty states) |
| Shell header (company dropdown / profile layout) | Unchanged — existing shell by design |
| German visual pass | Not Tested |

---

## Passed / Failed / Blocked / Not Tested

- **Passed:** Width utilization, compact empty charts, AR/EN layout direction, mobile stack, widget contract preservation  
- **Failed:** None blocking this iteration  
- **Blocked:** Rich chart/KPI visuals need denser Local demo data or entitled modules  
- **Not Tested:** German UI, 1366/1024 tablet matrix, custom date-range picker
