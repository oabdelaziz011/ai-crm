# ValueOR — Prerequisite Approval (function-only)

## Status: **APPLIED — PASS**

**Applied UTC:** 2026-11-18T23:47:55.461Z  
**Evidence:** `scripts/ops/PRODUCTION-PREREQ-APPLY-RESULT.json`  
- `company_workspace_unlocked` = true  
- anon execute = false; authenticated/service_role = true  
- history `392` **not** recorded  
- 447 unchanged (`whatsapp_connection_lifecycle`)

### Verdict

| Question | Answer |
|----------|--------|
| Missing Production object | `public.company_workspace_unlocked(uuid)` |
| Source | `392_suspended_workspace_hard_lock.sql` §1 only |
| Function-only sufficient for approved repair? | **YES** |
| Wholesale 392 required? | **NO** (not for unblocking `20261118144500`) |
| Weakens existing RLS? | **NO** — adds helper only; no policy drop/alter; no anon execute |

### Why function-only is enough

The approved forward file fails only when creating RLS/`provision` paths that **call** `company_workspace_unlocked`.  
It does not require:
- §2 rewrite of `internal.is_feature_enabled`
- §3 RESTRICTIVE policy sweep across all existing `company_id` tables

Those §2/§3 changes are broader security posture work and are out of scope for this unblock.

### Dependencies already present on Production

- `public.is_super_admin()` — present  
- `public.companies` — present  

### Exact artifact

| Field | Value |
|-------|--------|
| File | `scripts/ops/PRODUCTION-PREREQ-company_workspace_unlocked.sql` |
| SHA256 | `7a459038794642b3b410fe7e2dc6bbbcb4e7f507723019ffe04dea23803e876d` |
| Method | SQL Editor / single-file execute only |
| History | **Do not** record version `392` for this function-only apply |
| After success | Re-run approved `20261118144500…` (separate already-approved apply) |

### Approval sentence (required)

> I approve Production apply of prerequisite `PRODUCTION-PREREQ-company_workspace_unlocked.sql` SHA256 `7a459038794642b3b410fe7e2dc6bbbcb4e7f507723019ffe04dea23803e876d` (function-only; not wholesale 392) on project `lfbtnskmvibikalsxwsm`.
