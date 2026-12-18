#!/usr/bin/env bash
# Independent shadow health. Does not call Production mutation endpoints.
set -euo pipefail

TOKEN="${SHADOW_ACCESS_TOKEN:-}"
if [[ -z "${TOKEN}" && -f /opt/valueor-shadow/.env ]]; then
  TOKEN="$(awk -F= '/^SHADOW_ACCESS_TOKEN=/{print substr($0, index($0,$2))}' /opt/valueor-shadow/.env | tr -d '\r')"
fi
if [[ -z "${TOKEN}" ]]; then
  echo "SHADOW_ACCESS_TOKEN missing"
  exit 1
fi

echo "shadow_api_direct=$(curl -sS -o /tmp/shadow-api-ready.json -w '%{http_code}' http://127.0.0.1:3032/api/healthz)"
echo "shadow_api_ready=$(curl -sS -o /tmp/shadow-api-ready-body.json -w '%{http_code}' http://127.0.0.1:3032/api/readyz)"
echo "shadow_gateway_unauth=$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:3031/api/healthz)"
echo "shadow_gateway_auth=$(curl -sS -o /dev/null -w '%{http_code}' -H "X-Shadow-Token: ${TOKEN}" http://127.0.0.1:3031/api/healthz)"
echo "shadow_frontend_unauth=$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:5190/)"
echo "shadow_frontend_auth=$(curl -sS -o /dev/null -w '%{http_code}' -H "X-Shadow-Token: ${TOKEN}" http://127.0.0.1:5190/)"
echo "shadow_bind_api=$(ss -ltn | awk '$4 ~ /:3032$/ {print $4}')"
echo "shadow_bind_gateway=$(ss -ltn | awk '$4 ~ /:3031$/ {print $4}')"
echo "shadow_bind_frontend=$(ss -ltn | awk '$4 ~ /:5190$/ {print $4}')"
echo "prod_healthz=$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/api/healthz)"
echo "prod_sha=$(cat /opt/valueor-current/RELEASE_SHA)"
python3 - <<'PY'
import json
body=json.load(open("/tmp/shadow-api-ready-body.json"))
workers=body.get("workers") or {}
print("shadow_ready_status="+str(body.get("status")))
print("shadow_embedding_worker="+str(workers.get("embeddingWorker")))
print("shadow_notification_worker="+str(workers.get("notificationQueue")))
print("shadow_ai_provider_check="+str((body.get("checks") or {}).get("aiProvider")))
PY
