# ValueOR reconcile final report — 2026-12-18 (post-deploy)

PR: https://github.com/oabdelaziz011/ai-crm/pull/108  
Branch: `release/prod-hotfix-reconcile-2026-12-18`  
**Deployed release SHA:** `c2245db2541b258f5931add0f75fb71275169455`  
Dirty local tree `feat/evolution-manage-rbac`: **untouched**

---

## Deployed release

| Item | Value |
|---|---|
| API | `/opt/valueor-releases/c2245db2541b258f-fp-reconcile1` |
| FE | `/opt/valueor-frontend-releases/c2245db2541b258f-fp-reconcile1` → `/var/www/valueor` |
| `version.json` | `sha` / `commit` / `release_id` = full `c2245db2541b258f5931add0f75fb71275169455` |
| `RELEASE_SOURCE.json` | `overlay: scoped`, `base_release: 3e08f82dfd017481-fp-wa-remind-enable1` |
| Previous API (rollback) | `/opt/valueor-releases/3e08f82dfd017481-fp-wa-remind-enable1` |
| Previous FE | `/var/www/valueor.previous` → `…-fp-wa-remind-enable1` |
| API health | `{"status":"ok"}` HTTP 200 |
| Apex | HTTP 200 |

### Hotfix during deploy
Main-based overlay replaced `routes/index.ts` and briefly dropped Contabo first-party mounts. Restored mounts from `remind-enable1`, rebuilt API, restarted. Auth then returned `{"error":"invalid_credentials"}`. `deploy/vps/scoped-reconcile-rc-deploy.sh` now preserves first-party mounts when the overlay would drop them.

---

## Migration status

| Migration | Status |
|---|---|
| `516_website_public_products_studio_order` | **Applied** (`CREATE FUNCTION` + version `516` recorded) |
| Function comment | Studio-selected ids keep Studio order; else name, id |
| Tip before apply | `512` — **513–515 not applied** (not required for this RC product path) |
| Sample RPC | `website_public_products('valueor')` returns JSON array (length 0 on that slug / sections) |

---

## Test results

| Area | Result | Evidence |
|---|---|---|
| FE bake markers | Pass | product detail, reminders, diagnose hints, `api.valueor.org`, full SHA |
| API bake markers | Pass | reminders, diagnose, `BP_PERMISSION_DENIED`, first-party (after restore) |
| Auth | **Verified** | `POST /api/first-party/login` → `401` `{"error":"invalid_credentials"}` |
| Appointment reminders | **Verified mounted** | test-send / settings → `401` (auth-gated, not 404) |
| WA diagnose | **Verified mounted** | `POST …/business-profile/diagnose` → `401`, no token leak |
| Products | **Migration verified** | 516 live; FE product-detail assets present |
| Pre-deploy unit tests | Pass | BP 22/22, reminders, auth-errors, website-model/showcase |
| `APPOINTMENT_REMINDER_ALLOW_SEND` | Unchanged | still `true` (pre-existing prod setting; not modified by RC) |

---

## Classification

### Completed + deployed + verified
- Scoped RC `fp-reconcile1` at `c2245db2…`
- Full-SHA version + RELEASE_SOURCE
- Reminder routes + test-send path mounted
- First-party login invalid_credentials response
- Product detail FE + migration 516
- WA diagnose endpoint mounted
- Overlay first-party preserve guard in deploy script

### Implemented but not fully live-exercised with an owner session
- Controlled reminder test-send to a real recipient
- Authenticated Graph diagnose for company `2d27f7fb-…` (Meta #10 still expected)
- Visual Studio product order on the published site UI

### Still blocked — your action
1. **Meta #10 Business Profile** — Full control on WhatsApp + Messaging, Advanced Access, new System User token via WhatsApp Settings only. Do **not** disconnect. See `docs/WHATSAPP_BP10_META_ADMIN_GATE.md`.
2. **Optional:** Merge PR #108 after CI green.
3. **Optional:** Later apply reminder migrations 513–515 if needed (DB tip was 512 + 516).

### Not done (by design)
- Bulk merge of dirty Evolution/RBAC tree
- Cart / stock / `/products/:id`
- Official wipe-style `vps-deploy`
- WhatsApp disconnect

---

## Rollback

```bash
ln -sfn /opt/valueor-releases/3e08f82dfd017481-fp-wa-remind-enable1 /opt/valueor-current
systemctl restart valueor-api
```

FE previous already points at `remind-enable1`. Migration 516 is replace-function only; safe to leave if rolling back code.
