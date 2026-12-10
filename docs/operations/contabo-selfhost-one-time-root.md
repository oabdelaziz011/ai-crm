# Contabo selfhost — one-time root bootstrap

The GitHub Actions runner (`gha-runner`) only has passwordless sudo for:

- `/usr/local/sbin/valueor-prod-deploy`
- `/usr/local/sbin/valueor-prod-rollback`

Docker + self-hosted Supabase therefore need a **one-time root** step from Contabo VNC/console (SSH from the public internet is firewalled).

## Security model (read before installing)

`valueor-selfhost-bootstrap` is safe for `gha-runner` NOPASSWD **only if**:

1. The wrapper at `/usr/local/sbin/valueor-selfhost-bootstrap` is **root:root**, mode **0750**.
2. Tools live only under `/usr/local/lib/valueor-selfhost` as **root:root**, not group/world-writable.
3. The wrapper **ignores** `TOOL_DIR` / `REPO_ROOT` / `GITHUB_WORKSPACE` and never executes `/opt/valueor` or Actions workspace scripts as root.
4. SQL migrations applied as root come only from `/usr/local/lib/valueor-selfhost/migrations` (root-owned copy).
5. Updating tools/migrations requires re-running the Contabo Console sync below (not a gha-runner action).

Do **not** point NOPASSWD at a script under `/opt/valueor` or the runner workspace.

## Preflight (measured 2026-12-10)

| Check | Result |
|---|---|
| Host | `vmi3762386` |
| MemTotal | **7941 MiB** (~8 GB Contabo SKU) |
| Disk free | **82 GB** |
| Docker | **missing** (until install-docker) |
| API | `valueor-api.service` active |

## Contabo Console commands (as root)

Replace `EXPECTED_SHA` with the GitHub `main` commit you intend to trust (from https://github.com/oabdelaziz011/ai-crm/commits/main).

```bash
set -euo pipefail
EXPECTED_SHA='PASTE_MAIN_SHA_HERE'

# 1) Sync /opt/valueor to the expected commit (valueor-owned checkout; used as copy source only)
cd /opt/valueor
sudo -u valueor git fetch origin main
sudo -u valueor git checkout main
sudo -u valueor git pull --ff-only
test "$(sudo -u valueor git rev-parse HEAD)" = "${EXPECTED_SHA}"

# 2) Install trusted tool tree (root-owned). Prefer git archive to avoid mid-copy races on working tree files.
install -d -m 0755 /usr/local/lib/valueor-selfhost
rm -rf /usr/local/lib/valueor-selfhost/*
sudo -u valueor git -C /opt/valueor archive "${EXPECTED_SHA}:deploy/vps/supabase-selfhost" \
  | tar -C /usr/local/lib/valueor-selfhost -xf -
# Migrations (root-owned copy for migrate-from-hosted)
install -d -m 0755 /usr/local/lib/valueor-selfhost/migrations
rm -rf /usr/local/lib/valueor-selfhost/migrations/*
sudo -u valueor git -C /opt/valueor archive "${EXPECTED_SHA}:supabase/migrations" \
  | tar -C /usr/local/lib/valueor-selfhost/migrations -xf -
chown -R root:root /usr/local/lib/valueor-selfhost
chmod 0755 /usr/local/lib/valueor-selfhost
find /usr/local/lib/valueor-selfhost -type d -exec chmod 0755 {} \;
find /usr/local/lib/valueor-selfhost -type f -exec chmod 0644 {} \;
find /usr/local/lib/valueor-selfhost -type f \( -name '*.sh' -o -name '*.mjs' \) -exec chmod 0755 {} \;

# 3) Install wrapper from the trusted copy (never from a live writable path as the NOPASSWD target)
install -m 0750 -o root -g root \
  /usr/local/lib/valueor-selfhost/valueor-selfhost-bootstrap.sh \
  /usr/local/sbin/valueor-selfhost-bootstrap

# 4) Allow gha-runner to call ONLY that wrapper
echo 'gha-runner ALL=(root) NOPASSWD: /usr/local/sbin/valueor-selfhost-bootstrap' \
  | tee /etc/sudoers.d/valueor-selfhost
chmod 440 /etc/sudoers.d/valueor-selfhost
visudo -cf /etc/sudoers.d/valueor-selfhost

# 5) Sanity
/usr/local/sbin/valueor-selfhost-bootstrap self-check
sudo -u gha-runner sudo -n -l | grep valueor-selfhost-bootstrap
ls -ld /usr/local/lib/valueor-selfhost /usr/local/sbin/valueor-selfhost-bootstrap
echo BOOTSTRAP_OK sha="${EXPECTED_SHA}"
```

After `BOOTSTRAP_OK`, reply in chat. CI will run install → migrate → staging verification. **Do not** run cutover.

### Optional: install stack from Console instead of CI

```bash
/usr/local/sbin/valueor-selfhost-bootstrap install-docker
/usr/local/sbin/valueor-selfhost-bootstrap preflight
/usr/local/sbin/valueor-selfhost-bootstrap install-stack
/usr/local/sbin/valueor-selfhost-bootstrap install-memory-alert
/usr/local/sbin/valueor-selfhost-bootstrap enable-nginx
/usr/local/sbin/valueor-selfhost-bootstrap verify
```

## After stack is up

1. Cloudflare DNS `supabase.valueor.org` → Contabo origin (Origin cert SAN)
2. Optional: set `ALERT_WEBHOOK_URL` in `/opt/valueor-supabase/.env` (do not invent secrets)
3. CI or root: `migrate-from-hosted` → `write-staging-overlay` → `install-nightly-dump`
4. Staging verify on `:3011` → `CONFIRM=staging-green mark-staging-green.sh`
5. Cutover only with separate explicit approval (mobile stays on hosted)

## Refreshing tools later

Re-run the Console sync block with a new `EXPECTED_SHA`. gha-runner must not be able to overwrite `/usr/local/lib/valueor-selfhost`.

## Rollback

`CONFIRM=rollback-to-hosted bash /usr/local/lib/valueor-selfhost/rollback-to-hosted.sh`
