#!/usr/bin/env bash
# Migration 495 Option A — ledger-only. Requires explicit human approval (given).
# Stops on any precondition failure. Does NOT re-run GRANT SQL.
set -euo pipefail

TS=$(date -u +%Y%m%dT%H%M%SZ)
DUMP_DIR=/opt/valueor-supabase/backups
DUMP="${DUMP_DIR}/selfhost-pre-495-ledger-${TS}.dump"
SHA_FILE="${DUMP}.sha256"
EVIDENCE=/opt/valueor-supabase/inventory/mig495-option-a-${TS}.txt
mkdir -p "$DUMP_DIR" /opt/valueor-supabase/inventory

exec > >(tee -a "$EVIDENCE") 2>&1

echo "=== MIG495 OPTION A START ${TS} ==="
hostname
date -u +%Y-%m-%dT%H:%M:%SZ

DB=$(docker ps -qf name=supabase-db | head -1)
if [ -z "$DB" ]; then
  echo "STOP: supabase-db container not found"
  exit 2
fi
echo "db_container=$DB"

# Concurrent migrator check — ignore pooler /app/bin/migrate and this script itself
CONC=$(pgrep -af 'apply-migrations|supabase db push|supabase migration' 2>/dev/null \
  | grep -v "$$" \
  | grep -v '/app/bin/migrate' \
  | grep -v 'supavisor' \
  | grep -v '_contabo_mig495_option_a' \
  || true)
if [ -n "$CONC" ]; then
  echo "STOP: possible concurrent migration process"
  echo "$CONC"
  exit 3
fi
echo "concurrent_migrator=none_detected"

echo "=== PREFLIGHT LEDGER + GRANTS ==="
docker exec "$DB" psql -U postgres -d postgres -v ON_ERROR_STOP=1 <<'SQL'
\d supabase_migrations.schema_migrations
SELECT version FROM supabase_migrations.schema_migrations WHERE version = '494';
SELECT count(*)::int AS has_495 FROM supabase_migrations.schema_migrations WHERE version = '495';
SELECT version FROM supabase_migrations.schema_migrations ORDER BY version DESC LIMIT 5;
SELECT
  has_schema_privilege('anon', 'internal', 'USAGE') AS anon_usage,
  has_schema_privilege('authenticated', 'internal', 'USAGE') AS authenticated_usage,
  has_schema_privilege('service_role', 'internal', 'USAGE') AS service_role_usage,
  has_schema_privilege('postgres', 'internal', 'USAGE') AS postgres_usage;
SQL

# Capture preflight into shell vars for hard stops
HAS_494=$(docker exec "$DB" psql -U postgres -d postgres -Atc "select count(*) from supabase_migrations.schema_migrations where version='494';")
HAS_495=$(docker exec "$DB" psql -U postgres -d postgres -Atc "select count(*) from supabase_migrations.schema_migrations where version='495';")
MAX_VER=$(docker exec "$DB" psql -U postgres -d postgres -Atc "select version from supabase_migrations.schema_migrations order by version desc limit 1;")
GRANTS=$(docker exec "$DB" psql -U postgres -d postgres -Atc "select has_schema_privilege('anon','internal','USAGE')||','||has_schema_privilege('authenticated','internal','USAGE')||','||has_schema_privilege('service_role','internal','USAGE')||','||has_schema_privilege('postgres','internal','USAGE');")

echo "has_494=$HAS_494 has_495=$HAS_495 max_version=$MAX_VER grants=$GRANTS"

if [ "$HAS_494" != "1" ]; then
  echo "STOP: expected exactly one row for version 494"
  exit 4
fi
if [ "$HAS_495" != "0" ]; then
  echo "STOP: version 495 already present"
  exit 5
fi
if [ "$MAX_VER" != "494" ]; then
  echo "STOP: max ledger version is not 494 (got $MAX_VER)"
  exit 6
fi
case "$GRANTS" in
  t,t,t,t|true,true,true,true) ;;
  *)
    echo "STOP: USAGE grants not all true ($GRANTS)"
    exit 7
    ;;
esac

echo "=== FRESH DUMP ==="
docker exec "$DB" pg_dump -U postgres -Fc -d postgres > "$DUMP"
SIZE=$(stat -c%s "$DUMP" 2>/dev/null || wc -c < "$DUMP")
echo "dump_path=$DUMP"
echo "dump_size_bytes=$SIZE"
if [ ! -s "$DUMP" ] || [ "$SIZE" -lt 1000000 ]; then
  echo "STOP: dump missing or suspiciously small (<1MB)"
  exit 8
fi
sha256sum "$DUMP" | tee "$SHA_FILE"
DUMP_SHA=$(cut -d' ' -f1 "$SHA_FILE")
echo "dump_sha256=$DUMP_SHA"

