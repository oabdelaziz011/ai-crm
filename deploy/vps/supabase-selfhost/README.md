# ValueOR Contabo self-hosted Supabase (parallel → switch)

Separates Contabo concerns:

| Layer | Path |
|---|---|
| Frontend | `/var/www/valueor` (unchanged) |
| Backend API | `valueor-api.service` `:3001` (unchanged until cutover) |
| Database / Auth / Storage / Realtime | `/opt/valueor-supabase` Docker stack |

Hosted Supabase Cloud stays the Production source of truth until staging is green and cutover is explicitly confirmed. Mobile stays on hosted Supabase.

## Phase order

1. `preflight.sh` — require ≥8 GB RAM and ≥40 GB free disk + Docker
2. `CONFIRM=install-selfhost-parallel install.sh`
3. Enable Nginx site from `nginx-supabase.valueor.org.conf` + DNS `supabase.valueor.org`
4. `CONFIRM=install-memory-alert install-memory-alert.sh` (+ set `ALERT_WEBHOOK_URL`)
5. Dump hosted DB → restore into selfhost (`dump-from-hosted.sh` / `restore-to-selfhost.sh`)
6. Optional: `CONFIRM=apply-migrations-selfhost apply-migrations.sh`
7. Wire staging overlay (`staging.env.example`) and verify login/storage/realtime
8. `touch /opt/valueor-supabase/inventory/staging-green.ok`
9. Cutover only: `CONFIRM=cutover-selfhost-web cutover-switch.sh` then FE bake via approved Contabo path
10. Rollback: `CONFIRM=rollback-to-hosted rollback-to-hosted.sh`

## Rollback inventory

`capture-rollback-inventory.sh` stores `/opt/valueor/.env` backup under `/opt/valueor-supabase/inventory/` (mode 600). Keep the hosted Supabase project alive.
