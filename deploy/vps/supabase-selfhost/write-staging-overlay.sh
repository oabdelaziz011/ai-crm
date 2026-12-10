#!/usr/bin/env bash
# Write /opt/valueor-supabase/staging.env from selfhost keys (never overwrites /opt/valueor/.env).
set -euo pipefail

INSTALL_ROOT="${INSTALL_ROOT:-/opt/valueor-supabase}"
OUT="${INSTALL_ROOT}/staging.env"
CONFIRM="${CONFIRM:-}"

if [[ "${CONFIRM}" != "write-staging-overlay" ]]; then
  echo "Refusing: set CONFIRM=write-staging-overlay"
  exit 1
fi
if [[ ! -f "${INSTALL_ROOT}/.env" ]]; then
  echo "missing ${INSTALL_ROOT}/.env — run install.sh first"
  exit 1
fi

# shellcheck disable=SC1091
set -a
source "${INSTALL_ROOT}/.env"
set +a

[[ -n "${SUPABASE_PUBLIC_URL:-}" ]] || { echo "SUPABASE_PUBLIC_URL missing"; exit 1; }
[[ -n "${ANON_KEY:-}" ]] || { echo "ANON_KEY missing"; exit 1; }
[[ -n "${SERVICE_ROLE_KEY:-}" ]] || { echo "SERVICE_ROLE_KEY missing"; exit 1; }
[[ -n "${POSTGRES_PASSWORD:-}" ]] || { echo "POSTGRES_PASSWORD missing"; exit 1; }

umask 077
cat >"${OUT}" <<EOF
# Generated $(date -u +%Y-%m-%dT%H:%M:%SZ) — staging overlay only; Production /opt/valueor/.env untouched.
VALUEOR_TOPOLOGY=selfhost-supabase
VALUEOR_ENV=staging
SUPABASE_URL=${SUPABASE_PUBLIC_URL}
VITE_SUPABASE_URL=${SUPABASE_PUBLIC_URL}
VITE_SUPABASE_PUBLISHABLE_KEY=${ANON_KEY}
SUPABASE_SERVICE_ROLE_KEY=${SERVICE_ROLE_KEY}
DATABASE_URL=postgresql://postgres:${POSTGRES_PASSWORD}@127.0.0.1:5432/postgres
HOSTED_SUPABASE_URL=https://lfbtnskmvibikalsxwsm.supabase.co
PORT=3011
EOF
chmod 600 "${OUT}"
echo "staging_overlay=${OUT}"
echo "Start staging API with this env on :3011 (Production stays on :3001 + hosted Supabase)."
