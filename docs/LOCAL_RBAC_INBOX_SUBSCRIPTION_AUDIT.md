# LOCAL RBAC / Inbox / Subscription Audit

**Scope:** Local only (`127.0.0.1:5180` FE, `:3001` API, `:54322` DB)  
**Branch:** `release/prod-baseline-c2245-2026-12-18` @ `a07e0cb5`  
**Date:** 2026-12-18  
**Constraint:** No Production / Contabo deploy / merge / real outbound messaging.

---

## 1. Summary before changes

| Area | Finding |
|---|---|
| Authoritative chat visibility | DB RLS `conversation_visible_to_caller` + `@workspace/ai-conversation` service layer use `ai.conversations.view` vs `ai.conversations.view_assigned` |
| Omnichannel FE gate (bug) | `canViewAllOmnichannelConversations` used `handoff.manage` **or** `users.view`, **not** `ai.conversations.view` |
| Omnichannel console gate (bug) | `canViewOmnichannelConsole` required `ai.conversations.view` only → agents with **only** `view_assigned` could not open Unified Inbox |
| Double-filter (bug) | FE forced `assignedUserId = self` for non–View-All, which **AND**ed with service OR visibility and hid manager department queues |
| Dashboard home inbox | Mostly correct codes, but JS re-filtered `assigned_user_id = self` (over-restrictive for managers) |
| Dual permission catalogs | Both `conversation.*` and `ai.conversations.*` exist; **read visibility authority is `ai.conversations.*`** |
| Subscription after grace | Grace itself does **not** lock. When lifecycle runs after `grace_period_ends_at`: subscription → `expired`, then `sync_company_subscription_denormalized` sets `companies.status = Suspended` (**all** expired rows, paid or not). Lock is Suspended-driven (RLS + features + FE). **Worker/cron is optional** — if it never runs, grace can linger with full access + banner only. |
| Local demo users | No Employee A/B with `view_assigned` + distinct assigned chats seeded under Gamma |

---

## 2. Permission codes present (Local DB)

### Authoritative for conversation **read** visibility
- `ai.conversations.view` — company-wide View All  
- `ai.conversations.view_assigned` — self / own-dept unassigned / managed departments (Phase 6D)  
- `ai.conversations.reply`  
- `ai.conversations.takeover`  
- `ai.conversations.release`

### Legacy / action catalog (still in DB; used for some lifecycle actions / feature maps)
- `conversation.view`, `conversation.assign`, `conversation.reassign`, `conversation.reply`, `conversation.close`, `conversation.reopen`, …  
- `handoff.*` (manage/view/assign/transfer/…)

**Decision (no new codes):** Keep dual catalogs; do **not** invent parallel codes. Align FE gates to `ai.conversations.*` for visibility. Treating `users.view` / `handoff.manage` as View All was incorrect.

### Template packing (migration 372)
| Role template | View All | View Assigned |
|---|---|---|
| `admin` | yes | (may also have) |
| `manager` | **no** | yes |
| `human_handoff_agent` | **no** | yes |

---

## 3. Expected vs actual behavior by actor

| Actor | Expected | Actual (code + Local evidence) |
|---|---|---|
| Employee / Agent (`view_assigned` only) | Only own assigned (+ Phase 6D dept rules); empty state if none | **Service + RLS enforce.** FE now allows console with `view_assigned`. Empty copy updated (AR/EN/DE). |
| Manager (`view_assigned`) | Assigned + managed dept / dept unassigned queue — **not** company-wide unread unless View All | Matches RLS/service. FE no longer force-filters to self only. |
| Company Admin (`view`) | All company conversations | Admin packs `ai.conversations.view`. Local RLS probe: Gamma admin sees company conversation. |
| User without chat perms | No rows / no widgets | Local: `demo-sales@` → RLS count **0**. Home widgets require view/view_assigned. |
| Platform Super Admin | Bypass tenant Suspend lock; must keep tenant isolation | `company_workspace_unlocked` + access block skip Super Admin. Cross-company still gated by company context / RLS. |
| Cross-tenant API | Company A cannot read Company B | Local RLS probe: Gamma user querying Delta company → **0** rows |

---

