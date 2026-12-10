#!/usr/bin/env bash
# Apply ValueOR supabase/migrations/*.sql onto self-hosted Postgres (ordered).
# When run via the root bootstrap wrapper, only root-owned trusted migrations are used.
set -euo pipefail

INSTALL_ROOT="${INSTALL_ROOT:-/opt/valueor-supabase}"
DOCKER_DIR="${INSTALL_ROOT}/supabase/docker"
CONFIRM="${CONFIRM:-}"
TRUSTED_LIB="${VALUEOR_SELFHOST_TRUSTED_LIB:-/usr/local/lib/valueor-selfhost}"
TRUSTED_MIG_DIR="${TRUSTED_LIB}/migrations"

if [[ "${CONFIRM}" != "apply-migrations-selfhost" ]]; then
  echo "Refusing: set CONFIRM=apply-migrations-selfhost"
  exit 1
fi

# Prefer root-installed trusted migrations. Refuse writable checkout paths when root.
if [[ -d "${TRUSTED_MIG_DIR}" ]]; then
  MIG_DIR="${TRUSTED_MIG_DIR}"
elif [[ "$(id -u)" -eq 0 ]]; then
  echo "refusing: root migrate requires ${TRUSTED_MIG_DIR} (install via Contabo Console trusted-tools sync)" >&2
  exit 1
elif [[ -n "${REPO_ROOT:-}" && -d "${REPO_ROOT}/supabase/migrations" ]]; then
  MIG_DIR="${REPO_ROOT}/supabase/migrations"
else
  MIG_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)/supabase/migrations"
fi

if [[ ! -d "${MIG_DIR}" ]]; then
  echo "migrations dir missing: ${MIG_DIR}"
  exit 1
fi

if [[ "$(id -u)" -eq 0 ]]; then
  owner="$(stat -c '%U' "${MIG_DIR}")"
  mode="$(stat -c '%a' "${MIG_DIR}")"
  mode_oct=$((8#${mode}))
  if [[ "${owner}" != "root" ]]; then
    echo "refusing: migrations dir owner ${owner}, want root: ${MIG_DIR}" >&2
    exit 1
  fi
  if (( (mode_oct & 8#022) != 0 )); then
    echo "refusing: migrations dir mode ${mode} writable by non-root: ${MIG_DIR}" >&2
    exit 1
  fi
fi

cd "${DOCKER_DIR}"
DB_CID="$(docker compose -f docker-compose.yml -f docker-compose.valueor.yml ps -q db)"
[[ -n "${DB_CID}" ]] || { echo "db container not running"; exit 1; }

mapfile -t files < <(ls -1 "${MIG_DIR}"/*.sql | sort)
echo "migration_count=${#files[@]} mig_dir=${MIG_DIR}"
for f in "${files[@]}"; do
  base="$(basename "$f")"
  if [[ "$(id -u)" -eq 0 ]]; then
    f_owner="$(stat -c '%U' "$f")"
    if [[ "${f_owner}" != "root" ]]; then
      echo "refusing: migration file not root-owned: ${f} owner=${f_owner}" >&2
      exit 1
    fi
  fi
  echo "apply ${base}"
  docker exec -i "${DB_CID}" psql -U postgres -d postgres -v ON_ERROR_STOP=1 <"$f"
done
echo "migrations_ok"
