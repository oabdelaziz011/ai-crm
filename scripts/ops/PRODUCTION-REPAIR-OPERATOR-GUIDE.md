# ValueOR — Operator Guide (Final Reconciliation)

**Readiness decision:** **`BLOCKED`** (`PRODUCTION-REPAIR-READINESS.md`)  
**Reason:** `EXECUTION STRATEGY: BLOCKED` (no authorized Cloud apply method yet).  
**Diagnostics:** 8 gates already collected — do not re-invent gaps.

## 0. Preserve local work

Keep dirty tree and B.2 load-state files. No `git reset/clean/checkout/restore`, no `git add .`.

## 1. What is proven vs not

| Cloud-proven | Local SQL | Still UNKNOWN |
|--------------|-----------|---------------|
| Hole 398–424; tip 447 + numeric `20260728222949` | Migration contents/order | Commercial helper *values* |
| 416 effects absent (legacy RLS) | 416 must precede 420 | Post-apply fail-closed outcome |
| Bucket exists (13 objects) | 404 additive gallery policies | Storage backup completeness |
| 1× product compatible with 418 | Tax/alias SQL | — |
| Tool keys for 419 = 0 | Skip 419 this path | — |

## 2. Immediate next steps (no DDL)

1. **Backup evidence** (still required before any future apply):  
   Dashboard backup ID + UTC completed, and/or offsite dump filename + UTC + SHA256.  
   Note Storage separately (13 branding objects).  
2. **Resolve execution strategy** (blocking):  
   Send Supabase Support the question in `PRODUCTION-REPAIR-READINESS.md` §E, **or** obtain an explicit written internal approval for a **scoped** procedure that:  
   - applies **only** the allowlist in `PRODUCTION-MIGRATION-EXECUTION-LIST.md`,  
   - never re-runs 447 / never applies duplicate local 447,  
   - records history without hand SQL forgery,  
   - uses dry-run review before apply.  
3. Until (2) is solved → **do not apply**.

## 3. Target apply order (AFTER un-BLOCK + backup + written apply approval)

**Minimal WB + tax:**  
398 → 399 → 400 → 401 → 402 → 403 → 404 → 405 → 406 → 407 → 408 → 409 → **416** → 420 → 422 → 424  

**Optional:** 410, 418, 434  
**Skip now:** 419, 421, 423, **447**  

**Hard stop:** any failure; history≠objects; attempt to touch 447; running **420 without 416**.

After each step (or small batch): re-check objects (tables/RPCs/cols).  
End: `repair-postverify-readonly.sql` + REST/RPC smokes.

## 4. Path from here to Website Builder + Catalog Tax

```text
[Now] Diagnostics reconciled → BLOCKED on execution strategy
  → Backup evidence recorded
  → Execution strategy approved (scoped allowlist)
  → Explicit: "Apply Track A/B allowlist on Cloud"
  → Apply minimal order (416 before 420)
  → Postverify + REST (no PGRST205/202/42703)
  → Explicit: "Deploy Phase B.2 FE to Contabo"
  → Website Builder E2E
```

## 5. Rollback

- DB: restore/PITR or offsite dump (whole DB).  
- Storage: not fully covered by DB backup — keep branding objects in mind.  
- FE: Contabo `.previous` / keep SHA until B.2 deploy approval.  
- Keep Vercel `app` + Hetzner.

## 6. Stop conditions

| Condition | Action |
|-----------|--------|
| Readiness BLOCKED | No apply |
| No backup evidence | No apply |
| No scoped execution approval | No apply |
| 420 proposed without 416 | Reject |
| 447 in apply set | Reject |
| Mid-apply failure | STOP → restore |

## 7. What this guide is not

Not approval for migrations, deploy, DNS, Auth, workers, Storage changes, or Vercel/Hetzner retirement.
