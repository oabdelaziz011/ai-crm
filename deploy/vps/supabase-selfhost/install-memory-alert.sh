#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALL_ROOT="${INSTALL_ROOT:-/opt/valueor-supabase}"
CONFIRM="${CONFIRM:-}"

if [[ "${CONFIRM}" != "install-memory-alert" ]]; then
  echo "Refusing: set CONFIRM=install-memory-alert"
  exit 1
fi
if [[ "$(id -u)" -ne 0 ]]; then
  echo "must run as root"
  exit 1
fi

mkdir -p "${INSTALL_ROOT}/bin" "${INSTALL_ROOT}/logs"
install -m 0755 "${SCRIPT_DIR}/memory-alert.sh" "${INSTALL_ROOT}/bin/memory-alert.sh"
install -m 0644 "${SCRIPT_DIR}/systemd/valueor-memory-alert.service" /etc/systemd/system/valueor-memory-alert.service
install -m 0644 "${SCRIPT_DIR}/systemd/valueor-memory-alert.timer" /etc/systemd/system/valueor-memory-alert.timer
systemctl daemon-reload
systemctl enable --now valueor-memory-alert.timer
systemctl start valueor-memory-alert.service || true
systemctl status valueor-memory-alert.timer --no-pager || true
echo "memory_alert_installed=ok"
