# Evolution WhatsApp — Install Secrets & E2E Checklist

**Status:** Package ready under `deploy/vps/evolution/`; Contabo **not installed**; Production **disabled**  
**Do not set** `EVOLUTION_WHATSAPP_ENABLED=true` until E2E below PASSes and separate approval is given.

---

## Contabo current state (re-verified)

| Item | Status |
|------|--------|
| Evolution container | **none** |
| `EVOLUTION_WHATSAPP_ENABLED` | missing/unset |
| `EVOLUTION_API_BASE_URL` / `API_KEY` / `WEBHOOK_SECRET` | missing |
| Resources | ~5 GiB RAM free, ~71 GiB disk — adequate for cautious install |
| Recommended bind | `127.0.0.1:8089` only (compose already loopback) |

---

## Secret / config names required (values via secure channel only)

### On Evolution host `.env` (`deploy/vps/evolution/.env`)

| Name | Purpose |
|------|---------|
| `EVOLUTION_API_KEY` | **Secret:** Evolution API authentication |
| `EVOLUTION_POSTGRES_PASSWORD` | **Secret:** dedicated Evolution Postgres |
| `EVOLUTION_POSTGRES_USER` | default `evolution` |
| `EVOLUTION_POSTGRES_DB` | default `evolution` |
| `EVOLUTION_SERVER_URL` | `http://127.0.0.1:8089` |
| `EVOLUTION_WHATSAPP_ENABLED` | Must remain `false` during install |

### On ValueOR API `/opt/valueor/.env` (after install, still keep enabled=false until E2E)

| Name | Purpose |
|------|---------|
| `EVOLUTION_WHATSAPP_ENABLED` | Keep `false` until E2E + approval |
| `EVOLUTION_API_BASE_URL` | `http://127.0.0.1:8089` |
| `EVOLUTION_API_KEY` | **Secret:** same as Evolution |
| `EVOLUTION_WEBHOOK_BASE_URL` | `https://api.valueor.org` |
| `EVOLUTION_WEBHOOK_SECRET` | **Secret:** optional shared fallback; the created instance must otherwise have a non-empty per-instance token |

The per-instance token is also secret. It is returned by Evolution and stored
in `company_evolution_whatsapp_settings.instance_token`; it is not an
environment-variable name. Global Evolution webhooks stay disabled because
they cannot carry the tenant `companyId`; ValueOR provisions the tenant-scoped
webhook when it creates an instance.

Never reuse Meta WhatsApp tokens as Evolution credentials.

---

## Install steps (when secrets provided)

```bash
# On Contabo
sudo mkdir -p /opt/valueor-evolution
# copy deploy/vps/evolution/* into /opt/valueor-evolution
cd /opt/valueor-evolution
cp env.example .env
# fill secrets via secure editor — do not paste into chat/logs
chmod 600 .env
chmod +x install.sh healthcheck.sh teardown.sh
./install.sh
./healthcheck.sh   # must show loopback :8089, not 0.0.0.0
```

Then add API env keys above with `EVOLUTION_WHATSAPP_ENABLED=false`, restart API, run tenant-scoped E2E.

---

## E2E gate (must all PASS before enable)

1. Create Evolution instance for **test company only**  
2. Generate QR; connect test WhatsApp  
3. Confirm the created instance has a non-empty token; unauthenticated and
   incorrectly authenticated webhook probes return 401 (record no values)
4. Inbound message → correct company conversation  
5. AI Employee processes (if configured)  
6. Outbound reply succeeds  
7. No duplicate inbound / echo loop (`SEND_MESSAGE` / non-owner `fromMe` filtered)  
8. Disconnect + reconnect  
9. Meta WhatsApp for a **different** company still works  
10. Meta-owned `company_channels` remains unchanged and Evolution uses a
    separate `provider=evolution_api` row

---

## Code protections already merged (PR #98)

- Webhook shared-secret auth (`apikey` / Evolution headers / Bearer)  
- Meta `company_channels` not overwritten  
- `SEND_MESSAGE` ignored; non-owner `fromMe` filtered  

Re-run unit suite before install; keep Evolution disabled until E2E.
