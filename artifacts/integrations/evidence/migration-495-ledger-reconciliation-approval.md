# Migration 495 — Ledger reconciliation (APPROVAL REQUIRED)

**Status:** EXECUTED — Option A SUCCESS (2026-12-11T21:32:25Z)  
**Verified (UTC):** 2026-12-11T12:05:00Z via Contabo RO SSH (re-verified)  
**DB ledger live:** `495` (`has_495=1`) — post Option A  
**Ledger table shape:** `version text PK`, optional `name`/`statements` (recent 492–494 rows store **version only**)  
**Production data impact if Option A:** metadata only (migration history row)

## File + checksum

| Item | Value |
|------|-------|
| Path | `supabase/migrations/495_restore_internal_schema_usage_grants.sql` |
| SHA256 | `59920fbe3e5fd6b9411bf7d03ef2139f823cba83b60161f2fcabbcf9c258f054` |
| Statements | 4× idempotent `GRANT USAGE ON SCHEMA internal` (postgres, service_role, authenticated, anon) |

## Live effect verification (read-only)

```
anon_usage | authenticated_usage | service_role_usage | postgres_usage
t          | t                   | t                  | t
```

`supabase_migrations.schema_migrations` max version: **494**  
Row for `495`: **absent**

Conclusion: **all SQL effects of migration 495 are already present**. Safe candidate for **ledger-only** reconciliation (Option A). Re-running the GRANT SQL is harmless but unnecessary; blind ledger INSERT without this proof is forbidden.

## Fresh backup before any DB write

Existing verified dumps (do not delete):

- `/opt/valueor-supabase/backups/selfhost-20261211T013101Z.dump` (+ `.sha256`)
- Release backup: `/var/lib/valueor/release-backups/20261211T040826Z-rollout-7925fbbc7ae065ed`

**Before executing Option A or B, create a fresh dump:**

```bash
# Contabo — example (adjust compose project path as used on host)
ts=$(date -u +%Y%m%dT%H%M%SZ)
docker exec supabase-db pg_dump -U postgres -Fc -d postgres \
  > /opt/valueor-supabase/backups/selfhost-pre-495-ledger-${ts}.dump
sha256sum /opt/valueor-supabase/backups/selfhost-pre-495-ledger-${ts}.dump \
  | tee /opt/valueor-supabase/backups/selfhost-pre-495-ledger-${ts}.dump.sha256
```

Verify dump non-empty + checksum before proceeding.

## Option A — ledger-only (preferred)

Insert history row only. Does **not** re-execute GRANTs.

```sql
BEGIN;
-- Preconditions
SELECT version FROM supabase_migrations.schema_migrations WHERE version = '494';
SELECT version FROM supabase_migrations.schema_migrations WHERE version = '495'; -- must be 0 rows
SELECT
  has_schema_privilege('anon', 'internal', 'USAGE') AS anon_usage,
  has_schema_privilege('authenticated', 'internal', 'USAGE') AS authenticated_usage,
  has_schema_privilege('service_role', 'internal', 'USAGE') AS service_role_usage,
  has_schema_privilege('postgres', 'internal', 'USAGE') AS postgres_usage;
-- Expect all true. Abort if any false.

-- Contabo ledger rows 492–494 are version-only (name/statements null).
INSERT INTO supabase_migrations.schema_migrations (version)
VALUES ('495');

SELECT version FROM supabase_migrations.schema_migrations ORDER BY version DESC LIMIT 3;
COMMIT;
```

Do **not** invent `name`/`statements` unless aligning with a migrator that requires them; matching the existing Contabo pattern (version-only) avoids framework mismatch.

## Option B — idempotent migrator run

Apply migration 495 via the normal Contabo migrator (re-runs idempotent GRANTs), then confirm ledger = 495 and USAGE still true.

## Rollback

- Option A: `DELETE FROM supabase_migrations.schema_migrations WHERE version = '495';` (only if insert was wrong; does not revoke USAGE).
- Option B: USAGE grants remain correct; ledger DELETE same as above if needed.
- Full restore: restore the fresh pre-change dump.

## Explicit approval gate

Reply with one of:

1. `APPROVE Option A ledger-only for migration 495` + confirm fresh dump path  
2. `APPROVE Option B migrator for migration 495` + confirm fresh dump path  
3. `DO NOT CHANGE ledger`

No Production DB write will be performed without that approval.

