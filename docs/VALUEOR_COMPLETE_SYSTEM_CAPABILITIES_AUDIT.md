# ValueOR – Complete System Capabilities & Permissions Audit

**Audit type:** READ-ONLY discovery (no application, schema, permission, or env changes)  
**Codebase:** `D:\ValueOR\_recon_prs\ci-fix-prod-baseline`  
**Branch (at audit):** `release/prod-baseline-c2245-2026-12-18`  
**Evidence date:** 2026-12-18  
**Primary sources:** `artifacts/login-app`, `artifacts/api-server`, `supabase/migrations`, `lib/*`, `permission-catalog.json` / extracted codes, `dashboard-route-registry.ts`

> Items that could not be confirmed against running production data or live role rows are marked **Not Verified**.

---

## 1. Executive Summary

ValueOR is a multi-tenant SaaS operations platform with:

- **~18 product surface areas** exposed as first-class dashboard modules (46 registered nested routes).
- **Permission catalog sizes (do not conflate):** **326** SQL `permissions` rows; **279** English FE catalog codes; **328** union (adds catalog-only `users.create` / `users.delete` aliases). Detailed RBAC: [READ-ONLY RBAC audit](0e3b4d7e-fb57-4677-907c-3916b2ea8592).
- **5 role templates** with approximate packed grant counts: `platform_super_admin` (~27), `admin`/`Company Admin` (~212), `manager` (~120), `employee` (~60), `human_handoff_agent` (~27) + tenant `CUSTOM` roles.
- **Dual access layers:** RBAC codes **and** commercial features (plus platform AI kill-switches). `view` never implies create/edit/delete/manage.
- **Home dashboard today** (`home-page.tsx`) is a client-side rollup of **customers + bookings + invoices only**. It does **not** use `useDashboardSnapshot` / `ExecutiveAnalyticsDataLoader`.
- **Confirmed money-KPI bug:** home filters invoice status `Paid` / `Unpaid` / `Overdue` (Title Case), while `public.invoices` has used lowercase statuses since migration **158** (`draft|pending|issued|partially_paid|paid|cancelled|refunded`). Revenue, collections, and outstanding widgets therefore stay **zero** on current rows.
- Stronger verified sources exist off-home: `ExecutiveAnalyticsDataLoader` / `RevenueReportService` (`customer_payments`, open invoice balances), platform metric RPCs, `/api/v1/*/metrics`. `lib/dashboard-engine` AI/automation/knowledge/channels/support **ports** — production Supabase adapters for those providers are **Not Verified** (in-memory fixture found); do not treat them as home-ready without a port.

**Critical redesign implication:** Dashboard content must be derived from the user’s effective permission set and commercial entitlements—not from hardcoded role names—and must never surface module widgets without the matching `.view` (or equivalent) permission **and** backend-enforced data access. Prefer reusing the existing engine/executive path and v1 metrics over inventing parallel home-only aggregations.

---

## 2. Complete Feature Inventory

### 2.A Company & Organization

| Feature | Status | Evidence |
|---|---|---|
| Company profile / workspace | Implemented | Route `company` → `/dashboard/company`, perms `company.view` / `company.update` / `company.branding` / `company.subscription` |
| Website / web presence | Implemented | Route `website`, `web_presence.view` / `web_presence.manage` |
| Organization structure | Implemented | Route `organization`, `organization.view` |
| Branches | Implemented (manage) | Perm `branches.manage`; home uses `useCurrentUserBranches` |
| Users | Implemented | Route `users`, `users.view` / `users.edit` (+ create/delete in catalog) |
| Roles & permissions UI | Implemented | Route `roles`, `roles.*`, `permissions.view` / `permissions.edit` |
| Settings | Implemented | Route `settings`, `settings.view` / `settings.edit` |
| Workspace / billing summary | Implemented | Route `workspace` (alt perms: `billing.view_own`, `subscriptions.view`) |
| Subscriptions | Implemented | Route `subscriptions` (alt: `billing.view`) |
| Companies (platform) | Super-admin only | Route `companies`, `companies.*`, `superAdminOnly` |
| Audit logs | Implemented | Route `audit-logs`, `audit_logs.view` |

### 2.B CRM & Customer Management

| Feature | Status | Evidence |
|---|---|---|
| Customers CRUD / list | Implemented | Route `customers`, `customers.view|create|edit|delete` |
| Customer import | Implemented (API/service) | `routes/customer-import.ts`, service under `services/customer-import/` |
| Leads | Implemented | Route `leads`, commercial `leads`, perms `leads.*` (11 codes) |
| Opportunities | Implemented | Route `opportunities`, commercial `opportunities`, `opportunities.*` |
| Tickets | Implemented | Route `tickets`, commercial `ticketing`, `tickets.*` |
| Product demos | Partial | Route uses `product_demos.view` — **SQL-only** (not in English FE catalog / no catalog group) |
| Customer ↔ conversation link | Implemented | `conversation.link_customer`, `conversation.create_customer` |

**Not Verified:** Dedicated customer segmentation UI as a first-class module; marketing segments may exist only under campaigns/ops (see gaps).

### 2.C Unified Inbox / Omnichannel

| Capability | Status | Notes |
|---|---|---|
| Unified inbox console | Implemented | Route `omnichannel` `/dashboard/omnichannel`, perm `ai.conversations.view`, commercial `omnichannel` |
| Channel filter (WhatsApp, etc.) | Implemented | `OMNICHANNEL_PRIMARY_CHANNELS` + public web chat |
| Public web chat inbox | Implemented (gated) | Requires `web_presence.view` or `.manage` in addition to inbox view |
| Reply / takeover / release | Implemented | `ai.conversations.reply|takeover|release` + parallel `conversation.*` codes |
| View assigned only | Implemented | `ai.conversations.view_assigned` (human_handoff_agent packing in mig 372) |
| Full-tenant inbox | Admin-scoped | `canViewAllOmnichannelConversations` requires Super Admin **or** `handoff.manage` **or** `users.view` |
| Assignment / handoff | Implemented | `handoff.*` (10 codes), `conversation.assign|reassign` |
| AI ↔ human handover | Implemented | `conversation.return_to_ai`, handoff lifecycle |
| Internal notes | Implemented | `conversation.internal_note`, `.internal_notes.manage` |
| Channels management | Implemented | Route `channels`, `channels.view|manage` |
| Email workspace | Implemented | Routes `communication`, `email`; commercial `email_channel` |
| SMS UI route | Partial | Route requires `sms.view` — **SQL-only** (English catalog gap; AI Platform group) |
| WhatsApp (Meta Cloud) | Implemented | Inbox via omnichannel; `/dashboard/whatsapp` **redirects** to omnichannel; credentials/templates at Settings → WhatsApp |
| WhatsApp Evolution | Implemented (feature-flagged) | API `whatsapp-evolution`, perm `evolution.manage` |
| Instagram / Messenger | Implemented | Inbox via omnichannel; connection UI at Settings → Instagram / Messenger |
| Message templates | Implemented | WhatsApp template sync worker |
| Conversation analytics on home | **Not on home** | Exists via AI analytics / reports routes, not home KPIs |
| Provider switch Meta ↔ Evolution | Implemented (backend services) | Evolution lifecycle + active-provider gating tests |

**Dual permission namespaces (important):**  
- Omnichannel FE uses `ai.conversations.*` (`lib/ai-conversation` + `lib/omnichannel/permissions.ts`).  
- Catalog also has `conversation.*` (14 codes) used by role templates / handoff packing.  
Both appear intentional but increase role-design complexity.

### 2.D Products & Catalog

| Feature | Status | Evidence |
|---|---|---|
| Products page | Implemented | Route `products`, `products.view`, commercial gated by `opportunities` |
| Product CRUD perms | Implemented | `products.create|edit|delete|manage` |
| Product images | Partial | Migration name hit for product images; depth **Not Verified** |
| Inventory / stock | **Not found** | No `inventory` / `stock_quantity` migrations located |
| Variants | **Not found** | No product_variants migration set located |
| Product performance analytics on home | **Not present** | |

