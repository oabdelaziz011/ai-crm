# Evolution WhatsApp — Contabo deployment package (DISABLED BY DEFAULT)

This package prepares an **isolated** Evolution API stack for Contabo.
It must **not** be enabled for tenants until infrastructure + Meta-independent E2E pass.

## Safety rules

- Keep `EVOLUTION_WHATSAPP_ENABLED=false` on the ValueOR API until approval.
- Do **not** publish Evolution ports to the public internet. Use Docker internal network + localhost bind only.
- Do **not** reuse Meta WhatsApp credentials as Evolution credentials.
- Require `EVOLUTION_WEBHOOK_SECRET` (or per-instance token) before exposing the webhook path.
- Meta `company_channels` rows must never be overwritten (enforced in API PR #98).
- Keep Evolution's global webhook disabled. ValueOR provisions a tenant-scoped webhook for each instance.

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
| `docker-compose.yml` | Evolution (`evoapicloud/evolution-api:v2.2.3`) + dedicated Postgres |
| `env.example` | Required secrets template |
| `install.sh` | Copy env, pull images, start stack (does **not** enable ValueOR flag) |
| `healthcheck.sh` | Local health probe |
| `teardown.sh` | Stop stack without deleting volumes (default) |

## Install (manual, gated)

```bash
cd /opt/valueor-evolution   # or copy this folder there
cp env.example .env
# edit .env — generate unique EVOLUTION_API_KEY and EVOLUTION_POSTGRES_PASSWORD
chmod 600 .env
./install.sh
./healthcheck.sh
```

The install starts only the loopback-bound containers. It refuses to run unless
`EVOLUTION_WHATSAPP_ENABLED=false` and does not change the ValueOR API.

## Configuration names

Evolution stack `.env`:

- Secret: `EVOLUTION_API_KEY`
- Secret: `EVOLUTION_POSTGRES_PASSWORD`
- Non-secret: `EVOLUTION_POSTGRES_DB`, `EVOLUTION_POSTGRES_USER`,
  `EVOLUTION_SERVER_URL`, `EVOLUTION_LOG_LEVEL`, `EVOLUTION_WHATSAPP_ENABLED`

ValueOR API `.env`:

- Secret: `EVOLUTION_API_KEY`
- Secret: `EVOLUTION_WEBHOOK_SECRET`
- Non-secret: `EVOLUTION_WHATSAPP_ENABLED`, `EVOLUTION_API_BASE_URL`,
  `EVOLUTION_WEBHOOK_BASE_URL`

Do not print, commit, or copy secret values into evidence files. The per-instance
token returned by Evolution is stored in `company_evolution_whatsapp_settings.instance_token`;
it is not a shared environment variable.

Then, **only for an approved pilot after infrastructure checks**, set on ValueOR API `.env`:

```
EVOLUTION_WHATSAPP_ENABLED=false
EVOLUTION_API_BASE_URL=http://127.0.0.1:8089
EVOLUTION_API_KEY=<same as Evolution>
EVOLUTION_WEBHOOK_BASE_URL=https://api.valueor.org
EVOLUTION_WEBHOOK_SECRET=<shared secret>
```

Restart the API with the flag still false. Flip it only in the separately
approved pilot step, then run tenant-scoped E2E before broader enablement.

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
