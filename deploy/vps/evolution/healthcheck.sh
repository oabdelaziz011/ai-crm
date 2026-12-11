#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

echo "compose ps:"
docker compose ps
echo
health_file=$(mktemp)
trap 'rm -f "$health_file"' EXIT
if ! code=$(curl --fail-with-body --silent --show-error --max-time 10 \
  --output "$health_file" --write-out '%{http_code}' http://127.0.0.1:8089/); then
  echo "ERROR: Evolution loopback health probe failed." >&2
  exit 1
fi
echo "loopback_health_http=$code"

evolution_container=$(docker compose ps -q evolution-api)
if [ -z "$evolution_container" ]; then
  echo "ERROR: Evolution container is not running." >&2
  exit 1
fi
container_health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$evolution_container")
echo "container_health=$container_health"
if [ "$container_health" != "healthy" ]; then
  echo "ERROR: Evolution container is not healthy." >&2
  exit 1
fi

if ! ss -lntp | grep -q '127\.0\.0\.1:8089'; then
  echo "ERROR: Evolution is not listening on 127.0.0.1:8089." >&2
  exit 1
fi
# Ensure not bound on all interfaces
if ss -lntp | grep -Eq '0\.0\.0\.0:8089|:::8089'; then
  echo "ERROR: Evolution port is publicly bound — abort and fix compose ports." >&2
  exit 1
fi
echo "healthcheck_ok"