### 2.E Bookings & Appointments

| Feature | Status | Evidence |
|---|---|---|
| Bookings | Implemented (entry via ops) | `/dashboard/bookings` **redirects → `/operations`**; commercial `bookings` |
| Calendar | Implemented | Route `calendar` (not main sidebar; Settings → Calendar entry) |
| Scheduling setup | Implemented | Settings → Scheduling nested (resources/services/availability/rules/reminders/holidays) |
| Availability search | Implemented | Perm `availability.search` |
| Appointment reminders | Implemented | Worker + settings page + API |
| Pending / today / missed | Implemented (metrics helpers) | `executive-metrics.ts` + home operations panel (`operations.read`) |
| Universal operations queue | Implemented | `/operations/queue` wired |
| Ops calendar/kanban/timeline | **Partial / placeholder** | Config cards, not full boards |
| Ops analytics | **UI mock** | Hardcoded stats — do **not** use on redesigned home |

### 2.F Sales & Commercial

| Feature | Status | Evidence |
|---|---|---|
| Leads | Implemented | See CRM |
| Opportunities | Implemented | |
| Quotes | Implemented | Route `quotes`, `quotes.*` |
| Quote send requests | Implemented | Route `quotes-send-requests`, `quotes.send` |
| Sales orders | Implemented | Route `sales-orders`, `orders.*` |
| Sales follow-up worker | Implemented | `sales-follow-up-worker.ts` |
| Campaigns route | Partial | commercial `campaigns`; `campaigns.view|create|send` are **SQL-only** (not in English FE catalog) |
| Conversion KPIs on home | Partial | Home “conversion” derived from **bookings**, not CRM opportunities |

### 2.G Financial

| Feature | Status | Evidence |
|---|---|---|
| Invoices | Implemented | Route `invoices`, commercial `finance`, `invoices.*` |
| Financial page | Implemented | Route `financial`, same invoice view + finance entitlement |
| Outstanding / revenue KPIs | Implemented (client-side) | Home + `executive-metrics` |
| SaaS billing / checkout / webhooks | Implemented | API billing SaaS routes, subscription lifecycle worker |
| Expenses module | **Not Verified** as first-class dashboard module | |
| Tax engine | **Not Verified** | |

### 2.H Marketing

| Feature | Status | Evidence |
|---|---|---|
| Campaigns dashboard route | Registered | Permission catalog gap (`campaigns.view`) |
| Broader marketing automation | Partial | Overlaps with `automation.*` / workflow commercial `workflow_automation` |

### 2.I AI Platform

| Feature | Status | Route / Perm / Commercial |
|---|---|---|
| AI Assistant | Implemented | `ai-assistant`, `ai_assistant.view`, `ai_assistant` |
| AI Chat | Implemented | `ai-chat`, `ai_chat.view`, `ai_assistant` |
| AI Employees / Agents | Implemented | `ai-employees` → `/dashboard/agents`, `agents.view`, `ai_employee` |
| Knowledge | Implemented | `knowledge`, `knowledge.view`, `ai_employee` |
| Prompts | Implemented | `prompts`, `prompts.view`, `ai_employee` |
| Automation / workflows | Implemented | `automation`, `automation.view`, `workflow_automation` |
| AI usage / costs | Implemented | `ai-usage`, `ai.costs.view`, `advanced_reports` |
| AI analytics | Implemented | `ai-analytics`, `ai.analytics.view`, `advanced_reports` |
| Floating AI assistant | Implemented | `requestOpenFloatingAi` from home |
| Platform AI ops (kill matrix) | Super-admin | Route `platform-ai-operations` |
| Platform AI feature keys | Implemented | `lib/platform-ai-provider` (`AI_CHAT`, `TOOL_CALLING`, `KNOWLEDGE`, `AUTOMATION`, `VOICE`, `EMBEDDINGS`, `AI_ANALYTICS`, `AI_AGENTS`) |
| Home “AI Insight” | Heuristic only | `deriveAiInsight` over bookings/invoices/customers — **not** live AI telemetry |

### 2.J Integrations & Communication

| Integration | Status | Evidence |
|---|---|---|
| WhatsApp Meta Cloud | Implemented | Routers + onboarding + embedded signup |
| Evolution API | Implemented | Evolution services + flags + webhook auth |
| Email (IMAP/workspace) | Implemented | Email routes + inbound poll worker |
| SMS | Partial UI / API present | Route perm gap; `sms` router exists |
| Instagram / Messenger | Implemented | Channel routers + OAuth |
| Google / OpenAI as “home activity” | **Not in home timeline code** | `buildActivityTimeline` only emits `customer\|booking\|invoice` |
| Integrations page | Implemented | Route `integrations`, `integrations.view`, commercial `api_access` |
| Marketplace | Implemented | Route `marketplace`, `marketplace.view`, `api_access` |
| Webhooks | Implemented | API `webhooks`, billing webhook services |
| Public web chat | Implemented | Public routers + web presence gating |

### 2.K Notifications & Automation

| Capability | Status | Evidence |
|---|---|---|
| Appointment reminders | Implemented | Worker + router |
| Email inbound polling | Implemented | `email-inbound-poll-worker.ts` |
| Sales follow-ups | Implemented | `sales-follow-up-worker.ts` |
| WhatsApp template sync | Implemented | Template sync worker |
| WhatsApp reply recovery | Implemented | `whatsapp-reply-recovery-worker.ts` |
| Session idle timeout | Implemented | `session-idle-timeout-worker.ts` |
| Subscription lifecycle | Implemented | `subscription-lifecycle-worker.ts` |
| Workflow automation UI | Implemented | Automation route |
| In-app notifications | Partial | Detail route `/dashboard/notifications/:notificationId` exists; home widget / list center **Not Verified** as first-class |

### 2.L Other / Platform

| Module | Status |
|---|---|
| Reports | Implemented (`reports.view`, commercial `basic_reports`) |
| Executive dashboard page | Implemented (`executive.view`, commercial `operations`) — separate from home |
| Demo scenarios | Super-admin |
| Mobile session / records APIs | Implemented (API) |
| Contabo data/storage/realtime/functions bridges | Implemented (API index) |
| First-party auth | Implemented |
| Health | Implemented |

---

## 3. Feature Capability Matrix (Dashboard-critical excerpt)

> Full route×permission map is in §4. Status values: **Implemented** / **Partial** / **UI-only risk** / **Backend-heavy** / **Gap**.

