# ValueOR Dashboard Design Brief

**Purpose:** Compact input for the next permission-aware dashboard design phase.  
**Full evidence:** `docs/VALUEOR_COMPLETE_SYSTEM_CAPABILITIES_AUDIT.md`  
**Rule:** Derive UI from **permissions + commercial entitlements**, not role names. Do not implement yet.

---

## 1. Available modules (46 dashboard routes + home)

| Area | Routes | View permission (primary) | Commercial gate |
|---|---|---|---|
| Company hub | company, website, organization | `company.view`, `web_presence.view`, `organization.view` | org also `operations` |
| Unified inbox | omnichannel | `ai.conversations.view` | `omnichannel` |
| Channels / email / SMS / WhatsApp | channels, communication, email, sms, whatsapp | `channels.view`, `email.view`, `sms.view` ⚠️, `whatsapp.view` | email/sms/whatsapp channel codes |
| AI platform | ai-assistant, ai-chat, agents, knowledge, prompts, automation, ai-usage, ai-analytics | matching `*.view` / `ai.costs.view` / `ai.analytics.view` | `ai_assistant`, `ai_employee`, `workflow_automation`, `advanced_reports` |
| CRM | customers, tickets, leads | `customers.view`, `tickets.view`, `leads.view` | ticketing / leads |
| Bookings / ops | **operations** (primary); calendar/scheduling via settings; `/bookings` redirects to ops | `bookings.view`, `operations.read`, `scheduling.view` | `bookings`, `operations` |
| Sales | opportunities, products, quotes, quotes-send-requests, sales-orders | `opportunities.view`, `products.view`, `quotes.*`, `orders.view` | `opportunities` |
| Finance | invoices, financial | `invoices.view` | `finance` |
| Insights | reports, executive | `reports.view`, `executive.view` | `basic_reports`, `operations` |
| Admin | users, roles, settings, workspace, subscriptions, audit-logs, integrations, marketplace | matching `*.view` | api_access for integrations/marketplace |
| Campaigns / demos | campaigns, product-demos | ⚠️ `campaigns.view`, `product_demos.view` missing from catalog | campaigns / — |
| Platform | companies, platform AI ops, demo-scenarios | Super Admin | — |

⚠️ Codes are **SQL-present / English-catalog-missing** — fix FE catalog grouping before relying on role-editor UX; dashboard gates can still match granted SQL codes.

---

## 2. Capability snapshot (what is real)

| Module | Real capabilities useful for dashboard |
|---|---|
| Customers | Counts, new MTD, recent creates — via customers data |
| Bookings | MTD, today, pending, missed, utilization — via bookings + `executive-metrics` |
| Finance | Revenue MTD, outstanding — via invoices |
| Omnichannel | Unified inbox (WA/Messenger/IG/SMS + optional web chat); email separate; queues mine vs full-tenant; settings per channel — **counters not on home yet** |
| Sales | Leads, opps, quotes, orders — **no home aggregates yet** |
| Products | Catalog CRUD — **no inventory** |
| AI | Agents, knowledge, automation, usage/analytics pages — home “AI Insight” is **heuristic only** |
| Billing banners | Trial / payment notices — keep |

---

## 3. Permission requirements (home-relevant)

| Concern | Exact codes |
|---|---|
| See customer KPIs | `customers.view` |
| Create customer action | `customers.create` |
| See booking KPIs | `bookings.view` |
| Ops queues | `operations.read` |
| Create booking | `bookings.create` |
| See invoice/revenue KPIs | `invoices.view` and/or `reports.view` |
| Create invoice | `invoices.create` |
| See inbox widgets | Prefer `ai.conversations.view`; `view_assigned` for agent-scoped data — **note:** main omnichannel **route** currently requires `view` only (handoff-agent template lacks it) |
| See unassigned / all-inbox stats | Super Admin **or** `handoff.manage` **or** `users.view` |
| Reply actions | `ai.conversations.reply` |
| Web chat slice | + `web_presence.view` or `.manage` |
| Sales widgets | `leads.view` / `opportunities.view` / `quotes.view` / `orders.view` |
| Product widgets | `products.view` (+ commercial `opportunities`) |
| AI usage widget | `ai.costs.view` (+ `advanced_reports`) |
| Agents widget | `agents.view` (+ `ai_employee`) |

**Also:** commercial feature must be enabled for gated modules. Super Admin bypasses RBAC route checks.

---

## 4. Recommended widgets

| ID | Shown when | Data source | Home today |
|---|---|---|---|
| Collected MTD | invoices/reports view | `customer_payments` completed (`RevenueReportService` / analytics loader) | **Broken** if using home `Paid` filter — do not |
| Outstanding balance | invoices.view | `total_cents - paid_cents` (exclude paid/cancelled/refunded) | **Broken** Title Case statuses — do not |
| New customers MTD | customers.view | SQL count on `created_at` (home formula OK directionally) | Retain direction |
| Bookings today / no-shows | bookings.view / operations.read | `scheduling_bookings` / `appointment_platform_company_metrics_v1` | Prefer over capped list |
| Pending bookings | operations.read | mapped `Pending` status | Redesign badge |
| Lead conversion | leads.view | `lead_platform_company_metrics_v1` / loader | Replaces booking “conversion” |
| Open tickets | tickets.view | `ticket_platform_company_metrics_v1` / v1 tickets metrics | Not on home |
| Inbox / handoff | conversations view (+ admin for unassigned) | v1 handoff metrics/queues | Not on home |
| Channel health | channels.view | outbound-health POSTs | Not on home |
| Refunds today | invoices/finance view | `financial_refunds` completed | Loader has it |
| Quick actions | matching `*.create`; Ask AI → `ai_chat.view` | modals / deep links | Gate Ask AI |
| Activity | per-type view perms only | customer\|booking\|invoice creates — **not** AI/provider logs | Scope or hide |
| Trial/payment | billing/company perms | existing resolvers | Retain |

