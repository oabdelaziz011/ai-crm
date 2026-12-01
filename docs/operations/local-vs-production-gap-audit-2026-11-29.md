# Local vs Production gap audit — 2026-11-29

Baseline Production at start of this audit: SHA `e01dece2`, migration tip `486`, `healthz`/`readyz` OK.  
Latest Production after safe follow-up ship: SHA `51bf596b` (tenant Nginx + invite/reset on company host + copy URL).  
Purpose: list what was built/verified **locally** (or in code on `main`) but is **not fully usable** on Production Contabo / customer go-live.

Legend: **YES** = usable in Prod today · **PARTIAL** = code/DB present, gated or incomplete · **NO** = not live for customers.

---

## P0 — blocks “any company can use the product like local”

| Area | On main/code? | Prod usable? | What’s missing |
|------|---------------|--------------|----------------|
| Company tenant login host `{subdomain}.valueor.org` | YES (mig 445, FE gate, admin handoff) | **NO** (was) | Public DNS `*.valueor.org`, Origin Cert covering wildcard, Nginx `*.valueor.org`, post-create redirect/toast. **Code+Nginx install fixed in this release**; **Cloudflare DNS + cert still owner-required**. |
| WhatsApp Cloud API self-serve for **any** company | YES (Embedded Signup UI/API) | **NO** | Meta Access Verification / App Review; server allowlist deny-by-default; `WHATSAPP_EMBEDDED_SIGNUP_*` / subscribe flags; CONFIG_ID + secrets; coexistence closed. |
| Delivery worker WhatsApp with order details | YES (assign + notify + idempotency) | **NO / PARTIAL** | Meta templates (e.g. `valueor_delivery_worker_dispatch`) must be **APPROVED** + bindings; last audit: only `hello_world` verified. Stage B not Prod-validated. |
| Auth invite / reset email at scale | YES (provision-user + GoTrue) | **PARTIAL / UNKNOWN** | Custom SMTP vs built-in mailer; historical rate_limit; redirect allow-list must include tenant hosts `https://*.valueor.org/**`. |
| Sales journey end-to-end on live WhatsApp | YES (tools, atomic 486, prices D1) | **PARTIAL** | Stage A manual smoke not closed; AI order collection **off by default**; COD-only; no inventory reservation. |

---

## P1 — soft-launch / pilot gaps

| Area | On main/code? | Prod usable? | What’s missing |
|------|---------------|--------------|----------------|
| Messenger / Instagram OAuth for all entitled companies | YES | **PARTIAL** | Allowlists default deny; public `*` needs App Review + explicit env flip (`meta-oauth-public-rollout.md`). |
| WhatsApp Coexistence (Option A) | YES (code) | **NO** | Feature flags false; Tech Provider; Meta history webhooks. |
| Customer order status WhatsApp templates | YES (481–483) | **PARTIAL** | Templates must be Meta-approved + company bindings. |
| Follow-up worker external send | YES | **NO** (by design) | `SALES_FOLLOW_UP_WORKER_ALLOW_SEND` kept false unless separately authorized. |
| Billing lifecycle worker | YES | **NO** | `billingLifecycle: false` on readyz until confirmed flags. |
| Online payment for sales orders | NO (COD only) | **NO** | Documented limitation F7 — not a deploy miss. |
| Inventory reserve/decrement on order | NO | **NO** | Documented limitation F8. |
| Mobile Android/iOS downloads | PARTIAL (docs) | **NO** | www page: APK not offered; App Store not live. |

---

## P2 — present on Prod SHA but easy to misread as “missing”

| Area | Notes |
|------|--------|
| AI runtime (booking / tickets / provider) | `readyz` shows services OK — not the same as full sales WA journey validated. |
| Floating AI Assist + Guide | Shipped in FE; Guide = product route knowledge, **not** omniscient system RAG. |
| Migrations 470–486 sales path | Applied on Prod tip `486`. |
| Contabo ops migration-via-deploy workflow | Restored + whitelisted in VPS guards. |
| `app.valueor.org` vs `www.valueor.org` | Both served login-app at same SHA recently; app still treated as Vercel in Nginx rules. Platform host ≠ company host. |

---

## Infra / ops items that do **not** ship with a normal code merge alone

1. Cloudflare DNS records (wildcard tenant hosts).  
2. Wildcard Origin SSL on Contabo.  
3. Supabase Auth Site URL / redirect allow-list updates.  
4. Meta dashboard: templates, App Review, Access Verification.  
5. Production env allowlists / ES secrets overlays.  
6. Enabling AI order collection per company.  
7. Enabling billing lifecycle / follow-up send workers.  
8. Custom SMTP for Auth email.

---

## What this audit is **not** saying

- It does **not** mean remediation PRs (sales F1–F13, atomic 486) failed to deploy — those are on Prod SHA + tip 486.  
- It **does** mean “worked on localhost” ≠ “customer can open `{company}.valueor.org` or connect WhatsApp without Meta/DNS gates.”

---

## Fastest safe close-out order

1. Cloudflare `*.valueor.org` + wildcard Origin Cert.  
2. Deploy release that installs Nginx wildcard + post-create company URL UX (this change set).  
3. Supabase redirect allow-list includes `https://*.valueor.org/**`.  
4. Meta templates for delivery (+ status if needed).  
5. One pilot company: tenant host login → WA connect (allowlisted) → Stage A → Stage B.  
6. Only then widen WhatsApp allowlist / OAuth `*`.
