# Contabo selfhost — one-time root bootstrap

The GitHub Actions runner (`gha-runner`) only has passwordless sudo for:

- `/usr/local/sbin/valueor-prod-deploy`
- `/usr/local/sbin/valueor-prod-rollback`

Docker + self-hosted Supabase therefore need a **one-time root** step from Contabo VNC/console (SSH from the public internet is firewalled).

## Security model (read before installing)

`valueor-selfhost-bootstrap` is safe for `gha-runner` NOPASSWD **only if**:

1. The wrapper at `/usr/local/sbin/valueor-selfhost-bootstrap` is **root:root**, mode **0750**, regular file (not a symlink).
2. Tools live only under `/usr/local/lib/valueor-selfhost` as **root:root**, not group/world-writable, no symlinks/special files.
3. Parents `/usr/local/lib`, `/usr/local/sbin`, `/etc/sudoers.d` are real root-owned directories, not group/world-writable.
4. The wrapper **ignores** `TOOL_DIR` / `REPO_ROOT` / `GITHUB_WORKSPACE` and never executes `/opt/valueor` or Actions workspace scripts as root.
5. SQL migrations applied as root come only from `/usr/local/lib/valueor-selfhost/migrations` (root-owned copy).
6. Updating tools/migrations requires re-running the Contabo Console sync below (not a gha-runner action).
7. Sudoers grants **only** `/usr/local/sbin/valueor-selfhost-bootstrap` with an explicit action allowlist (never `NOPASSWD: ALL`).

Do **not** point NOPASSWD at a script under `/opt/valueor` or the runner workspace.

## Required commit

Use this SHA (or a newer main commit that includes reviewed bootstrap security fixes):

`1b75c311d6c03601f32a8bc86a156cf809a6f390` — PR #90 baseline  
If a newer harden commit is on `main`, prefer that SHA and set `EXPECTED_SHA` accordingly.

## Contabo Console — copy/paste root block

Run **as root** in Contabo VNC/Console. This does **not** modify `/opt/valueor/.env` or Production API/FE.

