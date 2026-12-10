#!/usr/bin/env bash
# Restore a custom-format dump into Contabo self-hosted Postgres (parallel stack).
# Does not touch hosted Supabase.
set -euo pipefail

INSTALL_ROOT="${INSTALL_ROOT:-/opt/valueor-supabase}"
DOCKER_DIR="${INSTALL_ROOT}/supabase/docker"
DUMP_FILE="${1:-}"
CONFIRM="${CONFIRM:-}"

if [[ "${CONFIRM}" != "restore-selfhost" ]]; then
  echo "Refusing: set CONFIRM=restore-selfhost"
  exit 1
fi
if [[ -z "${DUMP_FILE}" || ! -f "${DUMP_FILE}" ]]; then
  echo "Usage: CONFIRM=restore-selfhost $0 /path/to/file.dump"
  exit 1
fi

cd "${DOCKER_DIR}"
DB_CID="$(docker compose -f docker-compose.yml -f docker-compose.valueor.yml ps -q db)"
if [[ -z "${DB_CID}" ]]; then
  echo "db container not running"
  exit 1
fi

echo "restore_start utc=$(date -u +%Y-%m-%dT%H:%M:%SZ) dump=${DUMP_FILE} cid=${DB_CID}"
docker cp "${DUMP_FILE}" "${DB_CID}:/tmp/valueor-restore.dump"
docker exec -i "${DB_CID}" \
  pg_restore -U postgres -d postgres --clean --if-exists --no-owner --no-acl /tmp/valueor-restore.dump
docker exec -i "${DB_CID}" rm -f /tmp/valueor-restore.dump
echo "restore_ok"