## 4. Gaps found (conversations / data exposure)

1. **FE View All proxy via `users.view` / `handoff.manage`** — could open “full inbox” UI mode for non–View-All roles (list still constrained by service/RLS, but wrong queue defaults / forceAssignedUserId interactions). **Fixed.**  
2. **Agents blocked from console** without `ai.conversations.view`. **Fixed** (permissions + route registry).  
3. **forceAssignedUserId + ownership FE filter** broke manager Phase 6D visibility. **Fixed.**  
4. **Misleading empty-state hint** (“open Inbox to see all open conversations”) for Mine queue. **Fixed** (AR/EN/DE).  
5. **Dual `conversation.*` vs `ai.conversations.*`** — risk of Custom Roles granting only legacy `conversation.view` while service checks `ai.conversations.view`. **Documented as residual risk** (no remapping without product decision).  
6. **Home dashboard previously JS-filtered to self** for assigned-only — over-restrictive for managers. **Fixed** to trust RLS.  
7. **Route `/dashboard/omnichannel` still required only `ai.conversations.view`** after FE console gate was widened — agents with `view_assigned` alone stayed locked out of nav/route. **Fixed** in `isDashboardRoutePermitted` (view **or** view_assigned). Confirmed by [LOCAL Unified Inbox RBAC audit](0badb87d-e810-4f44-a8b2-439b09935b05).  
8. **WRITE hole:** `conversations_update` / `conversation_messages_insert` used company-wide `ai.conversations.reply` without `conversation_visible_to_caller` — assignee could mutate/reply on hidden threads by id. **Fixed** Local via migration `517` (applied on `:54322`).  
9. **`confirm_conversation_message_outbound`** lacked visibility check for authenticated callers. **Fixed** in `517`.  
10. **Realtime leak:** `/realtime/stream` delivered full company `conversations` / `conversation_messages` payloads after membership-only check. **Fixed** in API: filter via `can_read_conversation` under subscriber JWT context.  
11. **Catalog copy** for `view_assigned` said “self only” while RLS includes dept unassigned + managed departments. **Fixed** AR/EN/DE.  
12. **Sidebar conversation unread badge** — not present (customers/bookings/invoices only). **No leak** (noted by audit).

---

## 5. Test results — Employee / Manager / Admin / Super Admin

| Case | Result | Evidence |
|---|---|---|
| Company Admin (Gamma) sees company conversations | **Passed** | RLS probe: `demo-gamma-admin` visible `n=1` |
| User without chat perms sees none | **Passed** | RLS probe: `demo-sales` visible `n=0` |
| Cross-tenant conversation SELECT | **Passed** | Gamma user → Delta company `n=0` |
| ConversationService visibility / assign / takeover unit tests | **Passed** | `pnpm --dir lib/ai-conversation test` → **64 pass / 0 fail** (includes visibility + assign denied without takeover) |
| Employee A vs Employee B isolation (login + assigned chats) | **Not Tested / Blocked** | No Local Gamma/Beta agents with `view_assigned` + two distinct assignees; `demo-employee` has **no** chat view codes |
| Manager department-queue UI E2E | **Not Tested** | Needs managed department + unassigned conversation fixtures |
| Super Admin + Suspended tenant company | **Passed (code)** | `resolveTenantCompanyAccessBlock` returns null for Super Admin; `company_workspace_unlocked` true for Super Admin |
| Custom Role with only `conversation.view` (legacy) | **Not Tested** | Residual dual-catalog risk |

---

## 6. Custom Roles

- Migration 372 explicitly **does not** rewrite CUSTOM roles (`template_key IS NULL`).  
- Visibility runtime uses **permission codes**, not role names — Custom Roles work if they grant `ai.conversations.view` / `view_assigned`.  
- Risk: Custom Role with only legacy `conversation.view` may not open service-layer reads. **Business decision:** map/alias or migrate grants (not done Local without approval).

---

## 7. Tenant isolation

| Check | Result |
|---|---|
| RLS on `conversations` | Present (`conversations_select` + Suspended restrictive lock) |
| Cross-company SELECT under authenticated JWT | **0** rows (Local probe) |
| Contabo data path | Sets `authenticated` + JWT claims; RLS applies when not service_role |
| FE companyId from profile | Used in list filters; service `assertCompanyAccess` |

