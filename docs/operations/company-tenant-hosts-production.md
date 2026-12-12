# Company tenant hosts on Production (`{subdomain}.valueor.org`)

Company login hosts are **not** the Super Admin / platform host.

| Host | Role |
|------|------|
| `app.valueor.org` | Platform / Super Admin entry (Vercel FE today) |
| `www.valueor.org` / `valueor.org` | Marketing + Contabo SPA |
| `{subdomain}.valueor.org` | **Company tenant login / workspace** |

Local equivalent: `{subdomain}.localhost` (no DNS).

## Code already on main

- Migration `445_company_subdomains_and_platform_admin_context.sql` — allocates `companies.subdomain`
- `parseCompanyHost` / `TenantHostGate` / Super Admin handoff
- After self-serve create: redirect + toast with `https://{subdomain}.valueor.org`

## Migration

Apply `498_company_subdomains_production_safe.sql` after a backup. It adds `companies.subdomain` when missing, backfills existing companies, and does not recreate tenant rows. Keep primary-domain login on `https://valueor.org` until tenant hosts are verified.

## Production infra checklist (owner)

1. **Cloudflare DNS**  
   - Add `*.valueor.org` as CNAME (or A/AAAA) to the same Contabo origin used by `www.valueor.org`.  
   - Keep existing records for `app`, `api`, `webhook`, `www` (specific names win over the wildcard).

2. **Origin certificate**  
   - Cloudflare Origin Cert (or equivalent) must include `*.valueor.org`.  
   - Install as `/etc/nginx/ssl/origin-cert.pem` + `origin-key.pem` (repo never overwrites cert files).

3. **Nginx**  
   - `deploy/vps/nginx/valueor-frontend.conf` serves `www.valueor.org valueor.org *.valueor.org`.  
   - Full **VPS deploy** installs this file and reloads Nginx.

4. **Supabase Auth redirect allow-list**  
   - Include `https://*.valueor.org/**`, `https://valueor.org/**`, `https://www.valueor.org/**`, and `https://app.valueor.org/**` so invite/reset links can return to tenant hosts.  
   - Self-host example: `ADDITIONAL_REDIRECT_URLS` in `deploy/vps/supabase-selfhost/env.example`.  
   - API CORS accepts `https://{company-slug}.valueor.org` only when the label is a valid tenant host.  
   - Helper: `scripts/fix-auth-redirect-urls.mjs` (requires management token).  
   - App behavior: invites / employee reset emails prefer `{subdomain}.valueor.org` when the company has a subdomain; forgot-password on a tenant host stays on that host.

5. **Smoke**  
   - `https://{known-subdomain}.valueor.org/version.json` matches release SHA.  
   - Create / open company → toast shows company URL → session handoff lands on `/dashboard`.  
   - Super Admin stays on `app.valueor.org` unless using **Open company**.

## Explicit non-goals

- Do not put `app.valueor.org` on Contabo Nginx while it remains on Vercel.
- Do not use the platform host as the customer company login URL.
