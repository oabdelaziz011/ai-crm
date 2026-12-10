#!/usr/bin/env bash
# Smoke checks against self-hosted gateway (Auth health + REST root).
set -euo pipefail
INSTALL_ROOT="${INSTALL_ROOT:-/opt/valueor-supabase}"
BASE_URL="${BASE_URL:-http://127.0.0.1:8000}"

# shellcheck disable=SC1091
set -a
source "${INSTALL_ROOT}/.env"
set +a

echo "verify_base=${BASE_URL}"
code_auth="$(curl -sS -o /tmp/valueor-auth-health.txt -w '%{http_code}' \
  -H "apikey: ${ANON_KEY}" \
  -H "Authorization: Bearer ${ANON_KEY}" \
  "${BASE_URL}/auth/v1/health" || true)"
echo "auth_health_http=${code_auth}"
head -c 200 /tmp/valueor-auth-health.txt || true
echo

code_rest="$(curl -sS -o /tmp/valueor-rest.txt -w '%{http_code}' \
  -H "apikey: ${ANON_KEY}" \
  -H "Authorization: Bearer ${ANON_KEY}" \
  "${BASE_URL}/rest/v1/" || true)"
echo "rest_http=${code_rest}"

if [[ "${code_auth}" != "200" ]]; then
  echo "verify_result=FAIL auth"
  exit 1
fi
echo "verify_result=PASS"
