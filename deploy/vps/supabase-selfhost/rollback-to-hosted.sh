#!/usr/bin/env bash
# Restore Production API env to hosted Supabase from inventory backup. Does not delete selfhost stack.
set -euo pipefail

INSTALL_ROOT="${INSTALL_ROOT:-/opt/valueor-supabase}"
CONFIRM="${CONFIRM:-}"
BACKUP="${1:-}"

if [[ "${CONFIRM}" != "rollback-to-hosted" ]]; then
  echo "Refusing: set CONFIRM=rollback-to-hosted"
  exit 1
fi
if [[ "$(id -u)" -ne 0 ]]; then
  echo "must run as root"
  exit 1
fi

if [[ -z "${BACKUP}" ]]; then
  BACKUP="$(ls -1t "${INSTALL_ROOT}/inventory"/opt-valueor.env.*.bak 2>/dev/null | head -n1 || true)"
fi
if [[ -z "${BACKUP}" || ! -f "${BACKUP}" ]]; then
  echo "No inventory env backup found under ${INSTALL_ROOT}/inventory"
  exit 1
fi

cp -a /opt/valueor/.env "/opt/valueor/.env.selfhost-abort.$(date -u +%Y%m%dT%H%M%SZ)"
cp -a "${BACKUP}" /opt/valueor/.env
chmod 600 /opt/valueor/.env
systemctl restart valueor-api.service
systemctl is-active valueor-api.service
curl -fsS http://127.0.0.1:3001/api/healthz || true
echo "rollback_to_hosted=ok backup=${BACKUP}"
echo "Rebuild/publish FE with hosted VITE_SUPABASE_* if the frontend was rebaked for selfhost."
