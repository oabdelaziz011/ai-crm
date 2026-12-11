#!/usr/bin/env bash
set -euo pipefail
echo "=== RELEASES ==="
readlink -f /opt/valueor-current || true
readlink -f /var/www/valueor || true
grep -o "name=\"valueor-build\" content=\"[^\"]*\"" /var/www/valueor/index.html || true
echo "=== FLAGS ==="
python3 - <<'PY'
from pathlib import Path
p=Path('/opt/valueor/.env')
for k in ['VALUEOR_TOPOLOGY','WHATSAPP_EMBEDDED_SIGNUP_ENABLED','EVOLUTION_WHATSAPP_ENABLED']:
  for line in p.read_text(errors='ignore').splitlines():
    if line.startswith(k+'='):
      print(line); break
  else:
    print(k+'=<unset>')
PY
echo "=== LEDGER+USAGE ==="
DB=$(docker ps -qf name=supabase-db | head -1)
docker exec "$DB" psql -U postgres -d postgres -c "select version from supabase_migrations.schema_migrations order by version desc limit 5;"
docker exec "$DB" psql -U postgres -d postgres -c "select has_schema_privilege('anon','internal','USAGE') a, has_schema_privilege('authenticated','internal','USAGE') u, has_schema_privilege('service_role','internal','USAGE') s, has_schema_privilege('postgres','internal','USAGE') p;"
docker exec "$DB" psql -U postgres -d postgres -c "select version from supabase_migrations.schema_migrations where version='495';"
echo "=== RESOURCES ==="
free -h | head -2; df -h / | tail -1; nproc
docker ps -a --format '{{.Names}} {{.Status}}' | grep -i evolution || echo no_evolution
ss -lntp | grep 8089 || echo no_8089