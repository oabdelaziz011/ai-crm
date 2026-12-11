#!/usr/bin/env bash
# Stop Evolution containers. Keeps volumes by default (data preserved).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"
docker compose down
echo "Evolution stopped. Volumes retained (valueor_evolution_postgres_data)."
echo "To wipe data: docker volume rm valueor_evolution_postgres_data"
