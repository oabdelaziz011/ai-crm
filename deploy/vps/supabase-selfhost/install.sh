#!/usr/bin/env bash
# Install parallel self-hosted Supabase data stack on Contabo.
# Does NOT modify /opt/valueor/.env or Production API/FE.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALL_ROOT="${INSTALL_ROOT:-/opt/valueor-supabase}"
DOCKER_DIR="${INSTALL_ROOT}/supabase/docker"
# Pin required: do not default to floating "master" (supply-chain). Set explicitly or use baked pin file.
SUPABASE_DOCKER_REF="${SUPABASE_DOCKER_REF:-}"
CONFIRM="${CONFIRM:-}"

if [[ "${CONFIRM}" != "install-selfhost-parallel" ]]; then
  echo "Refusing: set CONFIRM=install-selfhost-parallel"
  exit 1
fi
if [[ -z "${SUPABASE_DOCKER_REF}" && -f "${SCRIPT_DIR}/SUPABASE_DOCKER_REF" ]]; then
  SUPABASE_DOCKER_REF="$(tr -d '[:space:]' <"${SCRIPT_DIR}/SUPABASE_DOCKER_REF")"
fi
if [[ -z "${SUPABASE_DOCKER_REF}" ]]; then
  echo "refusing: SUPABASE_DOCKER_REF unset (set env or ${SCRIPT_DIR}/SUPABASE_DOCKER_REF)" >&2
  exit 1
fi
if [[ ! "${SUPABASE_DOCKER_REF}" =~ ^[a-fA-F0-9]{40}$ && ! "${SUPABASE_DOCKER_REF}" =~ ^v[0-9] ]]; then
  echo "refusing: SUPABASE_DOCKER_REF must be a 40-char commit SHA or v-tag, got: ${SUPABASE_DOCKER_REF}" >&2
  exit 1
fi

bash "${SCRIPT_DIR}/preflight.sh"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "install must run as root (sudo)"
  exit 1
fi

mkdir -p "${INSTALL_ROOT}/backups" "${INSTALL_ROOT}/logs" "${INSTALL_ROOT}/inventory"
cd "${INSTALL_ROOT}"

if [[ ! -d "${INSTALL_ROOT}/supabase/.git" ]]; then
  echo "Cloning supabase/supabase (docker tree)…"
  git clone --filter=blob:none --sparse https://github.com/supabase/supabase.git "${INSTALL_ROOT}/supabase"
  git -C "${INSTALL_ROOT}/supabase" sparse-checkout set docker
  git -C "${INSTALL_ROOT}/supabase" checkout "${SUPABASE_DOCKER_REF}"
else
  echo "Updating existing supabase docker checkout…"
  git -C "${INSTALL_ROOT}/supabase" fetch --depth 1 origin "${SUPABASE_DOCKER_REF}" || true
  git -C "${INSTALL_ROOT}/supabase" checkout "${SUPABASE_DOCKER_REF}"
fi

if [[ ! -f "${INSTALL_ROOT}/.env" ]]; then
  echo "Generating ${INSTALL_ROOT}/.env"
  cp "${SCRIPT_DIR}/env.example" "${INSTALL_ROOT}/.env"
  # shellcheck disable=SC1091
  eval "$(node "${SCRIPT_DIR}/gen-jwt-keys.mjs" | sed 's/^/export /')"
  sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=${POSTGRES_PASSWORD}|" "${INSTALL_ROOT}/.env"
  sed -i "s|^JWT_SECRET=.*|JWT_SECRET=${JWT_SECRET}|" "${INSTALL_ROOT}/.env"
  sed -i "s|^ANON_KEY=.*|ANON_KEY=${ANON_KEY}|" "${INSTALL_ROOT}/.env"
  sed -i "s|^SERVICE_ROLE_KEY=.*|SERVICE_ROLE_KEY=${SERVICE_ROLE_KEY}|" "${INSTALL_ROOT}/.env"
  sed -i "s|^DASHBOARD_PASSWORD=.*|DASHBOARD_PASSWORD=${DASHBOARD_PASSWORD}|" "${INSTALL_ROOT}/.env"
  chmod 600 "${INSTALL_ROOT}/.env"
else
  echo "Reusing existing ${INSTALL_ROOT}/.env"
fi

# Upstream docker/.env
cp -f "${INSTALL_ROOT}/.env" "${DOCKER_DIR}/.env"

# Force gateway bind to loopback via compose override (Kong or Envoy api-gw).
GW_SERVICE="kong"
if grep -qE '^[[:space:]]*api-gw:' "${DOCKER_DIR}/docker-compose.yml"; then
  GW_SERVICE="api-gw"
fi
cat >"${DOCKER_DIR}/docker-compose.valueor.yml" <<YAML
# ValueOR overlay: keep Supabase gateway + Postgres on loopback; Nginx terminates public TLS.
services:
  ${GW_SERVICE}:
    ports:
      - "127.0.0.1:\${KONG_HTTP_PORT:-8000}:8000"
  db:
    ports:
      - "127.0.0.1:5432:5432"
YAML
echo "gateway_service=${GW_SERVICE}"

cd "${DOCKER_DIR}"
docker compose -f docker-compose.yml -f docker-compose.valueor.yml pull
docker compose -f docker-compose.yml -f docker-compose.valueor.yml up -d

echo "Waiting for gateway on 127.0.0.1:8000…"
for i in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:8000/auth/v1/health" >/dev/null 2>&1 \
    || curl -fsS -o /dev/null -w "%{http_code}" "http://127.0.0.1:8000/" | grep -Eq '200|401|404'; then
    echo "gateway_ready=yes attempt=$i"
    break
  fi
  sleep 5
  if [[ "$i" -eq 60 ]]; then
    echo "gateway_ready=no"
    docker compose -f docker-compose.yml -f docker-compose.valueor.yml ps || true
    exit 1
  fi
done

# Inventory for rollback / staging wiring (no secret values echoed)
{
  echo "installed_at_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "install_root=${INSTALL_ROOT}"
  echo "supabase_public_url=$(grep -E '^SUPABASE_PUBLIC_URL=' "${INSTALL_ROOT}/.env" | cut -d= -f2-)"
  echo "docker_ref=$(git -C "${INSTALL_ROOT}/supabase" rev-parse HEAD 2>/dev/null || true)"
  echo "gateway=127.0.0.1:8000"
} >"${INSTALL_ROOT}/inventory/install-meta.env"

echo "install_result=OK"
echo "Next: enable Nginx site supabase.valueor.org, then dump/restore from hosted Supabase."
