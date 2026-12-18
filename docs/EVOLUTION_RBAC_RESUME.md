# Resuming Evolution / RBAC work

The Production baseline branch does **not** include unreviewed Evolution/RBAC changes.

## Preserved artifacts

| Artifact | Location |
|----------|----------|
| Backup branch | `backup/evo-rbac-dirty-20261218` @ `7af54a7316989d4dd89e41b0250be09a2f069188` |
| Clean checkout worktree | `D:\ValueOR\_recon_prs\ci-fix-evolution-rbac-preserved` |
| Original dirty workspace | `D:\ValueOR\_recon_prs\ci-fix` on `feat/evolution-manage-rbac` (uncommitted work preserved) |

## Resume options

1. Continue in the dirty workspace: open `D:\ValueOR\_recon_prs\ci-fix` (do not reset/clean).
2. Clean snapshot: `git checkout backup/evo-rbac-dirty-20261218` or use the preserved worktree.
3. Rebase/port onto baseline later: start from `release/prod-baseline-c2245-2026-12-18`, then selectively cherry-pick or copy reviewed files from the backup branch — never bulk-merge the dirty tree.

## Do not

- Merge `backup/evo-rbac-dirty-20261218` into the Production baseline without review.
- Force-push or discard the dirty `feat/evolution-manage-rbac` workspace.
