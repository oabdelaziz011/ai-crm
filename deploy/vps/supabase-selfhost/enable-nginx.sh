#!/usr/bin/env bash
# Enable Nginx site for supabase.valueor.org (loopback → Kong). Does not touch prod FE/API.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIRM="${CONFIRM:-}"
SITE_NAME="supabase.valueor.org"
SRC="${SCRIPT_DIR}/nginx-supabase.valueor.org.conf"
AVAILABLE="/etc/nginx/sites-available/${SITE_NAME}"
ENABLED="/etc/nginx/sites-enabled/${SITE_NAME}"

if [[ "${CONFIRM}" != "enable-supabase-nginx" ]]; then
  echo "Refusing: set CONFIRM=enable-supabase-nginx"
  exit 1
fi
if [[ "$(id -u)" -ne 0 ]]; then
  echo "must run as root"
  exit 1
fi
if [[ ! -f "${SRC}" ]]; then
  echo "missing ${SRC}"
  exit 1
fi

install -m 0644 "${SRC}" "${AVAILABLE}"
ln -sfn "${AVAILABLE}" "${ENABLED}"
nginx -t
systemctl reload nginx
echo "nginx_site=${SITE_NAME} enabled=ok"
echo "Ensure Cloudflare DNS A/AAAA for ${SITE_NAME} points at this Contabo origin and the Origin cert SANs include it."