| Module | Feature | Sub-feature | Frontend Route | Main Component / Area | Backend API (representative) | DB (representative) | Required Permission | Tenant Scope | Dashboard Potential | Implementation |
|---|---|---|---|---|---|---|---|---|---|---|
| Home | Executive KPIs | Revenue / bookings / customers / outstanding | `/dashboard` (home) | `home-page.tsx` | Customer/booking/invoice data hooks (FE) | `customers`, `bookings`, `invoices` | `customers.view`, `bookings.view`, `invoices.view`, `reports.view`, `operations.read` | Company | High | Implemented |
| Omnichannel | Unified inbox | View / reply / handoff | `/dashboard/omnichannel` | Omnichannel console | WhatsApp/email/SMS/IG/Messenger webhooks + conversation APIs | `conversations`, messages, channels | `ai.conversations.view` (+ assigned variant) | Company (data-scoped by ownership for agents) | High | Implemented |
| Customers | CRM list | CRUD | `/dashboard/customers` | Customers pages | Customer import + CRUD APIs | `customers` | `customers.*` | Company | High | Implemented |
| Bookings | Scheduling | Calendar / queue | `/operations` (bookings redirects), `/calendar`, settings scheduling | Ops queue + calendar | Appointment reminders + v1 appointments/metrics | `bookings` | `bookings.*`, `operations.read` | Company | High | Queue implemented; some ops views placeholder |
| Finance | Invoices | Outstanding | `/dashboard/invoices`, `/financial` | Invoices | Billing SaaS APIs | `invoices`, billing tables | `invoices.view` | Company | High | Implemented |
| Sales | Pipeline | Leads / opps / quotes / orders | `/dashboard/leads` … `/sales-orders` | Sales pages | Quotes send, sales follow-up | leads/opportunities/quotes/orders | `leads.*`, `opportunities.*`, `quotes.*`, `orders.*` | Company | High | Implemented |
| Products | Catalog | List/manage | `/dashboard/products` | Products | Product APIs | products (+ images?) | `products.view` | Company | Medium | Implemented (no inventory) |
| AI | Agents / knowledge / automation | Ops | `/dashboard/agents`, `/knowledge`, `/automation`, … | AI platform pages | Platform AI routes | agents, knowledge, workflows | `agents.*`, `knowledge.*`, `automation.*` | Company + platform kill-switch | Medium–High | Implemented |
| Campaigns | Campaigns | View | `/dashboard/campaigns` | Campaigns | Campaign APIs (FE wired) | campaigns tables | `campaigns.view` (**SQL-only** / FE catalog gap) | Company | Medium after catalog UX fix | Partial |
| SMS | SMS console | View | `/dashboard/sms` | SMS | `sms` / `sms-webhooks` | SMS channel tables | `sms.view` (**SQL-only**) | Company | Medium | Partial |
| Product demos | Demos | View | `/dashboard/product-demos` | Product demos | `product-demos` | demos | `product_demos.view` (**SQL-only**) | Company | Medium | Partial |
| Platform | Super-admin | Companies / AI ops | `/dashboard/companies`, `/platform/ai-operations` | Platform pages | Internal/platform | multi-tenant | Super Admin | Global | N/A for tenant dashboards | Implemented |

---

## 4. Frontend Routes & Navigation Map

**Source of truth:** `artifacts/login-app/src/config/dashboard-route-registry.ts`  
**Sidebar:** `artifacts/login-app/src/components/app-shell/app-sidebar.tsx` + `DASHBOARD_SIDEBAR_ORDER`  
**Gate:** `isDashboardRoutePermitted(...)` — Super Admin bypasses RBAC/commercial/platform; commercial + `platformFeatureKey` fail closed.  
**Counts:** **46** dashboard sections + home (+ nested registries).  
**Detailed FE map:** [READ-ONLY frontend audit](24d30132-24b8-4a27-b30f-6059f444f22a).

### 4.0 Sidebar structure (high level)

| Sidebar block | Contents |
|---|---|
| Home | Always shown → `/dashboard` |
| Company Hub | company, website, organization |
| AI Platform | omnichannel, channels, communication, email, sms, AI suite (assistant/agents/chat/knowledge/prompts/automation/usage/analytics) |
| Operations band | customers, tickets, universal-operations, Sales group, invoices, executive, integrations, marketplace |
| Administration | companies*, platform-ai-ops*, demo-scenarios*, subscriptions, audit-logs |
| Access | User Management (users/roles), reports, settings |
| **Registered but not in main sidebar** | `bookings`, `calendar`, `scheduling`, `quotes-send-requests`, `financial`, `workspace`, `whatsapp` |

\* Super-admin only where marked in registry.

**Extra gates worth noting:**

- `channels` also requires **any** channel commercial SKU (`whatsapp_channel` \| `facebook_channel` \| `instagram_channel` \| `email_channel` \| `sms_channel`) — omnichannel entitlement alone is insufficient.
- AI employees / knowledge / automation / ai-analytics also require matching **platform feature keys** (`ai_agents`, `knowledge`, `automation`, `ai_analytics`).
- Settings shell does **not** enforce registry `settings.view` the same way; self-service settings are always available; channel/scheduling settings use `isSettingsRoutePermitted`.
- Notifications detail: `/dashboard/notifications/:notificationId` (not a registry section; outlet permission **Not Verified**).

| ID | Path | Permission | Commercial | Sidebar group | Super-admin only |
|---|---|---|---|---|---|
| company | `/dashboard/company` | `company.view` (+ alt billing/settings) | — | company-hub | No |
| website | `/dashboard/website` | `web_presence.view` | — | company-hub | No |
| omnichannel | `/dashboard/omnichannel` | `ai.conversations.view` | `omnichannel` | ai-platform | No |
| channels | `/dashboard/channels` | `channels.view` | — | ai-platform | No |
| communication | `/dashboard/communication` | `channels.view` | `email_channel` | ai-platform | No |
| campaigns | `/dashboard/campaigns` | `campaigns.view` ⚠️ | `campaigns` | — | No |
| email | `/dashboard/email` | `email.view` | `email_channel` | ai-platform | No |
| sms | `/dashboard/sms` | `sms.view` ⚠️ | `sms_channel` | ai-platform | No |
| ai-usage | `/dashboard/ai-usage` | `ai.costs.view` | `advanced_reports` | ai-platform | No |
| ai-analytics | `/dashboard/ai-analytics` | `ai.analytics.view` | `advanced_reports` | ai-platform | No |
| customers | `/dashboard/customers` | `customers.view` | — | — | No |
| tickets | `/dashboard/tickets` | `tickets.view` | `ticketing` | — | No |
| bookings | `/dashboard/bookings` | `bookings.view` | `bookings` | — | No (**redirect → `/operations`**) |
| calendar | `/dashboard/calendar` | `bookings.view` | `bookings` | — | No (entry via Settings → Calendar) |
| scheduling | `/dashboard/scheduling` | `bookings.view` | `bookings` | — | No (setup via Settings → Scheduling; index redirects) |
| product-demos | `/dashboard/product-demos` | `product_demos.view` ⚠️ | — | Sales | No |
| universal-operations | `/dashboard/operations` | `operations.read` | `operations` | — | No (nested hub/queue/…; see §4.1) |
| leads | `/dashboard/leads` | `leads.view` | `leads` | Sales | No |
| opportunities | `/dashboard/opportunities` | `opportunities.view` | `opportunities` | Sales | No |
| products | `/dashboard/products` | `products.view` | `opportunities` | Sales | No |
| quotes | `/dashboard/quotes` | `quotes.view` | `opportunities` | Sales | No |
| quotes-send-requests | `/dashboard/quotes/send-requests` | `quotes.send` | `opportunities` | — | No (**redirect → Settings Sales quote-approvals**) |
| sales-orders | `/dashboard/sales-orders` | `orders.view` | `opportunities` | Sales | No |
| invoices | `/dashboard/invoices` | `invoices.view` | `finance` | — | No |
| financial | `/dashboard/financial` | `invoices.view` | `finance` | — | No (**redirect → `/invoices?tab=overview`**) |
| executive | `/dashboard/executive` | `executive.view` | `operations` | — | No |
| organization | `/dashboard/organization` | `organization.view` | `operations` | company-hub | No |
| integrations | `/dashboard/integrations` | `integrations.view` | `api_access` | — | No |
| marketplace | `/dashboard/marketplace` | `marketplace.view` | `api_access` | — | No |
| companies | `/dashboard/companies` | `companies.view` | — | — | **Yes** |
| platform-ai-operations | `/dashboard/platform/ai-operations` | — | — | — | **Yes** |
| demo-scenarios | `/dashboard/demo-scenarios` | — | — | — | **Yes** |
| workspace | `/dashboard/workspace` | `workspace.view` (+ alts) | — | — | No (**redirect → company subscription tab**; nested workspace pages unmounted) |
| subscriptions | `/dashboard/subscriptions` | `subscriptions.view` (+ `billing.view`) | — | — | No |
| audit-logs | `/dashboard/audit-logs` | `audit_logs.view` | — | — | No |
| users | `/dashboard/users` | `users.view` | — | user-management | No |
| roles | `/dashboard/roles` | `roles.view` | — | user-management | No |
| whatsapp | `/dashboard/whatsapp` | `whatsapp.view` | `whatsapp_channel` | — | No (**redirect → omnichannel**; config at Settings → WhatsApp) |
| ai-assistant | `/dashboard/ai-assistant` | `ai_assistant.view` | `ai_assistant` | ai-platform | No |
| ai-employees | `/dashboard/agents` | `agents.view` | `ai_employee` | ai-platform | No |
| ai-chat | `/dashboard/ai-chat` | `ai_chat.view` | `ai_assistant` | ai-platform | No |
| knowledge | `/dashboard/knowledge` | `knowledge.view` | `ai_employee` | ai-platform | No |
| prompts | `/dashboard/prompts` | `prompts.view` | `ai_employee` | ai-platform | No |
| automation | `/dashboard/automation` | `automation.view` | `workflow_automation` | ai-platform | No |
| reports | `/dashboard/reports` | `reports.view` | `basic_reports` | — | No |
| settings | `/dashboard/settings` | `settings.view` | — | — | No |

