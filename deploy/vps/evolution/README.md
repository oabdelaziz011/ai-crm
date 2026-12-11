# Evolution WhatsApp — Contabo deployment package (DISABLED BY DEFAULT)

This package prepares an **isolated** Evolution API stack for Contabo.
It must **not** be enabled for tenants until infrastructure + Meta-independent E2E pass.

## Safety rules

- Keep `EVOLUTION_WHATSAPP_ENABLED=false` on the ValueOR API until approval.
- Do **not** publish Evolution ports to the public internet. Use Docker internal network + localhost bind only.
- Do **not** reuse Meta WhatsApp credentials as Evolution credentials.
- Require `EVOLUTION_WEBHOOK_SECRET` (or per-instance token) before exposing the webhook path.
- Meta `company_channels` rows must never be overwritten (enforced in API PR #98).

## Architecture (recommended)

```
[WhatsApp phone] <-> Evolution container (internal Docker net)
                         |
                         | webhook (shared secret) to ValueOR API
                         v
                 ValueOR API (systemd)  <->  Supabase (existing)
```

- Evolution listens on `127.0.0.1:8089` only (host loopback).
- ValueOR API reaches Evolution via `http://127.0.0.1:8089`.
- No Cloudflare / public DNS for Evolution.

## Prerequisites (Contabo)

Check before deploy:

```bash
free -h
df -h /
docker info >/dev/null
ss -lntp | grep -E ':8089' || true
```

Minimum suggested headroom: **2 GB free RAM**, **10 GB free disk** for Evolution + Postgres volume.

## Files

| File | Purpose |
|------|---------|
| `docker-compose.yml` | Evolution + dedicated Postgres |
| `env.example` | Required secrets template |
| `install.sh` | Copy env, pull images, start stack (does **not** enable ValueOR flag) |
| `healthcheck.sh` | Local health probe |
| `teardown.sh` | Stop stack without deleting volumes (default) |

## Install (manual, gated)

```bash
cd /opt/valueor-evolution   # or copy this folder there
cp env.example .env
# edit .env — generate strong EVOLUTION_API_KEY + EVOLUTION_WEBHOOK_SECRET
./install.sh
./healthcheck.sh
```

Then, **only after approval**, set on ValueOR API `.env`:

```
EVOLUTION_WHATSAPP_ENABLED=true
EVOLUTION_API_BASE_URL=http://127.0.0.1:8089
EVOLUTION_API_KEY=<same as Evolution>
EVOLUTION_WEBHOOK_BASE_URL=https://api.valueor.org
EVOLUTION_WEBHOOK_SECRET=<shared secret>
```

Restart API and run tenant-scoped E2E before any global enable.

## Backup / recovery

- Volume `evolution_postgres_data` holds instance state.
- Nightly: `docker compose exec postgres pg_dump -U evolution evolution > backup.sql`
- Rollback: stop stack (`./teardown.sh`), restore dump, start again. ValueOR Meta provider remains independent.

## E2E gate (must pass before enable)

1. Create Evolution instance for a **test company**
2. QR connect test WhatsApp
3. Inbound message → correct company conversation
4. AI employee processes (if configured)
5. Outbound reply succeeds
6. No duplicate inbound / message loop (`fromMe` / `SEND_MESSAGE` filters)
7. Disconnect/reconnect
8. Confirm Meta WhatsApp still works for a separate company

## Status

- Code protections: merged (PR #98)
- Contabo container: **not deployed** until this package is installed and approved
- Global enable: **blocked**
