# Contabo self-hosted Supabase (Database + Auth + Storage + Realtime)

## Goal

Run ValueOR web/API against a Contabo-local Supabase stack while keeping hosted Supabase available for easy return. Mobile remains on hosted Supabase until a later cutover.

## Architecture

- **Frontend** — existing Contabo Nginx → `/var/www/valueor`
- **API** — existing `valueor-api.service`
- **Data stack** — Docker under `/opt/valueor-supabase` (Postgres, GoTrue Auth, Storage, Realtime, Kong/Envoy gateway on `127.0.0.1:8000`)
- **Public data URL** — `https://supabase.valueor.org` (Nginx Origin cert)

Scripts live in [`deploy/vps/supabase-selfhost/`](../../deploy/vps/supabase-selfhost/).

## Memory alerts

`valueor-memory-alert.timer` posts to `ALERT_WEBHOOK_URL` at ≥80% (warn) and ≥90% (critical), deduped every 30 minutes per level.

## Returning to hosted Supabase

1. `CONFIRM=rollback-to-hosted bash /opt/valueor-supabase/bin/rollback-to-hosted.sh` (or from repo path)
2. Publish FE baked with hosted `VITE_SUPABASE_*`
3. Keep Contabo Docker stack stopped or idle; do not delete hosted project

## Safety

- Parallel install never overwrites `/opt/valueor/.env` until `cutover-switch.sh`
- Cutover requires `inventory/staging-green.ok`
- Production deploy path for API/FE remains [`PRODUCTION-DEPLOY.md`](./PRODUCTION-DEPLOY.md)
