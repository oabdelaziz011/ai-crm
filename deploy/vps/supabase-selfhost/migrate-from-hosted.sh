#!/usr/bin/env bash
# Dump hosted Supabase → restore into Contabo selfhost → apply ValueOR migrations.
# Parallel only: does not modify Production /opt/valueor/.env.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALL_ROOT="${INSTALL_ROOT:-/opt/valueor-supabase}"
CONFIRM="${CONFIRM:-}"

if [[ "${CONFIRM}" != "migrate-from-hosted" ]]; then
  echo "Refusing: set CONFIRM=migrate-from-hosted"
  exit 1
fi
if [[ "$(id -u)" -ne 0 ]]; then
  echo "must run as root"
  exit 1
fi
if [[ ! -d "${INSTALL_ROOT}/supabase/docker" ]]; then
  echo "selfhost stack not installed under ${INSTALL_ROOT}"
  exit 1
fi

# Prefer explicit HOSTED_DATABASE_URL; else read from Production env without printing it.
if [[ -z "${HOSTED_DATABASE_URL:-}" ]]; then
  if [[ ! -f /opt/valueor/.env ]]; then
    echo "HOSTED_DATABASE_URL unset and /opt/valueor/.env missing"
    exit 1
  fi
  HOSTED_DATABASE_URL="$(python3 - <<'PY'
from pathlib import Path
for line in Path("/opt/valueor/.env").read_text(encoding="utf-8").splitlines():
    if line.startswith("DATABASE_URL="):
        print(line.split("=", 1)[1].strip().strip('"').strip("'"))
        break
else:
    raise SystemExit("DATABASE_URL not found in /opt/valueor/.env")
PY
)"
  export HOSTED_DATABASE_URL
fi

mkdir -p "${INSTALL_ROOT}/backups" "${INSTALL_ROOT}/logs"
bash "${SCRIPT_DIR}/dump-from-hosted.sh"
LATEST="$(ls -1t "${INSTALL_ROOT}/backups"/hosted-*.dump | head -n1)"
CONFIRM=restore-selfhost bash "${SCRIPT_DIR}/restore-to-selfhost.sh" "${LATEST}"
CONFIRM=apply-migrations-selfhost bash "${SCRIPT_DIR}/apply-migrations.sh"

{
  echo "migrated_at_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "dump_file=${LATEST}"
  echo "sha256=$(cut -d' ' -f1 "${LATEST}.sha256" 2>/dev/null || true)"
} >"${INSTALL_ROOT}/inventory/migrate-from-hosted.meta"
chmod 644 "${INSTALL_ROOT}/inventory/migrate-from-hosted.meta"
echo "migrate_from_hosted=ok"
