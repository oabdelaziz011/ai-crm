#!/usr/bin/env bash
# Read-only Contabo verification for final complete resolution.
set -euo pipefail

echo "=== HOST ==="
hostname
date -u +%Y-%m-%dT%H:%M:%SZ

echo "=== RELEASES ==="
readlink -f /opt/valueor-current 2>/dev/null || true
ls -1 /opt/valueor-releases 2>/dev/null | tail -8 || true
readlink -f /var/www/valueor 2>/dev/null || true
ls -1 /opt/valueor-frontend-releases 2>/dev/null | tail -8 || true

echo "=== API LOCAL HEALTH ==="
for url in \
  http://127.0.0.1:3000/api/health \
  http://127.0.0.1:3000/api/healthz \
  http://127.0.0.1:8080/api/health \
  http://127.0.0.1:5000/api/health; do
  code=$(curl -sS -o /tmp/vo_health.json -w '%{http_code}' "$url" 2>/dev/null || echo fail)
  echo "$url -> $code"
  if [ "$code" = "200" ]; then
    head -c 300 /tmp/vo_health.json; echo
    break
  fi
done

echo "=== ENV FLAG NAMES (values redacted) ==="
ENV_FILE=""
for cand in /opt/valueor-current/.env /opt/valueor/.env /etc/valueor/api.env; do
  if [ -f "$cand" ]; then ENV_FILE="$cand"; break; fi
done
echo "env_file=${ENV_FILE:-missing}"
if [ -n "$ENV_FILE" ]; then
  grep -E '^(VALUEOR_TOPOLOGY|WHATSAPP_EMBEDDED_SIGNUP_ENABLED|EVOLUTION_WHATSAPP_ENABLED|EVOLUTION_API_|EVOLUTION_WEBHOOK|SESSION_DATABASE_URL|DATABASE_URL)=' "$ENV_FILE" \
    | sed -E 's/=.*/=<redacted>/' || true
fi

echo "=== FE META ==="
grep -o 'name="valueor-build" content="[^"]*"' /var/www/valueor/index.html 2>/dev/null || true
grep -o 'supabase.valueor.org\|api.valueor.org\|embedded_signup\|VITE_WHATSAPP' /var/www/valueor/assets/*.js 2>/dev/null | head -20 || true
# Check baked flag false marker in JS bundles without dumping secrets
python3 - <<'PY'
import pathlib,re
root=pathlib.Path('/var/www/valueor')
text=''
for p in list(root.glob('assets/*.js'))[:80]:
    try:
        text += p.read_text(errors='ignore')
    except Exception:
        pass
for needle in ['supabase.valueor.org','api.valueor.org','WHATSAPP_EMBEDDED_SIGNUP','embeddedSignup','embedded_signup']:
    print(f'needle={needle} present={needle in text}')
# look for explicit false bake near embedded signup enable
m=re.search(r'WHATSAPP_EMBEDDED_SIGNUP_ENABLED["\']?\s*[:=]\s*["\']?(true|false)', text, re.I)
print('vite_es_flag_match', m.group(0) if m else None)
PY

echo "=== DOCKER ==="
docker ps --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}' | head -40 || true

echo "=== MIGRATION LEDGER + USAGE GRANTS (RO) ==="
DB_CID=$(docker ps -qf name=supabase-db | head -1)
if [ -z "$DB_CID" ]; then
  DB_CID=$(docker ps --format '{{.Names}}' | grep -E 'db|postgres' | head -1 || true)
  if [ -n "${DB_CID:-}" ]; then
    DB_CID=$(docker ps -qf name="$DB_CID" | head -1)
  fi
fi
echo "db_container=${DB_CID:-missing}"
if [ -n "${DB_CID:-}" ]; then
  docker exec "$DB_CID" psql -U postgres -d postgres -v ON_ERROR_STOP=1 <<'SQL'
SELECT version
FROM supabase_migrations.schema_migrations
ORDER BY version DESC
LIMIT 8;

SELECT
  has_schema_privilege('anon', 'internal', 'USAGE') AS anon_usage,
  has_schema_privilege('authenticated', 'internal', 'USAGE') AS authenticated_usage,
  has_schema_privilege('service_role', 'internal', 'USAGE') AS service_role_usage,
  has_schema_privilege('postgres', 'internal', 'USAGE') AS postgres_usage;

SELECT nspname
FROM pg_namespace
WHERE nspname = 'internal';

SELECT grantee, privilege_type
FROM information_schema.usage_privileges
WHERE object_schema = 'internal' AND object_type = 'SCHEMA'
ORDER BY 1,2;
SQL
fi

echo "=== BACKUPS ==="
ls -1dt /var/lib/valueor/release-backups/* 2>/dev/null | head -5 || true
ls -1dt /opt/valueor-supabase/inventory/* 2>/dev/null | head -5 || true
ls -1dt /var/lib/valueor/db-backups/* 2>/dev/null | head -5 || true
ls -1dt /opt/valueor-supabase/backups/* 2>/dev/null | head -5 || true

echo "=== EVOLUTION ==="
docker ps -a --format '{{.Names}} {{.Status}}' | grep -i evolution || echo 'no_evolution_container'
ss -lntp | grep -E ':8080|:8081|:8082' || true

echo "=== DONE ==="
