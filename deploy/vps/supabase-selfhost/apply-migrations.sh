#!/usr/bin/env bash
# Apply ValueOR supabase/migrations/*.sql onto self-hosted Postgres (ordered).
set -euo pipefail

INSTALL_ROOT="${INSTALL_ROOT:-/opt/valueor-supabase}"
DOCKER_DIR="${INSTALL_ROOT}/supabase/docker"
CONFIRM="${CONFIRM:-}"

if [[ -n "${REPO_ROOT:-}" && -d "${REPO_ROOT}/supabase/migrations" ]]; then
  :
elif [[ -n "${GITHUB_WORKSPACE:-}" && -d "${GITHUB_WORKSPACE}/supabase/migrations" ]]; then
  REPO_ROOT="${GITHUB_WORKSPACE}"
elif [[ -d /opt/valueor/supabase/migrations ]]; then
  REPO_ROOT="/opt/valueor"
else
  REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
fi
MIG_DIR="${REPO_ROOT}/supabase/migrations"

if [[ "${CONFIRM}" != "apply-migrations-selfhost" ]]; then
  echo "Refusing: set CONFIRM=apply-migrations-selfhost"
  exit 1
fi
if [[ ! -d "${MIG_DIR}" ]]; then
  echo "migrations dir missing: ${MIG_DIR}"
  exit 1
fi

cd "${DOCKER_DIR}"
DB_CID="$(docker compose -f docker-compose.yml -f docker-compose.valueor.yml ps -q db)"
[[ -n "${DB_CID}" ]] || { echo "db container not running"; exit 1; }

mapfile -t files < <(ls -1 "${MIG_DIR}"/*.sql | sort)
echo "migration_count=${#files[@]}"
for f in "${files[@]}"; do
  base="$(basename "$f")"
  echo "apply ${base}"
  docker exec -i "${DB_CID}" psql -U postgres -d postgres -v ON_ERROR_STOP=1 <"$f"
done
echo "migrations_ok"
