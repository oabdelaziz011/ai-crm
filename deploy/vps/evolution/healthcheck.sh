#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

echo "compose ps:"
docker compose ps
echo
code=$(curl -sS -o /tmp/evo_health.txt -w '%{http_code}' http://127.0.0.1:8089/ || echo fail)
echo "loopback_health_http=$code"
head -c 200 /tmp/evo_health.txt 2>/dev/null || true
echo
ss -lntp | grep ':8089' || echo "WARN: nothing listening on 127.0.0.1:8089"
# Ensure not bound on all interfaces
if ss -lntp | grep -E '0\.0\.0\.0:8089|:::8089'; then
  echo "ERROR: Evolution port is publicly bound — abort and fix compose ports." >&2
  exit 1
fi
echo "healthcheck_ok"
