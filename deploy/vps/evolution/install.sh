#!/usr/bin/env bash
# Install Evolution stack on Contabo. Does NOT enable ValueOR Evolution flag.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

if [ ! -f .env ]; then
  echo "Missing .env — copy env.example and set secrets first." >&2
  exit 1
fi

# shellcheck disable=SC1091
set -a; . ./.env; set +a

if [ -z "${EVOLUTION_API_KEY:-}" ] || [ "${EVOLUTION_API_KEY}" = "change-me-long-random" ]; then
  echo "EVOLUTION_API_KEY must be set to a strong unique value." >&2
  exit 1
fi
if [ -z "${EVOLUTION_POSTGRES_PASSWORD:-}" ] || [ "${EVOLUTION_POSTGRES_PASSWORD}" = "change-me-db-password" ]; then
  echo "EVOLUTION_POSTGRES_PASSWORD must be set." >&2
  exit 1
fi

echo "Pulling images..."
docker compose pull
echo "Starting Evolution (loopback :8089 only)..."
docker compose up -d
echo "ValueOR EVOLUTION_WHATSAPP_ENABLED remains unchanged (keep false until E2E)."
./healthcheck.sh
