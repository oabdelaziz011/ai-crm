#!/usr/bin/env bash
# After a hosted dump restore, apply only missing short-numeric migrations whose
# version is greater than max(short-numeric versions already recorded).
# Skips timestamp versions (e.g. 20261118144500) when computing the floor.
set -euo pipefail

INSTALL_ROOT="${INSTALL_ROOT:-/opt/valueor-supabase}"
DOCKER_DIR="${INSTALL_ROOT}/supabase/docker"
CONFIRM="${CONFIRM:-}"
TRUSTED_LIB="${VALUEOR_SELFHOST_TRUSTED_LIB:-/usr/local/lib/valueor-selfhost}"
TRUSTED_MIG_DIR="${TRUSTED_LIB}/migrations"

if [[ "${CONFIRM}" != "apply-pending-selfhost" ]]; then
  echo "Refusing: set CONFIRM=apply-pending-selfhost"
  exit 1
fi

if [[ -d "${TRUSTED_MIG_DIR}" ]]; then
  MIG_DIR="${TRUSTED_MIG_DIR}"
elif [[ "$(id -u)" -eq 0 ]]; then
  echo "refusing: root migrate requires ${TRUSTED_MIG_DIR}" >&2
  exit 1
elif [[ -n "${REPO_ROOT:-}" && -d "${REPO_ROOT}/supabase/migrations" ]]; then
  MIG_DIR="${REPO_ROOT}/supabase/migrations"
else
  MIG_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)/supabase/migrations"
fi

cd "${DOCKER_DIR}"
DB_CID="$(docker compose -f docker-compose.yml -f docker-compose.valueor.yml ps -q db)"
[[ -n "${DB_CID}" ]] || { echo "db container not running"; exit 1; }

MAX_SHORT="$(docker exec -i "${DB_CID}" psql -U supabase_admin -d postgres -Atc \
  "SELECT COALESCE(max(version::bigint),0) FROM supabase_migrations.schema_migrations WHERE version ~ '^[0-9]{1,6}$'")"
echo "max_short_applied=${MAX_SHORT}"

mapfile -t files < <(ls -1 "${MIG_DIR}"/*.sql | sort)
applied=0
for f in "${files[@]}"; do
  base="$(basename "$f")"
  lead="${base%%_*}"
  if [[ ! "$lead" =~ ^[0-9]{1,6}$ ]]; then
    continue
  fi
  if (( 10#$lead <= 10#$MAX_SHORT )); then
    continue
  fi
  exists="$(docker exec -i "${DB_CID}" psql -U supabase_admin -d postgres -Atc \
    "SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='${lead}' LIMIT 1")"
  if [[ "$exists" == "1" ]]; then
    echo "skip ${base}"
    continue
  fi
  echo "apply ${base}"
  docker exec -i "${DB_CID}" psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 <"$f"
  docker exec -i "${DB_CID}" psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 \
    -c "INSERT INTO supabase_migrations.schema_migrations (version) VALUES ('${lead}') ON CONFLICT DO NOTHING;"
  applied=$((applied + 1))
done
echo "pending_migrations_applied=${applied}"
echo "migrations_ok"
