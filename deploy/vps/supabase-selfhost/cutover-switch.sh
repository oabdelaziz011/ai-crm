#!/usr/bin/env bash
# Switch Production web/API to self-hosted Supabase. Mobile stays on hosted.
# Requires prior green staging checks + inventory capture.
set -euo pipefail

INSTALL_ROOT="${INSTALL_ROOT:-/opt/valueor-supabase}"
CONFIRM="${CONFIRM:-}"
STAGING_OK_MARKER="${INSTALL_ROOT}/inventory/staging-green.ok"

if [[ "${CONFIRM}" != "cutover-selfhost-web" ]]; then
  echo "Refusing: set CONFIRM=cutover-selfhost-web"
  exit 1
fi
if [[ "$(id -u)" -ne 0 ]]; then
  echo "must run as root"
  exit 1
fi
if [[ ! -f "${STAGING_OK_MARKER}" ]]; then
  echo "Missing ${STAGING_OK_MARKER}. Run staging verification and touch this marker first."
  exit 1
fi
if [[ ! -f "${INSTALL_ROOT}/.env" ]]; then
  echo "selfhost .env missing"
  exit 1
fi

bash "$(dirname "$0")/capture-rollback-inventory.sh"

# shellcheck disable=SC1091
set -a
source "${INSTALL_ROOT}/.env"
set +a

[[ -n "${SUPABASE_PUBLIC_URL:-}" ]] || { echo "SUPABASE_PUBLIC_URL missing"; exit 1; }
[[ -n "${ANON_KEY:-}" ]] || { echo "ANON_KEY missing"; exit 1; }
[[ -n "${SERVICE_ROLE_KEY:-}" ]] || { echo "SERVICE_ROLE_KEY missing"; exit 1; }
[[ -n "${POSTGRES_PASSWORD:-}" ]] || { echo "POSTGRES_PASSWORD missing"; exit 1; }

python3 - <<'PY'
import os, pathlib, re
path = pathlib.Path("/opt/valueor/.env")
text = path.read_text(encoding="utf-8")
repl = {
  "SUPABASE_URL": os.environ["SUPABASE_PUBLIC_URL"],
  "VITE_SUPABASE_URL": os.environ["SUPABASE_PUBLIC_URL"],
  "VITE_SUPABASE_PUBLISHABLE_KEY": os.environ["ANON_KEY"],
  "SUPABASE_ANON_KEY": os.environ["ANON_KEY"],
  "SUPABASE_SERVICE_ROLE_KEY": os.environ["SERVICE_ROLE_KEY"],
  "DATABASE_URL": f"postgresql://postgres:{os.environ['POSTGRES_PASSWORD']}@127.0.0.1:5432/postgres",
  "VALUEOR_TOPOLOGY": "selfhost-supabase",
}
for key, val in repl.items():
  pattern = re.compile(rf"^{re.escape(key)}=.*$", re.M)
  line = f"{key}={val}"
  if pattern.search(text):
    text = pattern.sub(line, text)
  else:
    text += ("\n" if not text.endswith("\n") else "") + line + "\n"
path.write_text(text, encoding="utf-8")
print("env_updated=ok")
PY

chmod 600 /opt/valueor/.env
systemctl restart valueor-api.service
systemctl is-active valueor-api.service
curl -fsS http://127.0.0.1:3001/api/healthz
echo "cutover_api=ok"
echo "IMPORTANT: publish a FE release baked with VITE_SUPABASE_URL=${SUPABASE_PUBLIC_URL} via approved Contabo FE path."
echo "Mobile remains on hosted Supabase until a dedicated cutover."
