#!/usr/bin/env bash
# Stop and disable only the isolated shadow units. Production services stay up.
set -euo pipefail

if [[ "${SHADOW_CONFIRM:-}" != "rollback-shadow" ]]; then
  echo "Refusing: set SHADOW_CONFIRM=rollback-shadow"
  exit 1
fi
if [[ "$(id -u)" -ne 0 ]]; then
  echo "must run as root"
  exit 1
fi

PROD_PID_BEFORE="$(systemctl show -p MainPID --value valueor-api)"
PROD_SHA_BEFORE="$(cat /opt/valueor-current/RELEASE_SHA)"

systemctl stop valueor-shadow-frontend.service valueor-shadow-gateway.service valueor-shadow-api.service || true
systemctl disable valueor-shadow-frontend.service valueor-shadow-gateway.service valueor-shadow-api.service || true

if systemctl is-active --quiet valueor-api && systemctl is-active --quiet nginx; then
  echo "production_services_still_active=yes"
else
  echo "production_services_still_active=no"
  exit 1
fi

PROD_PID_AFTER="$(systemctl show -p MainPID --value valueor-api)"
PROD_SHA_AFTER="$(cat /opt/valueor-current/RELEASE_SHA)"
if [[ "${PROD_PID_BEFORE}" != "${PROD_PID_AFTER}" || "${PROD_SHA_BEFORE}" != "${PROD_SHA_AFTER}" ]]; then
  echo "Production identity changed during shadow rollback"
  exit 1
fi
curl -sS -o /dev/null -w "prod_healthz=%{http_code}\n" http://127.0.0.1:3001/api/healthz
echo "shadow_rollback_ok"
