#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TRUSTED_LIB="${VALUEOR_SELFHOST_TRUSTED_LIB:-/usr/local/lib/valueor-selfhost}"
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

# Keep ExecStart under the trusted root-owned lib (not under a potentially looser INSTALL_ROOT).
install -d -m 0755 "${TRUSTED_LIB}/bin"
install -m 0755 "${SCRIPT_DIR}/memory-alert.sh" "${TRUSTED_LIB}/bin/memory-alert.sh"
chown root:root "${TRUSTED_LIB}/bin/memory-alert.sh"

install -m 0644 "${SCRIPT_DIR}/systemd/valueor-memory-alert.service" /etc/systemd/system/valueor-memory-alert.service
install -m 0644 "${SCRIPT_DIR}/systemd/valueor-memory-alert.timer" /etc/systemd/system/valueor-memory-alert.timer
# Ensure unit points at trusted path even if an older unit file was edited.
sed -i 's|^ExecStart=.*|ExecStart=/usr/local/lib/valueor-selfhost/bin/memory-alert.sh|' \
  /etc/systemd/system/valueor-memory-alert.service

mkdir -p "${INSTALL_ROOT}/logs"
systemctl daemon-reload
systemctl enable --now valueor-memory-alert.timer
systemctl start valueor-memory-alert.service || true
systemctl status valueor-memory-alert.timer --no-pager || true
echo "memory_alert_installed=ok exec=/usr/local/lib/valueor-selfhost/bin/memory-alert.sh"
