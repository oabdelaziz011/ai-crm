#!/usr/bin/env bash
set -euo pipefail

echo "=== API PROCESS / PORTS ==="
systemctl is-active valueor-api 2>/dev/null || true
systemctl status valueor-api --no-pager -l 2>/dev/null | head -25 || true
ss -lntp | grep -E 'node|valueor|3000|4000|5000|8080' || true
curl -sS -o /tmp/vo_pub_health.json -w 'public_api_health=%{http_code}\n' https://api.valueor.org/api/health || true
head -c 200 /tmp/vo_pub_health.json; echo

echo "=== SAFE FLAG VALUES ==="
python3 - <<'PY'
from pathlib import Path
p=Path('/opt/valueor/.env')
wanted={'VALUEOR_TOPOLOGY','WHATSAPP_EMBEDDED_SIGNUP_ENABLED','EVOLUTION_WHATSAPP_ENABLED','EVOLUTION_API_BASE_URL','EVOLUTION_WEBHOOK_BASE_URL'}
for line in p.read_text(errors='ignore').splitlines():
    if not line or line.startswith('#') or '=' not in line: continue
    k,v=line.split('=',1)
    if k in wanted:
        if 'URL' in k:
            print(f'{k}={"set" if v.strip() else "empty"}')
        else:
            print(f'{k}={v.strip()}')
PY

echo "=== MIGRATION LEDGER ==="
DB_CID=$(docker ps -qf name=supabase-db | head -1)
echo "db=$DB_CID"
docker exec "$DB_CID" psql -U postgres -d postgres -c "select version from supabase_migrations.schema_migrations order by version desc limit 8;"
docker exec "$DB_CID" psql -U postgres -d postgres -c "select has_schema_privilege('anon','internal','USAGE') as anon_usage, has_schema_privilege('authenticated','internal','USAGE') as authenticated_usage, has_schema_privilege('service_role','internal','USAGE') as service_role_usage, has_schema_privilege('postgres','internal','USAGE') as postgres_usage;"
docker exec "$DB_CID" psql -U postgres -d postgres -c "select grantee, privilege_type from information_schema.usage_privileges where object_schema='internal' and object_type='SCHEMA' order by 1,2;"
docker exec "$DB_CID" psql -U postgres -d postgres -c "select version from supabase_migrations.schema_migrations where version in ('494','495');"

echo "=== FE ES FLAG SCAN ==="
python3 - <<'PY'
import pathlib,re
text=''
for p in pathlib.Path('/var/www/valueor/assets').glob('*.js'):
    try: text += p.read_text(errors='ignore')
    except Exception: pass
# Vite typically inlines as JSON true/false near import.meta.env
patterns=[
 r'VITE_WHATSAPP_EMBEDDED_SIGNUP_ENABLED',
 r'embeddedSignupEnabled',
 r'whatsappEmbeddedSignupEnabled',
 r'EMBEDDED_SIGNUP',
]
for pat in patterns:
    print(pat, 'count=', len(re.findall(pat, text)))
# look for false/true literals next to WHATSAPP strings in index bundle only
idx=pathlib.Path('/var/www/valueor/assets')
cands=list(idx.glob('index-*.js'))
print('index_bundles', [c.name for c in cands])
for c in cands:
    t=c.read_text(errors='ignore')
    for m in re.finditer(r'.{0,40}WHATSAPP.{0,80}', t):
        s=m.group(0).replace('\n',' ')
        if 'SIGNUP' in s or 'Embedded' in s or 'embedded' in s:
            print('ctx:', s[:120])
PY

echo "=== RESOURCES ==="
free -h | head -3
df -h / /var /opt | head -10
nproc

echo DONE