```bash
set -euo pipefail

EXPECTED_SHA='REPLACE_WITH_MAIN_SHA_AFTER_SECURITY_FIX_MERGE'
TRUSTED_LIB='/usr/local/lib/valueor-selfhost'
WRAPPER='/usr/local/sbin/valueor-selfhost-bootstrap'
SUDOERS_FILE='/etc/sudoers.d/valueor-selfhost'

[[ "$(id -u)" -eq 0 ]]
test ! -L /usr/local/lib
test ! -L /usr/local/sbin
test ! -L /etc/sudoers.d

for parent in /usr/local/lib /usr/local/sbin /etc/sudoers.d; do
  test -d "${parent}"
  test "$(stat -c '%U' "${parent}")" = root
  mode="$(stat -c '%a' "${parent}")"
  if (( (8#${mode} & 8#022) != 0 )); then
    echo "REFUSING: ${parent} group/world-writable mode ${mode}" >&2
    exit 1
  fi
done

# Reject dangling/live symlink at sudoers destinations before writing
if [[ -L "${SUDOERS_FILE}" ]]; then
  echo "REFUSING: ${SUDOERS_FILE} is a symlink -> $(readlink "${SUDOERS_FILE}" || true)" >&2
  exit 1
fi
if [[ -L "${SUDOERS_FILE}.tmp" ]]; then
  echo "REFUSING: ${SUDOERS_FILE}.tmp is a symlink -> $(readlink "${SUDOERS_FILE}.tmp" || true)" >&2
  exit 1
fi

cd /opt/valueor
sudo -u valueor git fetch origin main
sudo -u valueor git checkout main
sudo -u valueor git pull --ff-only
test "$(sudo -u valueor git rev-parse HEAD)" = "${EXPECTED_SHA}"

# -L independent of -e (dangling symlink)
if [[ -L "${TRUSTED_LIB}" ]]; then
  echo "REFUSING: ${TRUSTED_LIB} is a symlink -> $(readlink "${TRUSTED_LIB}" || true)" >&2
  exit 1
fi

if [[ -e "${TRUSTED_LIB}" ]]; then
  owner="$(stat -c '%U' "${TRUSTED_LIB}")"
  mode="$(stat -c '%a' "${TRUSTED_LIB}")"
  ftype="$(stat -c '%F' "${TRUSTED_LIB}")"
  [[ "${ftype}" == "directory" ]] || { echo "REFUSING: ${TRUSTED_LIB} is ${ftype}" >&2; exit 1; }
  [[ "${owner}" == "root" ]] || { echo "REFUSING: owner ${owner}" >&2; exit 1; }
  if (( (8#${mode} & 8#022) != 0 )); then
    echo "REFUSING: ${TRUSTED_LIB} mode ${mode}" >&2
    exit 1
  fi
  if [[ -n "$(find "${TRUSTED_LIB}" -mindepth 1 -maxdepth 1 -print -quit)" ]]; then
    if [[ "${CONFIRM_REPLACE_TRUSTED_LIB:-}" != "replace-valueor-selfhost-trusted-lib" ]]; then
      echo "REFUSING: ${TRUSTED_LIB} non-empty; set CONFIRM_REPLACE_TRUSTED_LIB=replace-valueor-selfhost-trusted-lib" >&2
      find "${TRUSTED_LIB}" -mindepth 1 -maxdepth 2 | head
      exit 1
    fi
  fi
fi

STAGING="$(mktemp -d /usr/local/lib/valueor-selfhost.staging.XXXXXXXX)"
chmod 0755 "${STAGING}"
trap 'rm -rf "${STAGING}"' EXIT

sudo -u valueor git -C /opt/valueor archive "${EXPECTED_SHA}:deploy/vps/supabase-selfhost" \
  | tar -C "${STAGING}" -xf -
install -d -m 0755 "${STAGING}/migrations"
sudo -u valueor git -C /opt/valueor archive "${EXPECTED_SHA}:supabase/migrations" \
  | tar -C "${STAGING}/migrations" -xf -

if [[ -n "$(find "${STAGING}" -type l -print -quit)" ]]; then
  echo "REFUSING: symlink(s) in staging:" >&2
  find "${STAGING}" -type l -print >&2
  exit 1
fi
if [[ -n "$(find "${STAGING}" ! -type d ! -type f -print -quit)" ]]; then
  echo "REFUSING: special file(s) in staging:" >&2
  find "${STAGING}" ! -type d ! -type f -print >&2
  exit 1
fi

REQUIRED=(
  valueor-selfhost-bootstrap.sh preflight.sh install-docker.sh install.sh
  install-memory-alert.sh enable-nginx.sh migrate-from-hosted.sh
  write-staging-overlay.sh install-nightly-dump.sh verify-selfhost.sh
  capture-rollback-inventory.sh dump-from-hosted.sh restore-to-selfhost.sh
  apply-migrations.sh memory-alert.sh nightly-dump.sh gen-jwt-keys.mjs
  env.example staging.env.example nginx-supabase.valueor.org.conf SUPABASE_DOCKER_REF
  systemd/valueor-memory-alert.service systemd/valueor-memory-alert.timer
  systemd/valueor-selfhost-nightly-dump.service systemd/valueor-selfhost-nightly-dump.timer
)
for rel in "${REQUIRED[@]}"; do
  path="${STAGING}/${rel}"
  test -f "${path}"
  test ! -L "${path}"
done
test -n "$(find "${STAGING}/migrations" -type f -name '*.sql' | head -n 1)"
test "$(tr -d '[:space:]' <"${STAGING}/SUPABASE_DOCKER_REF")" = 'd8e27e1e10e14aa6d6505dc28f98064cc162b92a'

chown -R root:root "${STAGING}"
find "${STAGING}" -type d -exec chmod 0755 {} \;
find "${STAGING}" -type f -exec chmod 0644 {} \;
find "${STAGING}" -type f \( -name '*.sh' -o -name '*.mjs' \) -exec chmod 0755 {} \;

while IFS= read -r -d '' execf; do
  test ! -L "${execf}"
  test -f "${execf}"
done < <(find "${STAGING}" -type f \( -name '*.sh' -o -name '*.mjs' \) -print0)

if [[ -n "$(find "${STAGING}" -type l -print -quit)" ]] || \
   [[ -n "$(find "${STAGING}" ! -type d ! -type f -print -quit)" ]]; then
  echo "REFUSING: staging tree invalid after chmod" >&2
  exit 1
fi

if [[ -L "${TRUSTED_LIB}" ]]; then
  echo "REFUSING: ${TRUSTED_LIB} symlink before replace" >&2
  exit 1
fi
if [[ -e "${TRUSTED_LIB}" ]]; then
  BAK="${TRUSTED_LIB}.bak.$(date -u +%Y%m%dT%H%M%SZ)"
  # Preserve all backups forever; never auto-delete
  test ! -e "${BAK}"
  mv "${TRUSTED_LIB}" "${BAK}"
  echo "backed_up_previous=${BAK}"
fi
mv "${STAGING}" "${TRUSTED_LIB}"
trap - EXIT
test ! -L "${TRUSTED_LIB}"
test "$(stat -c '%U %a %F' "${TRUSTED_LIB}")" = 'root 755 directory'
test -z "$(find "${TRUSTED_LIB}" -type l -print -quit)"
test -z "$(find "${TRUSTED_LIB}" ! -type d ! -type f -print -quit)"

if [[ -L "${WRAPPER}" ]]; then
  echo "REFUSING: wrapper is symlink -> $(readlink "${WRAPPER}" || true)" >&2
  exit 1
fi
if [[ -e "${WRAPPER}" ]]; then
  test "$(stat -c '%U' "${WRAPPER}")" = root
  wtype="$(stat -c '%F' "${WRAPPER}")"
  [[ "${wtype}" == "regular file" || "${wtype}" == "regular empty file" ]]
fi

install -m 0750 -o root -g root \
  "${TRUSTED_LIB}/valueor-selfhost-bootstrap.sh" \
  "${WRAPPER}"
test ! -L "${WRAPPER}"
test -f "${WRAPPER}"
test "$(stat -c '%U %a %F' "${WRAPPER}")" = 'root 750 regular file'

cat >"${SUDOERS_FILE}.tmp" <<'EOF'
gha-runner ALL=(root) NOPASSWD: /usr/local/sbin/valueor-selfhost-bootstrap self-check, /usr/local/sbin/valueor-selfhost-bootstrap preflight, /usr/local/sbin/valueor-selfhost-bootstrap install-docker, /usr/local/sbin/valueor-selfhost-bootstrap install-stack, /usr/local/sbin/valueor-selfhost-bootstrap install-memory-alert, /usr/local/sbin/valueor-selfhost-bootstrap enable-nginx, /usr/local/sbin/valueor-selfhost-bootstrap migrate-from-hosted, /usr/local/sbin/valueor-selfhost-bootstrap write-staging-overlay, /usr/local/sbin/valueor-selfhost-bootstrap install-nightly-dump, /usr/local/sbin/valueor-selfhost-bootstrap verify, /usr/local/sbin/valueor-selfhost-bootstrap capture-inventory
EOF
visudo -cf "${SUDOERS_FILE}.tmp"
install -m 0440 -o root -g root "${SUDOERS_FILE}.tmp" "${SUDOERS_FILE}"
rm -f "${SUDOERS_FILE}.tmp"
visudo -cf "${SUDOERS_FILE}"
! grep -E 'NOPASSWD:\s*ALL' "${SUDOERS_FILE}"

"${WRAPPER}" self-check
sudo -u gha-runner sudo -n -l | grep -F '/usr/local/sbin/valueor-selfhost-bootstrap'
ls -ld "${TRUSTED_LIB}" "${WRAPPER}" "${SUDOERS_FILE}"
echo BOOTSTRAP_OK sha="${EXPECTED_SHA}"
```

If a previous non-empty trusted lib exists:

`CONFIRM_REPLACE_TRUSTED_LIB=replace-valueor-selfhost-trusted-lib`  
(backups under `/usr/local/lib/valueor-selfhost.bak.*` are preserved; never deleted automatically)

After `BOOTSTRAP_OK`, reply in chat. CI continues with install → migrate → staging. **Do not cut over Production.**

## Rollback

`CONFIRM=rollback-to-hosted bash /usr/local/lib/valueor-selfhost/rollback-to-hosted.sh`
