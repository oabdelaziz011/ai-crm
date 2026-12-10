#!/usr/bin/env bash
# Boot Contabo staging API on :3011 against selfhost staging.env (Production :3001 untouched).
set -euo pipefail

INSTALL_ROOT="${INSTALL_ROOT:-/opt/valueor-supabase}"
REPO_ROOT="${REPO_ROOT:-/opt/valueor}"
STAGING_ENV="${INSTALL_ROOT}/staging.env"
PORT="${PORT:-3011}"
CONFIRM="${CONFIRM:-}"

if [[ "${CONFIRM}" != "start-staging-api-selfhost" ]]; then
  echo "Refusing: set CONFIRM=start-staging-api-selfhost"
  exit 1
fi
if [[ ! -f "${STAGING_ENV}" ]]; then
  echo "missing ${STAGING_ENV} — run write-staging-overlay.sh first"
  exit 1
fi

API_ENTRY="${REPO_ROOT}/artifacts/api-server/dist/main.mjs"
if [[ ! -f "${API_ENTRY}" ]]; then
  echo "missing ${API_ENTRY}"
  exit 1
fi

# shellcheck disable=SC1091
set -a
source "${STAGING_ENV}"
set +a
export PORT VALUEOR_ENV=staging

mkdir -p "${INSTALL_ROOT}/logs"
LOG="${INSTALL_ROOT}/logs/staging-api.log"
PID_FILE="${INSTALL_ROOT}/inventory/staging-api.pid"

if [[ -f "${PID_FILE}" ]] && kill -0 "$(cat "${PID_FILE}")" 2>/dev/null; then
  echo "staging_api_already_running pid=$(cat "${PID_FILE}")"
  exit 0
fi

nohup node "${API_ENTRY}" >>"${LOG}" 2>&1 &
echo $! >"${PID_FILE}"
sleep 2
if curl -fsS "http://127.0.0.1:${PORT}/api/healthz" >/dev/null 2>&1; then
  echo "staging_api=ok port=${PORT} pid=$(cat "${PID_FILE}")"
else
  echo "staging_api=started_but_healthz_pending port=${PORT} log=${LOG}"
fi
