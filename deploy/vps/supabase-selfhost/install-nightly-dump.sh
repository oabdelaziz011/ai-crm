#!/usr/bin/env bash
# Install nightly selfhost pg_dump timer (rollback / DR kit).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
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

mkdir -p "${INSTALL_ROOT}/bin" "${INSTALL_ROOT}/backups" "${INSTALL_ROOT}/logs"
install -m 0755 "${SCRIPT_DIR}/nightly-dump.sh" "${INSTALL_ROOT}/bin/nightly-dump.sh"
install -m 0644 "${SCRIPT_DIR}/systemd/valueor-selfhost-nightly-dump.service" /etc/systemd/system/valueor-selfhost-nightly-dump.service
install -m 0644 "${SCRIPT_DIR}/systemd/valueor-selfhost-nightly-dump.timer" /etc/systemd/system/valueor-selfhost-nightly-dump.timer
systemctl daemon-reload
systemctl enable --now valueor-selfhost-nightly-dump.timer
systemctl status valueor-selfhost-nightly-dump.timer --no-pager || true
echo "nightly_dump_installed=ok"