**Do not ship on home until fixed/verified:** home revenue/collections/outstanding/utilization/waiting; booking “conversion”; duplicate AI insight; ops analytics mocks; dashboard-engine AI/automation/knowledge/channels metrics without production ports.

**Visibility rules**

1. No permission → no widget, no teaser, no zero KPI.  
2. View without create → show metrics, hide create CTAs.  
3. Assigned-only inbox → never show company-wide unassigned totals.  
4. Hide charts until enough non-empty points.  
5. Never show integration provider noise as business activity.  
6. Backend must enforce the same gates as the widget registry.

---

## 5. Suggested layouts by permission profile

### Company Owner / Admin
- Row 1: Revenue, outstanding, new customers, bookings, inbox unread  
- Row 2: Ops today/pending + channel health  
- Row 3: Sales open leads/opps + AI usage  
- Row 4: Activity + quick actions (customer/booking/invoice) + billing banners  

### Sales user (`leads`/`opportunities`/`quotes`/`orders`/`customers`)
- Pipeline KPIs, quotes needing action, new customers, sales activity  
- Hide finance/inbox/AI unless also granted  

### Customer Support / Unified Inbox (`ai.conversations.*`, often `customers.view`)
- My unread / waiting, reply CTA, customer lookup shortcut  
- Admins with `handoff.manage`: unassigned + channel health  
- Hide revenue/products/sales pipeline  

### Booking user (`bookings.*`, maybe `operations.read`)
- Today, pending, missed, utilization, create booking  
- Hide inbox/finance/sales unless granted  

### Finance user (`invoices.*`, maybe `reports.view`)
- Revenue, outstanding, collections trend, create invoice  
- Hide inbox/bookings/sales unless granted  

### Product user (`products.view`)
- Active product count + deep link to catalog  
- No inventory widgets (not implemented)  
- Hide other domains  

### Combined permissions
- Union of widgets from granted sets  
- Deduplicate activity feed  
- Cap KPI row (priority: attention items → money → volume → health)  

### Human Handoff Agent template (~27 codes)
- Intended: assigned inbox + `customers.view` + `channels.view`  
- **Blocker:** route/registry wants `ai.conversations.view`; template packs `view_assigned` only — fix gate before assuming desk agents see omnichannel/home inbox widgets  
- No company-wide unassigned stats, finance, products, admin  

---

## 6. Current home vs executive (baseline)

| Surface | Path | Data path | Gate |
|---|---|---|---|
| **Home** | `home-page.tsx` | Client lists → `executive-metrics.ts` | Money KPIs **broken** (Title Case statuses); 500-row bias; activity unscoped |
| **Executive** | `/dashboard/executive` | `useDashboardSnapshot` / application-layer / loader path | Stronger finance via payments; some engine ports **Not Verified** |

**Prefer for redesign:** `ExecutiveAnalyticsDataLoader` / `RevenueReportService`, platform metric RPCs (`appointment_*`, `lead_*`, `ticket_*`), `GET /api/v1/*/metrics`.  
**Avoid:** home `Paid`/`Unpaid`/`Overdue` filters; inventing a third math stack; engine AI/channels widgets until production ports confirmed.

Keep: billing banners, today’s bookings, new-customers direction, gated creates.  
Fix first: money KPIs, list caps, activity permissions, Ask AI gate, remove duplicate/misleading cards.

---

## 7. Architecture note for implementers (next phase)

Widget registry → filter by RBAC + commercial → prefer **dashboard-engine / application-layer** (and v1 metrics) with server-side permission checks → render with existing UI primitives + i18n RTL/LTR.

**Already exists:** permission-filtered providers + executive snapshot + realtime hooks.  
**Optional:** thin HTTP summary facade.  
**Avoid:** expanding FE full-list downloads on home.

---

## 8. Blockers before build

1. **Fix or replace** home money KPIs (Title Case vs `paid`/`issued`; use `customer_payments` + open balance).  
2. Replace 500-row oldest-first booking samples with SQL/RPC counts.  
3. Permission-scope activity + disable hooks without view; gate Ask AI (`ai_chat.view`).  
4. Align English FE catalog with SQL-only codes (campaigns/SMS/product demos/…).  
5. Decide whether omnichannel + home inbox accept `view_assigned` (unblock handoff agents).  
6. Decide home vs executive composition; confirm which engine ports are production-backed.  
7. Map v1 `*.read` ↔ FE `*.view`; beware FE exact-match vs SQL aliases.  
8. Agree empty-state vs zero-KPI policy (today: zeros still show green ↑).  
9. Define unread/unassigned inbox semantics; never use ops analytics mocks.  
10. Branch scoping: label-only today — decide if KPIs must filter.  
11. Do not rely on application-layer `["*"]` permission helper for security.