---

## 8. Subscription lifecycle (current)

**Storage**
- `company_subscriptions`: `status`, `grace_period_ends_at`, `current_period_end`, `trial_ends_at`, `next_renewal_at`  
- `companies`: denormalized `status` (`Active` / `Trial` / `Suspended`), `subscription_status`, `subscription_expires_at`

**Statuses observed in Local**
- Subscription rows: `active`, `trialing`, `expired` (also code supports `past_due`, `grace_period`, `canceled`)  
- Company rows: `Active`, `Trial`, `Suspended`

**Automation**
- `run_subscription_lifecycle_enforcement_v1` orchestrates: trial expiry → active period due → past_due→grace → **grace→expired**  
- Invoked by optional API worker (`BILLING_LIFECYCLE_WORKER_ENABLED=true`, plus `BILLING_LIFECYCLE_WORKER_CONFIRMED=true` in production) or `POST /api/internal/billing/lifecycle-enforce`. **No `pg_cron` schedule in this repo.**  
- Local `.env.localstack` currently has `BILLING_LIFECYCLE_WORKER_ENABLED=false` (and `CONFIRMED=false`).  
- Grace end (`enforce_grace_period_expirations_v1`): set subscription `expired`; deactivate **trial** grants; then `sync_company_subscription_denormalized`  
- **`sync_company_subscription_denormalized` (migration 270):** `when v_sub.status = 'expired' then companies.status = 'Suspended'` for **all** companies (paid or never-paid)  
- Migration 387 additionally calls `suspend_billing_subscription` (writes `suspension_reason`) only for never-activated companies — it does **not** mean paid tenants skip Suspended

**UI notices**
- Soft banners for `past_due` / `grace_period` / `expired` while company still usable (`blocksWorkspace: false`)  
- Hard lock when `companies.status === Suspended` (`CompanyAccessLockScreen` + RLS `company_workspace_unlocked` + Express `COMPANY_SUSPENDED`)

**Local fixtures**
- DEMO Delta: `subscription_status=expired`, `companies.status=Suspended`  
- DEMO Epsilon: Suspended with `subscription_status=active` (manual / admin suspend path)  
- DEMO Gamma/Beta: Active/active

**Correction note:** Deep-dive by [Audit subscription grace enforcement](05c35b1b-dbb4-48e0-8feb-3560df994a26) corrected an earlier draft claim that previously paid tenants might remain non-Suspended after `expired`. Sync maps every `expired` → `Suspended`.

---

## 9. After Grace Period without payment — is the system stopped?

**Answer (proven):**

1. **During Grace / past_due:** workspace stays **open**; UI soft payment banner only.  
2. **When lifecycle runs after `grace_period_ends_at`:** subscription → `expired` → sync sets **`companies.status = Suspended`** (paid and unpaid).  
3. **Hard lock gates on Suspended:** FE lock screen, restrictive RLS (`392`), `is_feature_enabled` deny-all (`392`), Express `requireCompanyScope` → `403 COMPANY_SUSPENDED`. Billing recovery stays allowlisted.  
4. **If the lifecycle worker/HTTP cron never runs:** grace can linger indefinitely with full access + banner — **no automatic Suspend**.  
5. **Super Admin** on the platform host is not locked by tenant Suspend; the company’s own hostname may still be `unavailable`.  
6. Between period end and the next job, only a partial feature fail-close may apply for lapsed `active` + trial/package grants; table RLS stays open until Suspended.

**Business decisions still open:** confirm production scheduler is on; confirm grace should keep paid features until `grace_period_ends_at`; confirm paid-recovery / restore rules for `expired`+`Suspended`.

---

## 10. What remains available after subscription end / Suspended

| Surface | Suspended company (tenant user) | Grace / past_due (not yet Suspended) |
|---|---|---|
| Dashboard / CRM / Inbox | **Blocked** (lock screen + RLS) | Open + soft payment banner |
| Login / logout | Allowed | Allowed |
| Billing / pay recovery | Allowlisted paths (by design of 392) | Pay CTA for admins |
| Super Admin platform | Allowed | Allowed |
| Data deletion | **Not** performed on expiry | — |

