#!/usr/bin/env bash
# Install nightly selfhost pg_dump timer (rollback / DR kit).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TRUSTED_LIB="${VALUEOR_SELFHOST_TRUSTED_LIB:-/usr/local/lib/valueor-selfhost}"
INSTALL_ROOT="${INSTALL_ROOT:-/opt/valueor-supabase}"
CONFIRM="${CONFIRM:-}"

if [[ "${CONFIRM}" != "install-nightly-dump" ]]; then
  echo "Refusing: set CONFIRM=install-nightly-dump"
  exit 1
fi
if [[ "$(id -u)" -ne 0 ]]; then
  echo "must run as root"
  exit 1
fi

install -d -m 0755 "${TRUSTED_LIB}/bin"
install -m 0755 "${SCRIPT_DIR}/nightly-dump.sh" "${TRUSTED_LIB}/bin/nightly-dump.sh"
chown root:root "${TRUSTED_LIB}/bin/nightly-dump.sh"

install -m 0644 "${SCRIPT_DIR}/systemd/valueor-selfhost-nightly-dump.service" /etc/systemd/system/valueor-selfhost-nightly-dump.service
install -m 0644 "${SCRIPT_DIR}/systemd/valueor-selfhost-nightly-dump.timer" /etc/systemd/system/valueor-selfhost-nightly-dump.timer
sed -i 's|^ExecStart=.*|ExecStart=/usr/local/lib/valueor-selfhost/bin/nightly-dump.sh|' \
  /etc/systemd/system/valueor-selfhost-nightly-dump.service

mkdir -p "${INSTALL_ROOT}/backups" "${INSTALL_ROOT}/logs"
systemctl daemon-reload
systemctl enable --now valueor-selfhost-nightly-dump.timer
systemctl status valueor-selfhost-nightly-dump.timer --no-pager || true
echo "nightly_dump_installed=ok exec=/usr/local/lib/valueor-selfhost/bin/nightly-dump.sh"