echo "=== DUMP LIST VALIDATION (pg_restore --list, no restore) ==="
# Prefer host pg_restore if available; else use postgres image matching dump format.
# Disable pipefail around head — SIGPIPE from head would otherwise abort (exit 141).
set +o pipefail
if command -v pg_restore >/dev/null 2>&1; then
  pg_restore --list "$DUMP" | head -40 || true
  LIST_LINES=$(pg_restore --list "$DUMP" | wc -l)
else
  docker run --rm -v "$DUMP_DIR:/backups:ro" postgres:15-alpine \
    pg_restore --list "/backups/$(basename "$DUMP")" | head -40 || true
  LIST_LINES=$(docker run --rm -v "$DUMP_DIR:/backups:ro" postgres:15-alpine \
    pg_restore --list "/backups/$(basename "$DUMP")" | wc -l)
fi
set -o pipefail
echo "pg_restore_list_lines=$LIST_LINES"
if [ "$LIST_LINES" -lt 20 ]; then
  echo "STOP: pg_restore --list produced too few entries"
  exit 9
fi
echo "dump_validation=PASS"

echo "=== EXECUTE OPTION A (ledger-only) ==="
docker exec "$DB" psql -U postgres -d postgres -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;

-- Preconditions (abort transaction if unexpected)
DO $$
DECLARE
  v494 int;
  v495 int;
  g_anon boolean;
  g_auth boolean;
  g_svc boolean;
  g_pg boolean;
BEGIN
  SELECT count(*) INTO v494 FROM supabase_migrations.schema_migrations WHERE version = '494';
  SELECT count(*) INTO v495 FROM supabase_migrations.schema_migrations WHERE version = '495';
  g_anon := has_schema_privilege('anon', 'internal', 'USAGE');
  g_auth := has_schema_privilege('authenticated', 'internal', 'USAGE');
  g_svc := has_schema_privilege('service_role', 'internal', 'USAGE');
  g_pg := has_schema_privilege('postgres', 'internal', 'USAGE');
  IF v494 <> 1 THEN
    RAISE EXCEPTION 'precondition failed: version 494 count=%', v494;
  END IF;
  IF v495 <> 0 THEN
    RAISE EXCEPTION 'precondition failed: version 495 already exists count=%', v495;
  END IF;
  IF NOT (g_anon AND g_auth AND g_svc AND g_pg) THEN
    RAISE EXCEPTION 'precondition failed: USAGE grants anon=% auth=% svc=% pg=%', g_anon, g_auth, g_svc, g_pg;
  END IF;
END $$;

INSERT INTO supabase_migrations.schema_migrations (version)
VALUES ('495');

SELECT version FROM supabase_migrations.schema_migrations ORDER BY version DESC LIMIT 5;
SELECT count(*)::int AS has_495 FROM supabase_migrations.schema_migrations WHERE version = '495';
SELECT
  has_schema_privilege('anon', 'internal', 'USAGE') AS anon_usage,
  has_schema_privilege('authenticated', 'internal', 'USAGE') AS authenticated_usage,
  has_schema_privilege('service_role', 'internal', 'USAGE') AS service_role_usage,
  has_schema_privilege('postgres', 'internal', 'USAGE') AS postgres_usage;

COMMIT;
SQL

echo "=== POST VERIFY ==="
POST_MAX=$(docker exec "$DB" psql -U postgres -d postgres -Atc "select version from supabase_migrations.schema_migrations order by version desc limit 1;")
POST_495=$(docker exec "$DB" psql -U postgres -d postgres -Atc "select count(*) from supabase_migrations.schema_migrations where version='495';")
POST_GRANTS=$(docker exec "$DB" psql -U postgres -d postgres -Atc "select has_schema_privilege('anon','internal','USAGE')||','||has_schema_privilege('authenticated','internal','USAGE')||','||has_schema_privilege('service_role','internal','USAGE')||','||has_schema_privilege('postgres','internal','USAGE');")
echo "post_max=$POST_MAX post_has_495=$POST_495 post_grants=$POST_GRANTS"
GRANTS_OK=0
case "$POST_GRANTS" in t,t,t,t|true,true,true,true) GRANTS_OK=1 ;; esac
if [ "$POST_MAX" != "495" ] || [ "$POST_495" != "1" ] || [ "$GRANTS_OK" != "1" ]; then
  echo "STOP: post-verify failed"
  exit 10
fi
echo "grants=t,t,t,t"

# Schema object count sanity (no unexpected drop)
OBJ_COUNT=$(docker exec "$DB" psql -U postgres -d postgres -Atc "select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname not in ('pg_catalog','information_schema');")
echo "user_objects_count=$OBJ_COUNT"

echo "=== SUMMARY ==="
echo "status=SUCCESS"
echo "migration_file_sha256_expected=59920fbe3e5fd6b9411bf7d03ef2139f823cba83b60161f2fcabbcf9c258f054"
echo "dump_path=$DUMP"
echo "dump_sha256=$DUMP_SHA"
echo "dump_size_bytes=$SIZE"
echo "evidence=$EVIDENCE"
echo "ledger=495"
echo "grants=t,t,t,t"
echo "DONE"