⚠️ = referenced by registry but **absent from the English FE catalog** (279). Many still exist as **SQL-only** rows (`campaigns.*`, `sms.view`, `product_demos.*` per RBAC audit) — role editor grouping/UX may be wrong even when API/RLS recognize the code.

**Commercial feature codes observed on routes:**  
`omnichannel`, `email_channel`, `campaigns`, `sms_channel`, `advanced_reports`, `ticketing`, `bookings`, `operations`, `leads`, `opportunities`, `finance`, `api_access`, `whatsapp_channel`, `ai_assistant`, `ai_employee`, `workflow_automation`, `basic_reports` (+ channel SKUs `facebook_channel`, `instagram_channel` for settings/channels entitlement).

### 4.1 Omnichannel / nested UX (frontend evidence)

| Topic | Finding |
|---|---|
| Inbox channels | `whatsapp`, `messenger`, `instagram`, `sms` (+ optional `web_chat` with web presence). **Email is separate** (Email Workspace). |
| Future channel keys (not inbox) | `telegram`, `teams`, `slack` |
| Queues | `inbox`, `mine`, `assigned`, `escalated`, `waiting`, `closed`, `ai`, `archived` — limited agents only get `mine`/`closed`/`archived` |
| Full-tenant inbox | `handoff.manage` OR `users.view` (or Super Admin) |
| Lifecycle / toolbar | Reply, note, AI assist, assign, takeover, return-to-AI, pause/resume AI, escalate, resolve, close, reopen, transfer, link customer |
| Intelligence sidebar tabs | crm, summary, mood, recommendation, health, journey, history (per-tab backend depth **Not Verified** individually) |
| Communication Center | Outbound queue (not chat): whatsapp/email/sms/push/in_app/webhook |
| Ops nested | Queue **wired**; calendar/kanban/timeline = **placeholder** cards; analytics = **hardcoded mock numbers** (`universalOperations.analytics.mockNote`) |
| Ops hub | Uses mock label helpers / mock search fallback in places |
| Unmounted page files | Legacy company/workspace settings pages; opportunities pipeline/timeline; platform-ai-admin redirect orphan |

### 4.2 Nested route registries (summary)

Email, SMS, Settings (+ scheduling under settings), Universal Operations, Leads, Opportunities, Agents, Knowledge, Prompts, Automation (+ center), Campaigns, Product demos, Billing under subscriptions — each has its own `*-route-registry.ts` or layout routes. Public booking/portal and legal routes are outside the dashboard shell.

---

## 5. Backend API Inventory (high level)

**Mount:** `app.use("/api", router)` in `artifacts/api-server/src/app.ts` (plus separate mounts for webhooks / public web chat / branding).  
**Index:** `artifacts/api-server/src/routes/index.ts`.  
**Detailed route enumeration:** from [READ-ONLY backend/API/workers/AI audit](9116609c-fadb-479b-8dcb-614e539ca181) (2026-12-18).

### 5.1 Representative surface areas

| Area | Routers / endpoints (examples) |
|---|---|
| Auth | `/api/auth/*`, `/api/first-party/*` |
| Health / readiness | `/api/healthz`, `/api/ready`, `/api/status` (in-process metrics + worker readiness flags) |
| Contabo bridges | `/api/data/query`, `/api/data/rpc`, storage, realtime, functions |
| Billing | `/api/billing/saas/*`, `/api/internal/billing/lifecycle-enforce` |
| Quotes / sales | `/api/quotes/*`, `/api/sales-follow-up/*`, `/api/leads/:id/complete-demo`, `/api/product-demos/*` |
| Customers | `/api/customers/import/*` |
| Email | health, poll, providers, Microsoft OAuth, AI draft, translate, compose |
| WhatsApp Meta | send, templates, business profile, embedded signup, onboarding |
| WhatsApp Evolution | connect/activate/status (env-gated `EVOLUTION_WHATSAPP_ENABLED`) |
| Meta social | Instagram / Messenger OAuth + outbound health; channel AI assignment |
| SMS | test-connection, process-queue; webhooks |
| Omnichannel | `POST /api/omnichannel/outbound/dispatch` |
| Platform AI | `/api/platform-ai/suggested-replies`, `chat-completion`, `embeddings` |
| Scheduling reminders | `/api/scheduling/appointment-reminders/*` |
| Tickets AI | `POST /api/tickets/ai/resolution-message` |
| Mobile | `/api/mobile/session`, records, attachments, push-token |
| Public | `/api/public/web-chat/*`, company branding |
| Webhooks | WhatsApp, Evolution, Instagram, Messenger, email, SMS, payments |
| Integration API v1 | `/api/v1/*` (OAuth client_credentials + resources) |

**Authorization pattern:** Route middleware + company permission / commercial feature / tenant host access — FE gates are **not** sufficient alone.

### 5.2 Existing metric endpoints (dashboard-ready)

| Endpoint | Permission (v1) | Use |
|---|---|---|
| `GET /api/v1/tickets/metrics` | `tickets.read` | Ticket KPIs |
| `GET /api/v1/leads/metrics` | `leads.read` | Lead KPIs (+ optional `periodStart`) |
| `GET /api/v1/appointments/metrics` | `bookings.read` | Appointment KPIs |
| `GET /api/v1/handoff/metrics` | `handoff.read` | Handoff / inbox ops KPIs |
| `GET /api/v1/handoff/queues` | (handoff) | Queue list |
| Channel health POSTs | channel-specific | WhatsApp / email / IG / Messenger / Evolution status |
| `GET /api/status` | ops | Process readiness + worker flags (not tenant business KPIs) |

> Note: v1 permission strings (`tickets.read`, `leads.read`, …) are the **integration API** vocabulary; FE/RBAC catalog uses `tickets.view`, `leads.view`, etc. Map carefully when wiring the home dashboard.

### 5.3 `lib/dashboard-engine` (library — not a dedicated `/dashboard` HTTP router)

| Item | Detail |
|---|---|
| Package | `lib/dashboard-engine` |
| Gate | `dashboard.view` (`DASHBOARD_VIEW_PERMISSION`) + per-provider permissions |
| Providers | `crm`, `support`, `ai`, `automation`, `knowledge`, `channels` |
| Provider perms | `customers.view`, `ai.conversations.view`, `ai.analytics.view`, `automation.view`, `knowledge.view`, `channels.view` |
| FE consumer | **`/dashboard/executive`** via `useDashboardSnapshot` → application-layer (`fetch-executive-dashboard.ts`), **not** `home-page.tsx` |
| Data path | Application-layer services + ports; also `POST /api/data/query` / `rpc` for some in-app paths |
| Realtime | `useDashboardRealtime` + dashboard-engine realtime helpers |

