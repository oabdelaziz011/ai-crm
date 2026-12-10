#!/usr/bin/env bash
# Dump hosted Supabase Postgres into /opt/valueor-supabase/backups (parallel safety).
# Requires HOSTED_DATABASE_URL in the environment (never printed).
set -euo pipefail

INSTALL_ROOT="${INSTALL_ROOT:-/opt/valueor-supabase}"
OUT_DIR="${INSTALL_ROOT}/backups"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="${OUT_DIR}/hosted-${STAMP}.dump"

if [[ -z "${HOSTED_DATABASE_URL:-}" ]]; then
  echo "HOSTED_DATABASE_URL is required"
  exit 1
fi

mkdir -p "${OUT_DIR}"
echo "dump_start utc=$(date -u +%Y-%m-%dT%H:%M:%SZ) out=${OUT_FILE}"
pg_dump "${HOSTED_DATABASE_URL}" --format=custom --no-owner --no-acl --file="${OUT_FILE}"
sha256sum "${OUT_FILE}" | tee "${OUT_FILE}.sha256"
echo "dump_ok bytes=$(stat -c%s "${OUT_FILE}")"
