#!/usr/bin/env bash
# Operator marks staging verification complete after login/storage/realtime checks.
set -euo pipefail
INSTALL_ROOT="${INSTALL_ROOT:-/opt/valueor-supabase}"
CONFIRM="${CONFIRM:-}"
if [[ "${CONFIRM}" != "staging-green" ]]; then
  echo "Refusing: set CONFIRM=staging-green after manual verification matrix passes"
  exit 1
fi
mkdir -p "${INSTALL_ROOT}/inventory"
{
  echo "staging_green_at_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "host=$(hostname)"
  echo "checks=login,jwt,db,storage,realtime,healthz"
} >"${INSTALL_ROOT}/inventory/staging-green.ok"
chmod 644 "${INSTALL_ROOT}/inventory/staging-green.ok"
echo "staging_green=ok"
