# Evolution WhatsApp — Install Secrets & E2E Checklist

**Updated (UTC):** 2026-12-11T23:25:00Z  
**Do not set** `EVOLUTION_WHATSAPP_ENABLED=true` until QR E2E PASSes and separate Production activation approval.

---

## Contabo current state (this pass)

| Item | Status |
|------|--------|
| Evolution image | `evoapicloud/evolution-api:v2.2.3` (registry moved from `atendai/*`) |
| Containers | **healthy** (`evolution-api` + `evolution-postgres`) |
| Bind | **`127.0.0.1:8089` only** (PASS_LOOPBACK_ONLY) |
| Loopback health | HTTP 200 welcome (`version` 2.2.3) |
| API `EVOLUTION_WHATSAPP_ENABLED` | **`false`** |
| API `EVOLUTION_API_BASE_URL` | `http://evolution.valueor.internal:8089` (hosts → 127.0.0.1; avoids VPS local-address guard) |
| API `EVOLUTION_API_KEY` / `WEBHOOK_SECRET` / `WEBHOOK_BASE_URL` | **set** (secrets not printed) |
| ValueOR API health | **200** after wiring |
| QR / real messaging E2E | **NOT done** |

---

## Secret / config names (values via secure channel only)

### Evolution host `/opt/valueor-evolution/.env`

| Name | Purpose |
|------|---------|
| `EVOLUTION_API_KEY` | Secret: Evolution API auth |
| `EVOLUTION_POSTGRES_PASSWORD` | Secret: dedicated Postgres |
| `EVOLUTION_SERVER_URL` | `http://127.0.0.1:8089` |
| `EVOLUTION_WHATSAPP_ENABLED` | Must remain `false` in stack env during install |

### ValueOR API `/opt/valueor/.env`

| Name | Purpose |
|------|---------|
| `EVOLUTION_WHATSAPP_ENABLED` | Keep `false` until E2E + approval |
| `EVOLUTION_API_BASE_URL` | `http://evolution.valueor.internal:8089` (+ `/etc/hosts`) — **not** a literal `127.0.0.1` string |
| `EVOLUTION_API_KEY` | Same as Evolution |
| `EVOLUTION_WEBHOOK_BASE_URL` | `https://api.valueor.org` |
| `EVOLUTION_WEBHOOK_SECRET` | Shared webhook secret |

---

## Incident note (resolved)

Setting `EVOLUTION_API_BASE_URL=http://127.0.0.1:8089` crashed Production API startup (`VPS API configuration is not ready` / local address). Restored by clearing the literal loopback URL, then re-wired via `evolution.valueor.internal`. Repo also updates `vps-runtime.mjs` to allow loopback Evolution URL on selfhost for future releases.

---

## E2E gate still required (external)

1. Authorized **test WhatsApp phone** for QR pairing  
2. Explicit approval to set `EVOLUTION_WHATSAPP_ENABLED=true` for a **test company only** (or temporary pilot)  
3. Create instance → QR → inbound/outbound → echo filter → Meta isolation checks  

Until then: containers may remain running for infra readiness; **tenant Evolution features stay disabled**.

---

## Automated tests

- Evolution package unit: **27/27 PASS** (this pass)
