#!/usr/bin/env bash
# Snapshot Production env pointers + FE/API release SHAs before cutover (no secret values printed).
set -euo pipefail

INSTALL_ROOT="${INSTALL_ROOT:-/opt/valueor-supabase}"
OUT_DIR="${INSTALL_ROOT}/inventory"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="${OUT_DIR}/pre-cutover-${STAMP}.txt"

mkdir -p "${OUT_DIR}"
{
  echo "captured_at_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "hostname=$(hostname)"
  echo "api_current=$(readlink -f /opt/valueor-current 2>/dev/null || true)"
  echo "fe_current=$(readlink -f /var/www/valueor 2>/dev/null || true)"
  if [[ -f /opt/valueor/.env ]]; then
    awk -F= '
      $1=="SUPABASE_URL" || $1=="VITE_SUPABASE_URL" || $1=="DATABASE_URL" {
        key=$1; val=substr($0,index($0,"=")+1);
        if (key=="DATABASE_URL") {
          gsub(/:[^@/]+@/, ":***@", val);
        }
        print key "=" val;
      }
    ' /opt/valueor/.env
  else
    echo "prod_env=missing"
  fi
  if [[ -f /var/www/valueor/version.json ]]; then
    echo "fe_version_json=$(tr -d '\n' </var/www/valueor/version.json)"
  fi
} | tee "${OUT}"

cp -a /opt/valueor/.env "${OUT_DIR}/opt-valueor.env.${STAMP}.bak" 2>/dev/null || true
chmod 600 "${OUT_DIR}/opt-valueor.env.${STAMP}.bak" 2>/dev/null || true
ln -sfn "$(basename "${OUT}")" "${OUT_DIR}/pre-cutover-latest.txt"
echo "inventory_ok path=${OUT}"
