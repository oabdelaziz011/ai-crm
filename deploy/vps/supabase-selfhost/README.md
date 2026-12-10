# ValueOR Contabo self-hosted Supabase (parallel → switch)

Separates Contabo concerns:

| Layer | Path |
|---|---|
| Frontend | `/var/www/valueor` (unchanged) |
| Backend API | `valueor-api.service` `:3001` (unchanged until cutover) |
| Database / Auth / Storage / Realtime | `/opt/valueor-supabase` Docker stack |

Hosted Supabase Cloud stays the Production source of truth until staging is green and cutover is explicitly confirmed. Mobile stays on hosted Supabase.

## Phase order

1. `preflight.sh` — require ≥8 GB RAM (gate 7600 MiB MemTotal) and ≥40 GB free disk + Docker
2. One-time Contabo Console root: sync tools to `/usr/local/lib/valueor-selfhost` + install wrapper (see `docs/operations/contabo-selfhost-one-time-root.md`)
3. `valueor-selfhost-bootstrap install-docker` → `install-stack` → `install-memory-alert`
4. `valueor-selfhost-bootstrap enable-nginx` + Cloudflare DNS `supabase.valueor.org`
5. `valueor-selfhost-bootstrap migrate-from-hosted` (dump hosted → restore → root-owned migrations)
6. `valueor-selfhost-bootstrap write-staging-overlay` (+ optional `start-staging-api-selfhost.sh` on `:3011`)
7. `valueor-selfhost-bootstrap install-nightly-dump`
8. Verify login/storage/realtime → `CONFIRM=staging-green mark-staging-green.sh`
9. Cutover only: `CONFIRM=cutover-selfhost-web cutover-switch.sh` then FE bake via approved Contabo path
10. Rollback: `CONFIRM=rollback-to-hosted rollback-to-hosted.sh`

## Privilege model

- NOPASSWD for `gha-runner` may target **only** `/usr/local/sbin/valueor-selfhost-bootstrap`.
- That wrapper executes **only** root-owned scripts under `/usr/local/lib/valueor-selfhost`.
- It must not execute `/opt/valueor` or GitHub Actions workspace paths as root.

## Rollback inventory

`capture-rollback-inventory.sh` stores `/opt/valueor/.env` backup under `/opt/valueor-supabase/inventory/` (mode 600). Keep the hosted Supabase project alive.
