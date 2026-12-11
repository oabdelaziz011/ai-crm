# Contabo self-hosted Supabase (Database + Auth + Storage + Realtime)

## Goal

Run ValueOR web/API against a Contabo-local Supabase stack. Production cutover to Contabo completed `2026-12-11` (`inventory/cutover.ok`). Mobile remains on hosted Supabase until a dedicated cutover.

**Rollback note:** Hosted Auth/Storage currently return HTTP 402 (Fair Use / spend). Switching Production back to Hosted is **not** a verified recovery path. Recover from verified Contabo dumps + preserved `/opt/valueor/.env` backups instead.

## Architecture

- **Frontend** — existing Contabo Nginx → `/var/www/valueor`
- **API** — existing `valueor-api.service`
- **Data stack** — Docker under `/opt/valueor-supabase` (Postgres, GoTrue Auth, Storage, Realtime, Kong/Envoy gateway on `127.0.0.1:8000`)
- **Public data URL** — `https://supabase.valueor.org` (Nginx Origin cert)

Scripts live in [`deploy/vps/supabase-selfhost/`](../../deploy/vps/supabase-selfhost/).

## Memory alerts

`valueor-memory-alert.timer` posts to `ALERT_WEBHOOK_URL` at ≥80% (warn) and ≥90% (critical), deduped every 30 minutes per level.

## Migrate + staging (parallel)

1. `valueor-selfhost-bootstrap migrate-from-hosted` — dump hosted Postgres, restore into Contabo Docker Postgres, apply `supabase/migrations/`
2. `write-staging-overlay` → `/opt/valueor-supabase/staging.env` (`VALUEOR_TOPOLOGY=selfhost-supabase`, API on `:3011`)
3. `install-nightly-dump` — `valueor-selfhost-nightly-dump.timer` for DR / easy return
4. GitHub Actions: `Contabo Supabase selfhost migrate` (`confirm=migrate-from-hosted`)

## Returning to hosted Supabase

1. `CONFIRM=rollback-to-hosted bash deploy/vps/supabase-selfhost/rollback-to-hosted.sh`
2. Publish FE baked with hosted `VITE_SUPABASE_*`
3. Keep Contabo Docker stack stopped or idle; do not delete hosted project

## Safety

- Parallel install never overwrites `/opt/valueor/.env` until `cutover-switch.sh`
- Cutover requires `inventory/staging-green.ok`
- Mobile remains on hosted `*.supabase.co` until a dedicated cutover
- Production deploy path for API/FE remains [`PRODUCTION-DEPLOY.md`](./PRODUCTION-DEPLOY.md)