Home (`home-page.tsx`) still computes KPIs client-side from customers/bookings/invoices lists and does **not** use this engine today.

### 5.4 Workers (API process `onListen`)

| Worker | Default | Notable gates |
|---|---|---|
| Session idle timeout | On | `SESSION_IDLE_TIMEOUT_WORKER_ENABLED` |
| Email inbound poll | On | `EMAIL_POLL_WORKER_ENABLED`; AI auto-send needs `EMAIL_POLL_WORKER_EXECUTE_AI` |
| Appointment reminders | On | send needs `APPOINTMENT_REMINDER_ALLOW_SEND` |
| WhatsApp template sync | On | interval env |
| Billing lifecycle | Off | `BILLING_LIFECYCLE_WORKER_ENABLED` (+ prod confirm flags) |
| Sales follow-up | Off | `SALES_FOLLOW_UP_WORKER_ENABLED`; send needs `ALLOW_SEND` |
| WhatsApp reply recovery | Off | confirm-only |
| Embedding worker | **Separate process** | `artifacts/platform-worker` — not started by API `index.ts` |

**Readiness risk:** `/api/ready` can report `embeddingWorker` / `notificationQueue` as on via env flags even when those processes are not running (confirmed in backend audit).

---

## 6. Database Entity & Relationship Overview

**Approx. public tables:** ~350+ (extract in `.tmp-audit/tables-approx.json`; exact production count **Not Verified**).

**RBAC core (mig `004_rbac.sql` + later):**

- `permissions` — catalog of codes  
- `roles` — company-scoped (+ system flags, `template_key`)  
- `role_permissions` — role → permission  
- `user_permissions` — per-user grants/overrides  
- `platform_role_templates` / `platform_role_template_permissions` — seed templates  

**Company admin detection (SQL):** role name in `admin` / `company admin` / `company_admin` / `owner` via `is_company_admin()`.

**Dashboard-relevant business tables (representative):**

- CRM: `customers`, leads/opportunities related tables  
- Comms: conversations/messages/channels (omnichannel)  
- Ops: `bookings`, scheduling/availability  
- Sales: quotes, orders  
- Finance: `invoices`, billing/subscription tables  
- AI: agents, knowledge, prompts, automation/workflows, AI usage/cost tables  
- Audit: audit log tables  

**Tenant isolation:** `company_id` scoping + RLS helpers (`is_super_admin`, `is_company_admin`) in RBAC migration; additional docs under `docs/operations/security-tenant-isolation-audit.md` (historical — treat as context, re-verify before relying).

---

## 7. Complete RBAC & Permissions Matrix

### 7.1 How effective permissions are resolved

1. FE bootstrap: `load_user_auth_context` RPC → AuthContext (union of **role_permissions** + direct **user_permissions**). RPC does **not** filter roles by `company_id` (UI can be wider than API).  
2. FE `hasPermission(code)` = Super Admin **or exact** code match — does **not** apply `resolvePermissionCode` aliases.  
3. SQL `user_has_permission` / `has_company_permission`: Super Admin **or** aliased code via `resolve_permission_code`, role grants scoped to `current_company_id()`, plus commercial availability for mapped codes.  
4. Dashboard routes: `isDashboardRoutePermitted` — Super Admin → allow; else one RBAC string (+ OR exceptions) **then** platform feature **then** commercial entitlement (fail closed if undefined). Home `"/"` is **not** gated by `dashboard.view`.  
5. Omnichannel data rules: `view` vs `view_assigned`, web chat needs web presence, full inbox needs `handoff.manage`/`users.view`.  
6. **Critical route gap:** omnichannel registry requires `ai.conversations.view`, but `human_handoff_agent` packs `ai.conversations.view_assigned` **without** `view` — desk agents can fail the sidebar/route gate while mobile ORs both.

**Alias mismatch examples:** SQL maps `users.create`/`users.delete` → `users.edit`, `whatsapp.run` → `whatsapp.view`; FE exact-match `hasPermission('users.create')` fails if only `users.edit` is granted.

### 7.2 Permission counts

| Metric | Value |
|---|---|
| SQL permission rows | **326** |
| English catalog codes | **279** |
| Union (incl. catalog-only aliases) | **328** |
| Catalog groups | **45** (+ ungrouped `notification.*`, `product_demos.*`) |
| Role templates | **5** (see §8) |
| Custom company roles | Supported (`CUSTOM`, `template_key` null) — live inventory **Not Verified** |

> Earlier extract “279 / 62 prefixes” reflected the **FE catalog JSON only**. Prefer 326/328 for backend truth; treat SQL-only codes (e.g. `campaigns.*`, `sms.view`, `product_demos.*`, many `configuration.*` / `entity.*`) as real for API/RLS even when missing from the English catalog UI.

### 7.3 Permission modules (prefix → count)

`agents` 8 · `ai` 15 · `ai_assistant` 2 · `ai_chat` 2 · `audit_logs` 1 · `automation` 9 · `availability` 1 · `billing` 21 · `bookings` 4 · `branches` 1 · `channel` 3 · `channels` 2 · `collaboration` 3 · `collections` 1 · `companies` 4 · `company` 4 · `configuration` 3 · `conversation` 14 · `customers` 8 · `dashboard` 1 · `departments` 1 · `email` 7 · `embeddings` 3 · `employees` 1 · `evolution` 1 · `executive` 2 · `feature_flags` 3 · `governance` 5 · `handoff` 10 · `integrations` 4 · `intents` 2 · `invoices` 4 · `knowledge` 5 · `leads` 11 · `licenses` 3 · `marketplace` 4 · `operations` 2 · `opportunities` 5 · `orders` 7 · `organization` 3 · `permissions` 2 · `products` 5 · `prompts` 5 · `quotes` 6 · `reports` 20 · `retrieval` 3 · `roles` 4 · `runtime` 3 · `scheduling` 2 · `settings` 2 · `skills` 6 · `subscriptions` 2 · `tasks` 3 · `tickets` 7 · `tools` 3 · `users` 4 · `vectorquery` 3 · `vectorstores` 2 · `web_presence` 2 · `whatsapp` 2 · `workflow` 2 · `workspace` 1

### 7.4 Action-style matrix (module → typical actions present)

| Module | View | Create | Edit | Delete | Manage / special | Dashboard visibility key |
|---|---|---|---|---|---|---|
| customers | ✓ | ✓ | ✓ | ✓ | import-related | `customers.view` |
| bookings | ✓ | ✓ | ✓ | ✓ | | `bookings.view` |
| invoices | ✓ | ✓ | ✓ | ✓ | | `invoices.view` |
| products | ✓ | ✓ | ✓ | ✓ | manage | `products.view` |
| leads | ✓ (+ many) | ✓ | ✓ | ✓ | assign/qualify-style codes | `leads.view` |
| opportunities | ✓ | ✓ | ✓ | ✓ | | `opportunities.view` |
| quotes | ✓ | ✓ | ✓ | ✓ | send | `quotes.view` / `quotes.send` |
| orders | ✓ | ✓ | ✓ | ✓ | assign/delivery-style | `orders.view` |
| tickets | ✓ | ✓ | ✓ | ✓ | | `tickets.view` |
| ai.conversations | view / view_assigned | — | reply/takeover/release | — | | `ai.conversations.view` |
| conversation.* | view | — | assign/reassign/reply/… | close/resolve | internal notes | often paired with AI codes |
| handoff | view | — | assign/accept/transfer/… | — | manage / presence | admin routing vs agent |
| agents | ✓ | ✓ | ✓ | ✓ | execute/publish/rollback/manage | `agents.view` |
| automation | ✓ | ✓ | ✓ | ✓ | execute/publish/simulate | `automation.view` |
| knowledge | ✓ | … | … | … | manage | `knowledge.view` |
| billing | many view/edit/manage_own | — | — | — | plans/webhooks/features | billing.* / subscriptions |
| companies | ✓ | ✓ | ✓ | ✓ | | Super Admin |
| reports | ✓ (+ many report codes) | — | — | — | | `reports.view` |
| campaigns / sms / product_demos | `.view` (+ create/send/book/manage where SQL) | — | — | — | | **SQL exists; English FE catalog gap** |

