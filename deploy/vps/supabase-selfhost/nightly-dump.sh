#!/usr/bin/env bash
# Nightly dump of selfhost Postgres for easy return / DR.
set -euo pipefail
INSTALL_ROOT="${INSTALL_ROOT:-/opt/valueor-supabase}"
DOCKER_DIR="${INSTALL_ROOT}/supabase/docker"
OUT_DIR="${INSTALL_ROOT}/backups"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="${OUT_DIR}/selfhost-${STAMP}.dump"

mkdir -p "${OUT_DIR}"
cd "${DOCKER_DIR}"
DB_CID="$(docker compose -f docker-compose.yml -f docker-compose.valueor.yml ps -q db)"
[[ -n "${DB_CID}" ]] || { echo "db not running"; exit 1; }
docker exec -i "${DB_CID}" pg_dump -U postgres -d postgres --format=custom --no-owner --no-acl >"${OUT}"
sha256sum "${OUT}" | tee "${OUT}.sha256"
# retain 14 days
find "${OUT_DIR}" -name 'selfhost-*.dump*' -mtime +14 -delete || true
echo "nightly_dump_ok ${OUT}"
