#!/usr/bin/env bash
# Read-only Contabo capacity gate for ValueOR self-hosted Supabase.
# Exit 0 = pass, 2 = hard fail (RAM/disk), 1 = other error.
set -euo pipefail

# Contabo "8 GB" SKUs commonly report ~7941 MiB MemTotal (not a full 8192).
MIN_RAM_MB="${MIN_RAM_MB:-7600}"
MIN_DISK_GB="${MIN_DISK_GB:-40}"
INSTALL_ROOT="${INSTALL_ROOT:-/opt/valueor-supabase}"

echo "=== valueor supabase-selfhost preflight ==="
echo "host=$(hostname)"
echo "user=$(whoami)"
echo "utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "install_root=$INSTALL_ROOT"
echo "min_ram_mb=$MIN_RAM_MB min_disk_gb=$MIN_DISK_GB"

echo "=== memory ==="
free -h || true
mem_available_kb="$(awk '/MemAvailable:/ {print $2}' /proc/meminfo)"
mem_total_kb="$(awk '/MemTotal:/ {print $2}' /proc/meminfo)"
mem_available_mb=$((mem_available_kb / 1024))
mem_total_mb=$((mem_total_kb / 1024))
echo "mem_total_mb=$mem_total_mb"
echo "mem_available_mb=$mem_available_mb"

echo "=== disk ==="
df -h / /opt /var 2>/dev/null || df -h /
disk_avail_kb="$(df -Pk /opt 2>/dev/null | awk 'NR==2{print $4}')"
if [[ -z "${disk_avail_kb:-}" ]]; then
  disk_avail_kb="$(df -Pk / | awk 'NR==2{print $4}')"
fi
disk_avail_gb=$((disk_avail_kb / 1024 / 1024))
echo "disk_avail_gb=$disk_avail_gb"

echo "=== docker ==="
if command -v docker >/dev/null 2>&1; then
  docker --version
  docker compose version 2>/dev/null || docker-compose --version 2>/dev/null || echo "compose=missing"
  docker info --format 'docker_ok=1 ncpu={{.NCPU}} mem_total={{.MemTotal}}' 2>/dev/null || echo "docker_info=failed"
else
  echo "docker=missing"
fi

echo "=== production topology (read-only) ==="
ls -la /opt/valueor /opt/valueor-current /var/www/valueor 2>&1 | head -n 30 || true
systemctl is-active valueor-api.service 2>&1 || true
ss -lnt 2>/dev/null | awk 'NR==1 || /:(80|443|3001|5432|8000)\s/' || true

fail=0
if (( mem_total_mb < MIN_RAM_MB )); then
  echo "FAIL: MemTotal ${mem_total_mb}MB < required ${MIN_RAM_MB}MB"
  fail=1
else
  echo "PASS: MemTotal ${mem_total_mb}MB >= ${MIN_RAM_MB}MB"
fi
if (( disk_avail_gb < MIN_DISK_GB )); then
  echo "FAIL: free disk ${disk_avail_gb}GB < required ${MIN_DISK_GB}GB"
  fail=1
else
  echo "PASS: free disk ${disk_avail_gb}GB >= ${MIN_DISK_GB}GB"
fi
if ! command -v docker >/dev/null 2>&1; then
  echo "FAIL: docker is not installed"
  fail=1
fi

if (( fail == 1 )); then
  echo "preflight_result=FAIL"
  exit 2
fi
echo "preflight_result=PASS"
exit 0