### 7.5 Visibility layers (must all pass for safe widgets)

1. **Module visibility** — route registry permission (+ commercial).  
2. **Feature-level visibility** — e.g. web chat requires web presence; Evolution needs `evolution.manage` / flags.  
3. **Data visibility** — e.g. assigned-only conversations; branch-scoped UI hints.  
4. **Action permissions** — create/edit/manage for quick actions.  

**FE hide ≠ security.** Backend enforcement is mandatory for any dashboard aggregation API.

### 7.6 English FE catalog gaps (codes exist in SQL)

- `campaigns.view` / `campaigns.create` / `campaigns.send`  
- `sms.view` (and related `sms.run` SQL-only)  
- `product_demos.view` / `product_demos.book` / `product_demos.manage`  
- Plus many other SQL-only codes (`entity.*`, most `configuration.*.read/write`, `operations.universal.configure`, …)

**Risk:** Role editor falls through to wrong groups (`aiPlatform`); FE exact-match still works if the code is in the user’s granted set from SQL. Do not treat as “permission does not exist.”

---

## 8. User Roles and Permission Profiles

### 8.1 Platform templates (code-defined)

| Template key | Display | Approx. packed codes | Scope / notes |
|---|---|---|---|
| `platform_super_admin` | Platform Super Admin | ~27 | `PLATFORM`, `company_id` null — **not** what authorizes operators; runtime bypass is `profiles.is_super_admin` |
| `admin` | Company Admin | ~212 | Full CRUD + `dashboard.view` + `ai.conversations.view` + channels; **no** `company.view` on template (reaches company via `settings.view` OR-list); **no** `billing.view` / `email.settings.manage` |
| `manager` | Manager | ~120 | Create/edit/view heavy; `ai.conversations.view_assigned` only; no roles/settings/channels/email.view |
| `employee` | Employee | ~60 | Mostly view + limited lead/quote/task; `dashboard.view`; no invoices/tickets/users/roles/reports/email.view |
| `human_handoff_agent` | Human Handoff Agent | ~27 | Desk conversation/handoff + `view_assigned` + `customers.view` + `channels.view`; **no** `handoff.manage` / full `ai.conversations.view` |

`role_type`: `PLATFORM` \| `DEFAULT` \| `CUSTOM`. True Company Admin identity for provisioning: `DEFAULT` + `template_key = 'admin'` (`is_company_admin_role`). Legacy `is_company_admin()` was rewritten to `user_has_permission('users.edit')` (mig 113).

`notification.read` / `notification.write`: trigger grants to every new non-platform role (incl. CUSTOM); not on templates originally.

**Important:** Dashboard must key off **permissions + commercial**, not template names.

### 8.2 Representative permission profiles → dashboard implications

| Profile | Typical modules | Widgets OK | Actions OK | Must hide |
|---|---|---|---|---|
| Super Admin | All + platform | All | All | Nothing (platform ops OK) |
| Company Admin (`admin`) | Most tenant modules if entitled | Broad executive + ops + inbox + AI | Create/manage | Nothing entitled |
| Manager | Ops/billing/sales (template-dependent) | Bookings, ops, finance if granted | Manage granted areas | Modules without grants |
| Employee | Read-oriented | Only granted `.view` KPIs | Usually few creates | Manage/create shortcuts |
| Human Handoff Agent | Intended inbox desk | Assigned inbox widgets **if** route reachable | Reply/takeover per grants | Full-tenant stats, finance, products, admin — **and note route requires `ai.conversations.view` which this template lacks** |
| Sales-oriented custom | leads/opportunities/quotes/orders/customers | Pipeline KPIs | Create lead/quote/order | Finance/inbox unless granted |
| Finance custom | invoices/financial/billing | Revenue, outstanding | Invoice create if granted | Inbox/AI/products unless granted |
| Booking custom | bookings/calendar/scheduling/ops | Today/pending/missed | Create booking | Finance/inbox unless granted |
| Product custom | products (+ opportunities entitlement) | Catalog counts if API exists | Product CRUD | Finance/inbox |
| AI/Automation custom | agents/knowledge/automation/ai usage | AI health/usage | Publish/execute if granted | CRM/finance unless granted |

---

## 9. Dashboard-Worthy Metrics by Module

### Rules used

- Only metrics with identifiable tables/hooks/APIs.  
- Home already computes several booking/customer/invoice metrics client-side.  
- Omnichannel/AI metrics need **new aggregation** (or reuse analytics pages’ APIs) — mark accuracy accordingly.

| Module | Metric | Source | Existing logic | Permission | Scope | Accurate today? | Freshness |
|---|---|---|---|---|---|---|---|
| Customers | New customers this month | `customers` via `useCustomers` | `newCustomersThisMonth` | `customers.view` | Company | Yes (client list) | On query |
| Customers | Total customers | same | count | `customers.view` | Company | Yes | On query |
| Bookings | Bookings this month | `bookings` | `bookingsThisMonth` | `bookings.view` | Company | Yes | On query |
| Bookings | Pending approvals | `bookings` | `pendingBookings` | `bookings.view` / `operations.read` | Company | Yes | On query |
| Bookings | Today’s bookings | `bookings` | `todayBookingsList` | `operations.read` | Company | Yes | On query |
| Bookings | Missed appointments | `bookings` | `missedAppointments` | `operations.read` | Company | Yes | On query |
| Bookings | Utilization | `bookings` | `utilizationRate` | `bookings.view` | Company | Heuristic | On query |
| Finance | Revenue / collected | Prefer `customer_payments` | Home `revenueThisMonth` (**broken** Title Case `Paid`); loader/`RevenueReportService` **verified** | `invoices.view` / `reports.view` | Company | Home: **No**; loader: **Yes** | On query |
| Finance | Outstanding | Prefer `total_cents - paid_cents` | Home filters `Unpaid`/`Overdue` (**broken**); loader **verified** | `invoices.view` | Company | Home: **No**; loader: **Yes** | On query |
| Omnichannel | Open / unread / unassigned / handoff | conversations + handoff | **Not on home**; `GET /api/v1/handoff/metrics`; dashboard-engine `support` provider (`ai.conversations.view`) | `ai.conversations.view` or `view_assigned`; v1 `handoff.read` | Company / assigned | Engine metrics exist for executive path; home unused | Prefer realtime/short cache |
| Omnichannel | Channel health | channels + provider status | Channels pages + channel-outbound-health POSTs; engine `channels` provider (`channels.view`) | `channels.view` / `whatsapp.view` | Company | Partial; Evolution env-gated | Poll |
| Sales | Open opportunities / leads | leads/opportunities + v1 | `GET /api/v1/leads/metrics`; engine CRM metrics include leads/deals/pipeline | `leads.view` / `opportunities.view`; v1 `leads.read` | Company | Available off-home | On query |
| Bookings | Appointment metrics (v1) | appointments platform | `GET /api/v1/appointments/metrics` | v1 `bookings.read` / FE `bookings.view` | Company | Available; home uses list-derived helpers instead | On query |
| Products | Active product count | products API | Products page | `products.view` | Company | Not on home; no inventory | On query |
| AI | Usage / analytics metrics | AI providers | Pages exist; engine `ai` provider port **Not Verified** (in-memory only found) | `ai.costs.view` / `ai.analytics.view` | Company | Do not put on home until port verified | Periodic |
| Tickets | Open tickets | `support_tickets` / RPC | Prefer `ticket_platform_company_metrics_v1` / v1 tickets metrics — **not** in-memory support provider | `tickets.view` | Company | RPC/v1 verified as contracts | On query |