---

## 11. Changes implemented (Local)

| File | Change |
|---|---|
| `artifacts/login-app/src/lib/omnichannel/permissions.ts` | View All = `ai.conversations.view`; console open = view **or** view_assigned; added `canReadAnyOmnichannelConversations` |
| `artifacts/login-app/src/hooks/omnichannel/use-omnichannel-console.ts` | Removed `forceAssignedUserId` + FE ownership re-filter (trust ConversationService visibility) |
| `artifacts/login-app/src/config/dashboard-route-registry.ts` | Omnichannel route: `view` **or** `view_assigned` |
| `artifacts/login-app/src/lib/omnichannel/omnichannel.test.ts` | Expectations aligned to permission-code authority |
| `artifacts/login-app/src/lib/platform/company-route-access.test.ts` | Route opens for `view_assigned` alone |
| `artifacts/login-app/src/lib/dashboard/home/use-home-dashboard-summary.ts` | Inbox counts trust RLS; no JS self-only filter; zero out when no chat read perms |
| `artifacts/api-server/src/routes/contabo-realtime.ts` | Filter conversation/message SSE by `can_read_conversation` |
| `locales/en|ar|de/common.json` | Mine-queue empty copy: no invitation to open all chats |
| `locales/en|ar|de/permission-catalog.json` | `view_assigned` description matches Phase 6D (self + dept queue + managed) |
| `supabase/migrations/517_conversation_write_visibility_rls.sql` | Scope UPDATE/INSERT + confirm RPC to visibility |

No Production data changes. No Contabo deploy/merge.

---

## 12. Migrations

| Migration | Local apply | Notes |
|---|---|---|
| `517_conversation_write_visibility_rls.sql` | **Applied** on `127.0.0.1:54322` via docker `psql` | Reversible by restoring policies from `113`/`346` + function from `338`; **do not** apply to Production from this task |
| Existing refs | already present | `357`, `371`, `372` (visibility), `273`/`313`/`387` (lifecycle), `392` (Suspended hard lock) |

---

## 13. Test numbers

| Suite / probe | Result |
|---|---|
| `lib/ai-conversation` tests | **64 passed / 0 failed** |
| Omnichannel + route unit (`omnichannel.test.ts` + `company-route-access.test.ts`) | **36 passed / 0 failed** |
| Local RLS conversation probe (Gamma admin / sales / cross-tenant) | Admin 1 / Sales 0 / Cross 0 |
| Local write-visibility probe (`lib/db/scripts/write-visibility-probe.mjs`) | admin read ✓; sales read ✗; sales UPDATE 0 rows; sales INSERT blocked; confirm RPC has `can_read_conversation` |
| Local subscription status inventory | active×4, expired×1, trialing×1 subscription rows |
| Interactive Employee A/B browser login | **Not Tested** (no seeded agents) |
| Realtime stream E2E (two agents, same company) | **Not Tested** (code filter added; no dual-agent SSE fixture) |
| Grace-period clock advance E2E | **Not Tested** (would mutate Local clocks; inventory + code review used instead) |

---

## 14. Passed / Failed / Blocked / Not Tested matrix

