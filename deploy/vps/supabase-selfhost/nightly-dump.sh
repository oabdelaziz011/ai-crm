#!/usr/bin/env bash
# Nightly dump of selfhost Postgres and storage for easy return / DR.
set -euo pipefail
INSTALL_ROOT="${INSTALL_ROOT:-/opt/valueor-supabase}"
DOCKER_DIR="${INSTALL_ROOT}/supabase/docker"
OUT_DIR="${INSTALL_ROOT}/backups"
STORAGE_SRC="${DOCKER_DIR}/volumes/storage"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="${OUT_DIR}/selfhost-${STAMP}.dump"
STORAGE_OUT="${OUT_DIR}/storage-${STAMP}.tar.gz"
STORAGE_META="${OUT_DIR}/storage-${STAMP}.objects.json"

mkdir -p "${OUT_DIR}"
cd "${DOCKER_DIR}"
DB_CID="$(docker compose -f docker-compose.yml -f docker-compose.valueor.yml ps -q db)"
[[ -n "${DB_CID}" ]] || { echo "db not running"; exit 1; }
docker exec -i "${DB_CID}" pg_dump -U postgres -d postgres --format=custom --no-owner --no-acl >"${OUT}"
sha256sum "${OUT}" | tee "${OUT}.sha256"
docker exec -i "${DB_CID}" pg_restore --list < "${OUT}" > "${OUT}.list"

[[ -d "${STORAGE_SRC}" ]] || { echo "storage root missing"; exit 1; }
tar -C "${DOCKER_DIR}/volumes" -czf "${STORAGE_OUT}" storage
sha256sum "${STORAGE_OUT}" | tee "${STORAGE_OUT}.sha256"
tar -tzf "${STORAGE_OUT}" >/dev/null
docker exec -i "${DB_CID}" psql -U supabase_admin -d postgres -Atc "
select coalesce(json_agg(json_build_object(
  'bucket', bucket_id,
  'name', name,
  'size', coalesce((metadata->>'size')::bigint, 0),
  'mimetype', metadata->>'mimetype'
) order by bucket_id, name), '[]'::json)
from storage.objects;
" > "${STORAGE_META}"
sha256sum "${STORAGE_META}" | tee "${STORAGE_META}.sha256"

# retain 14 days of scheduled artifacts only. Do not delete pre-shadow or manual evidence dumps.
find "${OUT_DIR}" -name 'selfhost-20*.dump*' -mtime +14 -delete || true
find "${OUT_DIR}" -name 'storage-20*.tar.gz*' -mtime +14 -delete || true
find "${OUT_DIR}" -name 'storage-20*.objects.json*' -mtime +14 -delete || true
echo "nightly_dump_ok ${OUT}"
echo "nightly_storage_ok ${STORAGE_OUT}"