**Perf note:** Home loads up to **500** customers/bookings/invoices client-side; bookings are **oldest-first**, so busy tenants lose current appointments from KPIs/activity.

**Architecture note:** Prefer `ExecutiveAnalyticsDataLoader` / platform metric RPCs / v1 metrics for money and ops. Treat dashboard-engine domain providers as home-ready only after production ports are confirmed.

---

## 10. Existing Dashboard Audit (`home-page.tsx`)

**Detailed metric forensic audit:** [READ-ONLY dashboard metrics audit](f605d503-02f0-4c01-b572-685db5f14470).

**Files:**

- `artifacts/login-app/src/pages/dashboard/home-page.tsx`  
- `artifacts/login-app/src/lib/dashboard/executive-metrics.ts`  
- Executive KPI/chart components under `components/dashboard/executive/`  
- Stronger off-page source (unused by home): `ExecutiveAnalyticsDataLoader` / `RevenueReportService`  
- Banners: trial + subscription payment + optional SaaS payment panel  

### 10.1 Widget catalog + guidance

| Widget | Gate | Verdict | Guidance |
|---|---|---|---|
| Query error banner | any query error | OK | **Retain** |
| Subscription payment banner | company/billing perms | OK | **Retain** |
| Trial banner | same; can overlap payment notice | Partial | **Redesign** |
| Executive hero | always | Branch label cosmetic; primary CTA weakly gated | **Redesign** |
| KPI revenue | `reports.view` \| `invoices.view` | **Broken** — filters `Paid` vs schema `paid` | **Hide** until payments/`paid` |
| KPI bookings MTD | `bookings.view` | Clear formula; **500-row oldest-first bias** | **Redesign** |
| KPI new customers | `customers.view` | Clear (capped 500 newest) | **Retain** (prefer SQL count) |
| KPI outstanding | `invoices.view` | **Broken** — `Unpaid`/`Overdue` → `issued` | **Hide** |
| KPI conversion | `bookings.view` | Misleading status collapse | **Hide** (use lead conversion) |
| KPI utilization | `bookings.view` | Not capacity; wrong “vs last month” caption | **Remove** |
| Charts revenue / collections | invoices view | Same status bug → empty/zeros | **Hide** |
| Charts bookings / customer growth | bookings/customers | Growth is window-local, not full base | **Redesign** |
| Today’s bookings | `operations.read` | Clear | **Retain** |
| Pending approvals | `operations.read` | Badge caps at 5 vs hero full count | **Redesign** |
| Waiting customers | `operations.read` | Duplicate of pending-today | **Remove** |
| Missed | `operations.read` | Mixes no_show/cancelled/archived | **Redesign** (split no-show) |
| AI insight card | `operations.read` | Heuristic; duplicates hero | **Remove** duplicate |
| Quick actions | create `Can`s; Ask AI ungated | Ask AI should need `ai_chat.view` | **Redesign** |
| Recent activity | **no per-type permission** | Only customer\|booking\|invoice; “Google/OpenAI” only if that text is a **name** | **Hide** until scoped |
| Empty page | no view perms | OK | **Retain** |

**Zero handling:** KPI `0` still renders; `comparePeriods(0,0)` shows green up + `0%`. Charts empty only when all points are zero.

### 10.2 Confirmed issues

| Finding | Severity |
|---|---|
| Invoice Title Case status filters vs lowercase DB (mig 158) | **Critical** — money KPIs always zero |
| Home ignores payments-based loader / `RevenueReportService` | High |
| Activity feed not permission-scoped; `useCustomers` enabled for all signed-in users | High (RLS owner-row exception) |
| Bookings: 500 rows `start_at` ascending → newest drop off | High |
| `operations.read` enables bookings hook but scheduling RLS needs `bookings.view` | Medium |
| Branch label does not filter KPIs | Medium |
| Hero can navigate to ops without ops permission | Medium |
| dashboard-engine AI/automation/knowledge/channels/support: in-memory port only found | Not home-ready until Supabase port verified |

### 10.3 Prefer these verified sources for redesign

| Metric | Source |
|---|---|
| Collected this month | `customer_payments` completed (`RevenueReportService` / analytics loader) |
| Outstanding balance | `invoices.total_cents - paid_cents` (customer invoices; exclude paid/cancelled/refunded) |
| Bookings today / no-shows | `scheduling_bookings` + `appointment_platform_company_metrics_v1` |
| New customers | `customers.created_at` SQL count |
| Lead conversion | loader / `lead_platform_company_metrics_v1` |
| Open tickets | `ticket_platform_company_metrics_v1` |
| Refunds today | `financial_refunds` completed |

---

## 11. Permission-Aware Dashboard Architecture Proposal

### 11.1 Principles

1. Widget registry keyed by `{ id, requiredPermissions[], requiredCommercialFeatures[], requiredActions[], dataLoader }`.  
2. Render only if **all** gates pass (Super Admin optional bypass for platform widgets only).  
3. Data loaders call **tenant-scoped aggregation APIs** that re-check the same permissions.  
4. Personas are **emergent** from permission sets, not hardcoded role strings.  
5. Empty states: hide zero-noise KPIs; show setup CTAs only if user has manage/create.  
6. i18n: AR RTL / EN LTR using existing i18n + date-fns locale patterns already on home.  
7. Design system: reuse `DashboardCard`, KPI card, charts, `Can` guard.

### 11.2 Suggested layers

```
AuthContext (permissions, roles, company)
        ↓
DashboardGate (RBAC + commercial + platform AI flags)
        ↓
WidgetRegistry.filter(gates)
        ↓
DashboardAggregationAPI (per widget family, company_id scoped)
        ↓
Widget components (KPI / queue / health / activity / quick actions)
```

### 11.3 Are existing APIs / libraries enough?

| Need | Sufficient now? |
|---|---|
| Home money KPIs (current formulas) | **No** — Title Case status bug |
| Collected / outstanding (loader / RevenueReportService) | **Yes** — verified formulas |
| Appointments / no-shows (RPC / v1 / loader) | **Yes** |
| Lead conversion / ticket open counts (platform RPCs / v1) | **Yes** as contracts |
| Permission-filtered executive snapshot | **Partial** — UI path exists; some engine ports **Not Verified** for production |
| Omnichannel / handoff counters | **Partial** — v1 handoff metrics; assigned-only care |
| AI / automation / knowledge / channels engine metrics | **Not Verified** for production ports |
| Channel health | Partial via outbound-health endpoints |
| Permission-scoped activity feed | **Missing** on home |
| Dedicated HTTP `/dashboard/summary` | **Not mounted** |

**Recommendation (revised):** For home redesign, **stop using** `executive-metrics.ts` money/outstanding/conversion/utilization formulas. Wire verified loader/RPC/v1 sources; fix list caps; scope activity by permission. Only reuse dashboard-engine providers after production ports are confirmed. Do **not** implement in this audit phase.

---

## 12. Recommended Dashboard Widget Catalog