| ID | Scenario | Status |
|---|---|---|
| I1 | View All admin lists company chats (RLS) | **Passed** |
| I2 | No chat permission → 0 rows (RLS) | **Passed** |
| I3 | Cross-tenant conversation read | **Passed** |
| I4 | Service layer View Assigned / takeover deny | **Passed** |
| I5 | FE View All aligned to `ai.conversations.view` | **Passed** (code fix) |
| I6 | FE console + **route** allow `view_assigned` | **Passed** (code + unit) |
| I10 | Sales cannot UPDATE hidden conversation (RLS after 517) | **Passed** (Local probe: 0 rows) |
| I11 | Sales cannot INSERT message on hidden conversation | **Passed** (Local probe blocked) |
| I12 | Confirm outbound RPC includes visibility guard | **Passed** (function def + migration) |
| I13 | Realtime filters conversation payloads by visibility | **Passed (code)**; dual-agent SSE E2E **Not Tested** |
| I7 | Employee A/B mutual isolation (browser) | **Not Tested** |
| I8 | Manager managed-dept unassigned queue E2E | **Not Tested** |
| I9 | Custom Role legacy `conversation.view` only | **Not Tested** |
| S1 | Suspended company hard-locks tenant | **Passed** (code + Delta fixture Suspended+expired) |
| S2 | Soft unpaid/grace banners do not hard-lock | **Passed** (unit + notice model) |
| S3 | Grace→expired → company Suspended (incl. previously paid) | **Passed (code)** via `sync_company_subscription_denormalized` when `status=expired`; 387 only adds never-paid `suspension_reason` |
| S4 | Super Admin bypass Suspend lock | **Passed** (code) |
| S5 | Lifecycle worker actually running in Local stack | **Not Tested** — worker is **opt-in** (`BILLING_LIFECYCLE_WORKER_ENABLED`); no pg_cron in repo |

---

## 15. Risks / business decisions

1. **Lifecycle worker is optional.** Without `BILLING_LIFECYCLE_WORKER_ENABLED` (+ production confirm flag) or internal lifecycle HTTP, grace never becomes `expired`/`Suspended` and access continues with a banner only. Confirm what production actually schedules.  
2. **Grace is open by design** until `grace_period_ends_at` + a successful enforcement pass. Confirm product intent.  
3. **Every `expired` sync Suspends the company** (paid and unpaid). 387 only adds a reason for never-paid. Confirm restore/pay-recovery rules stay correct for paid tenants.  
4. **Dual permission catalogs:** decide whether to alias `conversation.view` → `ai.conversations.view` for Custom Roles.  
5. **Seed Local agents** with `view_assigned` + assigned conversations for Employee A/B matrix.  
6. Do **not** treat TypeScript/build success as functional proof — this report separates code-proven vs Not Tested.  
7. Do **not** treat frontend `isFeatureEnabledPure` as the Suspended lock; runtime SQL after migration `392` is authoritative.  
8. **Handoff Integration API** (`HandoffCommandService.assignConversation`) still gates on `handoff.assign` + company id, not `conversation_visible_to_caller` — residual for handoff-scoped callers (documented by Unified Inbox audit; not changed here to avoid breaking handoff queues without a product decision).  
9. **Migration 517** is Local-applied only; Production/Contabo must not receive it from this task.

---

## Module permission sketch (part 3 — high level)

| Module | View (typical) | Create / mutate (typical) | FE gate | BE gate |
|---|---|---|---|---|
| Customers | `customers.view` | `customers.create` / update / delete | Sidebar + pages | RLS / API |
| Unified Inbox | `ai.conversations.view` / `view_assigned` | reply/takeover/release + `conversation.*` actions | Fixed this task | Service + RLS |
| Tickets | `tickets.view` (family) | create/update | Sidebar | API/RLS |
| Leads / Opportunities / Products / Sales Orders | module `*.view` / `*.create` | matching mutate codes | Sidebar + commercial entitlement | API |
| Bookings | scheduling permissions | create/update | Sidebar badges | API |
| Invoices | financial view/create | billing perms | Sidebar | API |
| Campaigns / AI / Reports / Integrations | feature + permission | manage codes | Commercial + RBAC | `is_feature_enabled` + RBAC |
| Company / Users / Billing | `company.*` / `users.*` / billing | admin packs | Workspace | RPCs |

Full exhaustive code inventory of every module code is large; authoritative catalogs live in `public.permissions` + role templates. This audit prioritized Inbox visibility + subscription enforcement as requested.

---

**Final confirmation:** Work remained Local-only. No Production/Contabo deploy/merge. No real WhatsApp/email sends. Inbox FE/route/RBAC aligned to `ai.conversations.*`; Local migration `517` closes write-by-id holes; realtime stream filters conversation tables by `can_read_conversation`. Subscription hard-stop after grace is **Suspended-driven**: lifecycle must run to flip `expired` → sync Suspends the company; Local worker flags are currently **off**. Follow-up incorporated findings from [LOCAL Unified Inbox RBAC audit](0badb87d-e810-4f44-a8b2-439b09935b05).
