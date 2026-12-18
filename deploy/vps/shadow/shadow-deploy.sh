#!/usr/bin/env bash
# Isolated shadow deployment. Does not switch Production systemd, Nginx, or traffic.
set -euo pipefail

if [[ "${SHADOW_CONFIRM:-}" != "deploy-shadow" ]]; then
  echo "Refusing: set SHADOW_CONFIRM=deploy-shadow"
  exit 1
fi
if [[ "$(id -u)" -ne 0 ]]; then
  echo "must run as root"
  exit 1
fi

ARTIFACT="${SHADOW_ARTIFACT:-}"
RELEASE_ID="${SHADOW_RELEASE_ID:-}"
ROOT=/opt/valueor-shadow
ENV_FILE="${ROOT}/.env"
PROD_PID_BEFORE="$(systemctl show -p MainPID --value valueor-api)"
PROD_SHA_BEFORE="$(cat /opt/valueor-current/RELEASE_SHA)"

if [[ -z "${ARTIFACT}" || ! -f "${ARTIFACT}" ]]; then
  echo "SHADOW_ARTIFACT must be an existing release tarball"
  exit 1
fi
if [[ -z "${RELEASE_ID}" ]]; then
  echo "SHADOW_RELEASE_ID is required"
  exit 1
fi
if [[ ! -f "${ENV_FILE}" ]]; then
  echo "missing ${ENV_FILE}"
  exit 1
fi

# Refuse Production database targets.
if grep -Eq 'supabase-db|:5432/|valueor-supabase' "${ENV_FILE}"; then
  echo "shadow env refused a Production database target"
  exit 1
fi
if ! grep -Eq '127\.0\.0\.1:15435|localhost:15435' "${ENV_FILE}"; then
  echo "shadow DATABASE_URL must target isolated restore port 15435"
  exit 1
fi

id valueor-shadow >/dev/null 2>&1 || useradd --system --home "${ROOT}" --shell /usr/sbin/nologin valueor-shadow
install -d -m 0750 -o valueor-shadow -g valueor-shadow "${ROOT}" "${ROOT}/releases" "${ROOT}/storage" "${ROOT}/logs"
install -d -m 0750 -o root -g valueor-shadow "${ROOT}/releases/${RELEASE_ID}"
tar -xzf "${ARTIFACT}" -C "${ROOT}/releases/${RELEASE_ID}"
ln -sfn "${ROOT}/releases/${RELEASE_ID}" "${ROOT}/current"
chown -R valueor-shadow:valueor-shadow "${ROOT}/releases/${RELEASE_ID}" "${ROOT}/storage" "${ROOT}/logs"
chmod 0640 "${ENV_FILE}"
chown root:valueor-shadow "${ENV_FILE}"

install -m 0644 "${ROOT}/current/deploy/vps/shadow/systemd/valueor-shadow-api.service" /etc/systemd/system/valueor-shadow-api.service
install -m 0644 "${ROOT}/current/deploy/vps/shadow/systemd/valueor-shadow-gateway.service" /etc/systemd/system/valueor-shadow-gateway.service
install -m 0644 "${ROOT}/current/deploy/vps/shadow/systemd/valueor-shadow-frontend.service" /etc/systemd/system/valueor-shadow-frontend.service
systemctl daemon-reload
systemctl enable valueor-shadow-api.service valueor-shadow-gateway.service valueor-shadow-frontend.service
systemctl restart valueor-shadow-api.service valueor-shadow-gateway.service valueor-shadow-frontend.service

PROD_PID_AFTER="$(systemctl show -p MainPID --value valueor-api)"
PROD_SHA_AFTER="$(cat /opt/valueor-current/RELEASE_SHA)"
if [[ "${PROD_PID_BEFORE}" != "${PROD_PID_AFTER}" || "${PROD_SHA_BEFORE}" != "${PROD_SHA_AFTER}" ]]; then
  echo "Production identity changed during shadow deploy"
  exit 1
fi
echo "shadow_deploy_started release=${RELEASE_ID}"
echo "production_unchanged sha=${PROD_SHA_AFTER} pid=${PROD_PID_AFTER}"