| Widget ID | Title | Permissions | Commercial | Data | Personas |
|---|---|---|---|---|---|
| `kpi.collected_mtd` | Collected MTD | `invoices.view` or `reports.view` | `finance` / `basic_reports` | `customer_payments` completed (loader) — **not** home `Paid` filter | Admin, Finance |
| `kpi.outstanding` | Outstanding balance | `invoices.view` | `finance` | `total_cents - paid_cents` (loader) | Finance |
| `kpi.new_customers` | New customers MTD | `customers.view` | — | SQL count `created_at` | Admin, Sales, Support |
| `ops.today_bookings` | Today’s appointments | `operations.read` or `bookings.view` | `bookings`/`operations` | scheduling RPC / loader | Booking, Admin |
| `ops.no_shows` | No-shows | `bookings.view` / `operations.read` | `bookings` | real `no_show` status | Booking |
| `ops.pending_bookings` | Pending approvals | `operations.read` | `operations` | mapped Pending | Booking |
| `sales.lead_conversion` | Lead conversion | `leads.view` | `leads` | `lead_platform_company_metrics_v1` | Sales |
| `inbox.unread` | Unread conversations | `ai.conversations.view` or `view_assigned` | `omnichannel` | handoff/conversation aggregates | Inbox agent, Admin |
| `inbox.unassigned` | Unassigned (admin only) | `handoff.manage` or `users.view` | `omnichannel` | v1 handoff metrics | Admin |
| `inbox.channel_health` | Channel status | `channels.view` | — | outbound-health | Admin, Inbox |
| `sales.open_leads` | Open leads | `leads.view` | `leads` | v1 leads metrics | Sales |
| `tickets.open` | Open tickets | `tickets.view` | `ticketing` | `ticket_platform_company_metrics_v1` | Support |
| `products.active` | Active products | `products.view` | `opportunities` | products count only | Product |
| `ai.usage` | AI usage MTD | `ai.costs.view` | `advanced_reports` | ai-usage APIs — engine port **Not Verified** | Admin, AI mgr |
| `activity.business` | Recent business activity | per-type `.view` | — | scoped customer/booking/invoice creates only | All |
| `actions.quick` | Quick actions | matching `*.create`; Ask AI → `ai_chat.view` | matching features | modals / deep links | All with creates |
| `billing.notice` | Trial/payment | company/billing perms | — | subscription | Admin |

---

## 13. Missing Capabilities and Technical Risks

### Confirmed

1. FE catalog gaps / SQL-only codes for campaigns, SMS, product demos (and others) — role UI grouping broken; codes may still exist in SQL.  
2. **Handoff agent vs omnichannel route:** template has `view_assigned`, route requires `ai.conversations.view`.  
3. FE `hasPermission` exact-match vs SQL alias resolution mismatch (`users.create`, `whatsapp.run`, …).  
4. Application-layer `permissionCodes()` can return `["*"]` when any of several broad codes (incl. `notification.read` granted to all company roles) — client validator bypass risk (not the route gate).  
5. `billing.pay` referenced in FE helpers but **never inserted** as a permission row.  
6. `company.view` missing from default templates (Company Admin uses settings OR fallback).  
7. `load_user_auth_context` does not company-filter roles; API `user_has_permission` does.  
8. **Home money KPIs broken** — Title Case invoice statuses vs lowercase schema (mig 158).  
9. Home ignores verified `customer_payments` / open-balance loader formulas.  
10. Bookings/activity sample bias: 500 rows oldest-first.  
11. Activity feed lacks per-type permission scoping; customers hook always enabled.  
12. Dual conversation permission namespaces (`conversation.*` vs `ai.conversations.*`).  
13. No product inventory subsystem found.  
14. Home AI Insight is heuristic / duplicated.  
15. Commercial entitlements can hide modules even when RBAC grants exist (and vice versa).  
16. `/api/ready` can report embedding/notification workers healthy without those processes running.  
17. Embedding worker is a separate `platform-worker` process.  
18. Workers often have **send disabled** by default — do not imply outbound delivery from “worker on”.  
19. v1 `*.read` vs FE `*.view` mapping required.  
20. Universal Operations analytics **hardcoded mocks**.  
21. Ops calendar/kanban/timeline placeholders; several redirect-only / unmounted routes.  
22. dashboard-engine AI/automation/knowledge/channels/support production ports **Not Verified**.

### Potential risks (Not fully verified in this pass)

1. Over-fetch when view permission false but hooks still enabled.  
2. Misleading “conversion” KPI vs CRM conversion.  
3. Historical tenant isolation audit may be stale vs current RLS.  
4. Custom roles may grant incompatible combinations (e.g. invoice KPI without finance entitlement).  
5. Evolution/Meta provider dual-stack health may confuse channel widgets if not labeled.  
6. Whether executive application-layer ports return complete production data for all engine providers.  
7. Index/comment mismatches (template sync submit behavior; WhatsApp idle warning cancelled vs documented).

### Should not expose on dashboard yet

- Raw webhook/integration provider logs as “business activity”.  
- Platform AI kill-switch internals for non–super-admin.  
- Cross-tenant anything.  
- Campaigns/SMS/product-demo widgets until FE catalog grouping is fixed (SQL codes already exist).  
- Omnichannel “full inbox” widgets for users who only have `view_assigned`.  
- Universal Operations analytics mock KPIs.  
- Placeholder ops calendar/kanban/timeline as if they were live boards.

---

## 14. Open Questions & Items Requiring Verification

1. Live production role rows / custom role distribution per tenant.  
2. Exact conversation/message table names and unread computation used by omni console.  
3. Whether home should **merge into** / **compose** `/dashboard/executive` (engine-backed) vs stay a lighter attention board.  
4. Whether to add SQL-only codes (`campaigns.*`, `sms.*`, `product_demos.*`, …) to the English FE catalog / groups.  
4b. Whether omnichannel route should accept `ai.conversations.view_assigned` (handoff-agent unblock).  
5. ~~Whether home invoice revenue status filters work~~ → **Confirmed broken** (Title Case vs lowercase). Prefer payments loader.  
6. Mobile app dashboard parity (out of primary web home scope).  
7. Whether branch scoping should filter KPIs (today: label only).  
8. Production adapters for all dashboard-engine providers (currently in-memory for several).  
9. Mapping strategy between v1 `*.read` and FE `*.view`.  
10. Realtime for inbox counters (reuse executive realtime hooks?).  
11. Arabic copy keys for new widgets.  
12. Whether `dashboard.view` should gate home or stay executive-only.  
13. Whether Reports Center still shares the same Title Case invoice bug (audit notes same pattern).

---

## Appendix A – Key source paths

| Concern | Path |
|---|---|
| Route registry | `artifacts/login-app/src/config/dashboard-route-registry.ts` |
| Home dashboard | `artifacts/login-app/src/pages/dashboard/home-page.tsx` |
| Home metrics helpers | `artifacts/login-app/src/lib/dashboard/executive-metrics.ts` |
| Executive dashboard UI | `artifacts/login-app/src/components/executive-dashboard/executive-dashboard.tsx` |
| Executive snapshot hook | `artifacts/login-app/src/lib/dashboard/hooks/use-dashboard-snapshot.ts` |
| Application-layer fetch | `artifacts/login-app/src/lib/application-layer/fetch-executive-dashboard.ts` |
| Dashboard engine | `lib/dashboard-engine/` (permission service + CRM/support/AI/automation/knowledge/channels providers) |
| RBAC hooks | `artifacts/login-app/src/hooks/use-rbac.ts` |
| Omnichannel perms | `artifacts/login-app/src/lib/omnichannel/permissions.ts` |
| Conversation perm constants | `lib/ai-conversation/src/constants.ts` |
| Permission catalog extract | `.tmp-audit/permission-codes.json` (from catalog) |
| RBAC SQL foundation | `supabase/migrations/004_rbac.sql` |
| Role templates | `119_company_role_provisioning.sql`, `123_enterprise_tenant_provisioning.sql`, `334_human_handoff_agent_role_template.sql`, `372_phase6d_conversation_visibility_permission_packing.sql` |
| API index | `artifacts/api-server/src/routes/index.ts` |
| API app mount | `artifacts/api-server/src/app.ts` |
| Workers | `artifacts/api-server/src/services/*worker*.ts`; embedding: `artifacts/platform-worker/` |
| v1 metrics | `artifacts/api-server/src/routes/v1/resources.ts` |

## Appendix B – Extract artifacts (local audit helpers)

- `.tmp-audit/permission-codes.json`  
- `.tmp-audit/dashboard-routes.json`  
- `.tmp-audit/audit-summary.json`  
- `.tmp-audit/api-index.json`  
- `.tmp-audit/home-permissions.json`  

These are analysis aids only; they are not product documentation of record beyond this audit.
