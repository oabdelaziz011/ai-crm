#!/usr/bin/env bash
# Finish Option A using already-validated dump from 20261211T213133Z (or newest pre-495 dump).
# Does not re-run GRANT SQL. Uses SQL file via docker exec -i.
set -euo pipefail

TS=$(date -u +%Y%m%dT%H%M%SZ)
EVIDENCE=/opt/valueor-supabase/inventory/mig495-option-a-finish-${TS}.txt
DUMP=$(ls -1t /opt/valueor-supabase/backups/selfhost-pre-495-ledger-*.dump 2>/dev/null | head -1)
SQL_FILE=/tmp/_contabo_mig495_option_a.sql

exec > >(tee -a "$EVIDENCE") 2>&1
echo "=== FINISH START ${TS} ==="
echo "using_dump=$DUMP"
test -s "$DUMP"
test -f "${DUMP}.sha256"
cat "${DUMP}.sha256"
test -f "$SQL_FILE"

DB=$(docker ps -qf name=supabase-db | head -1)
echo "db=$DB"

HAS_494=$(docker exec "$DB" psql -U postgres -d postgres -Atc "select count(*) from supabase_migrations.schema_migrations where version='494';")
HAS_495=$(docker exec "$DB" psql -U postgres -d postgres -Atc "select count(*) from supabase_migrations.schema_migrations where version='495';")
MAX_VER=$(docker exec "$DB" psql -U postgres -d postgres -Atc "select version from supabase_migrations.schema_migrations order by version desc limit 1;")
GRANTS=$(docker exec "$DB" psql -U postgres -d postgres -Atc "select has_schema_privilege('anon','internal','USAGE')||','||has_schema_privilege('authenticated','internal','USAGE')||','||has_schema_privilege('service_role','internal','USAGE')||','||has_schema_privilege('postgres','internal','USAGE');")
echo "pre has_494=$HAS_494 has_495=$HAS_495 max=$MAX_VER grants=$GRANTS"

if [ "$HAS_494" != "1" ] || [ "$HAS_495" != "0" ] || [ "$MAX_VER" != "494" ]; then
  echo "STOP: preconditions failed"
  exit 4
fi
case "$GRANTS" in t,t,t,t|true,true,true,true) ;; *) echo "STOP: grants"; exit 7 ;; esac

echo "=== APPLY SQL FILE (as supabase_admin; table owner) ==="
# schema_migrations is owned by supabase_admin; role postgres cannot INSERT.
docker exec -i "$DB" psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 < "$SQL_FILE"
echo "psql_exit=$?"

POST_MAX=$(docker exec "$DB" psql -U postgres -d postgres -Atc "select version from supabase_migrations.schema_migrations order by version desc limit 1;")
POST_495=$(docker exec "$DB" psql -U postgres -d postgres -Atc "select count(*) from supabase_migrations.schema_migrations where version='495';")
POST_GRANTS=$(docker exec "$DB" psql -U postgres -d postgres -Atc "select has_schema_privilege('anon','internal','USAGE')||','||has_schema_privilege('authenticated','internal','USAGE')||','||has_schema_privilege('service_role','internal','USAGE')||','||has_schema_privilege('postgres','internal','USAGE');")
echo "post_max=$POST_MAX post_has_495=$POST_495 post_grants=$POST_GRANTS"
docker exec "$DB" psql -U postgres -d postgres -c "select version, name from supabase_migrations.schema_migrations where version in ('493','494','495') order by version;"

GRANTS_OK=0
case "$POST_GRANTS" in t,t,t,t|true,true,true,true) GRANTS_OK=1 ;; esac
if [ "$POST_MAX" != "495" ] || [ "$POST_495" != "1" ] || [ "$GRANTS_OK" != "1" ]; then
  echo "STOP: post-verify failed"
  exit 10
fi

echo "status=SUCCESS"
echo "ledger=495"
echo "dump=$DUMP"
echo "evidence=$EVIDENCE"
echo "DONE"
