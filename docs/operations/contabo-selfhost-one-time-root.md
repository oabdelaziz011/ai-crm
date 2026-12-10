# Contabo selfhost — one-time root bootstrap

The GitHub Actions runner (`gha-runner`) only has passwordless sudo for:

- `/usr/local/sbin/valueor-prod-deploy`
- `/usr/local/sbin/valueor-prod-rollback`

Docker + self-hosted Supabase therefore need a **one-time root** step from Contabo VNC/console (SSH from the public internet is firewalled).

## Preflight (already measured 2026-12-10)

| Check | Result |
|---|---|
| Host | `vmi3762386` |
| MemTotal | **7941 MiB** (~8 GB Contabo SKU) |
| MemAvailable | ~7096 MiB |
| Disk free | **82 GB** |
| Docker | **missing** |
| API | `valueor-api.service` active |

## One-time commands (as root on Contabo)

```bash
# 1) Update repo checkout used by ops
cd /opt/valueor && sudo -u valueor git fetch origin main && sudo -u valueor git checkout main && sudo -u valueor git pull --ff-only

# 2) Install restricted bootstrap wrapper
sudo install -m 0750 -o root -g root \
  /opt/valueor/deploy/vps/supabase-selfhost/valueor-selfhost-bootstrap.sh \
  /usr/local/sbin/valueor-selfhost-bootstrap

# 3) Optional: allow gha-runner to call bootstrap only
echo 'gha-runner ALL=(root) NOPASSWD: /usr/local/sbin/valueor-selfhost-bootstrap' | sudo tee /etc/sudoers.d/valueor-selfhost
sudo chmod 440 /etc/sudoers.d/valueor-selfhost

# 4) Install Docker + parallel stack (does NOT touch /opt/valueor/.env)
sudo valueor-selfhost-bootstrap install-docker
sudo valueor-selfhost-bootstrap preflight
sudo valueor-selfhost-bootstrap install-stack
sudo valueor-selfhost-bootstrap install-memory-alert
sudo valueor-selfhost-bootstrap enable-nginx
sudo valueor-selfhost-bootstrap verify
```

## After stack is up

1. Add Cloudflare DNS `supabase.valueor.org` → Contabo origin (Nginx site enabled by `enable-nginx`)
2. Set `ALERT_WEBHOOK_URL` in `/opt/valueor-supabase/.env`
3. `sudo valueor-selfhost-bootstrap migrate-from-hosted`
4. `sudo valueor-selfhost-bootstrap write-staging-overlay`
5. `sudo valueor-selfhost-bootstrap install-nightly-dump`
6. Staging verify (`:3011` overlay) → `CONFIRM=staging-green mark-staging-green.sh`
7. Cutover only via gated workflow/script (mobile stays on hosted)

## Rollback

`CONFIRM=rollback-to-hosted bash deploy/vps/supabase-selfhost/rollback-to-hosted.sh`
