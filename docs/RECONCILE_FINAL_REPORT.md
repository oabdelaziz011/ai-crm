# ValueOR reconcile final report — 2026-12-18

PR: https://github.com/oabdelaziz011/ai-crm/pull/108  
Branch: `release/prod-hotfix-reconcile-2026-12-18` @ `c1f4100d` (tip; overlay build SHA may be `c1f4100d…` before this docs commit)  
Clean worktree: `D:\ValueOR\_recon_prs\ci-fix-hotfix-reconcile`  
Dirty local tree `feat/evolution-manage-rbac` was **not** reset or bulk-merged.

---

## Implemented and verified

| Item | Evidence |
|---|---|
| Three-way audit | `docs/RECONCILE_THREE_WAY_AUDIT.md` |
| Hotfix branch + logical commits (auth, reminders, locales, products, WA diag, release metadata) | 6 commits on PR #108 |
| Login `invalid_credentials` + first-party code mapping | `auth-errors.test.ts` pass |
| Appointment reminder multi-tenant readiness / test-send (no ValueOR-only gate) | `appointment-reminder-test-send.test.ts`, authorization route tests pass |
| Studio-stable product order (migration 516) + description cap | `website-model.test.ts` + SQL review |
| Public product cards + in-page detail (Contact/Book, no cart) | `website-product-showcase.test.tsx` pass |
| WA BP tokenless diagnose (#10 vs #190) + Meta admin checklist | `whatsapp-business-profile.test.ts` 22/22; `docs/WHATSAPP_BP10_META_ADMIN_GATE.md` |
| Full-SHA `version.json` + `RELEASE_SOURCE.json` helpers + scoped RC script | `buildReleaseSourceJson` unit test; `deploy/vps/scoped-reconcile-rc-deploy.sh` |
| Overlay tarball prepared | `.tmp-reconcile-rc-overlay.tgz` (~794KB, 53 paths) |

## Implemented but not live-tested

| Item | Reason |
|---|---|
| Contabo scoped RC deploy (`…-fp-reconcile1`) | **Blocked**: local `valueor_contabo` key is aes256-encrypted; `ssh-agent` unavailable → `Permission denied` to `root@45.94.66.210` |
| Migration `516_website_public_products_studio_order.sql` on Contabo DB | Requires host access / DB apply after deploy |
| Reminder migrations 503–515 / 512 / 515 on Contabo | Tip may still lag; needs read-write apply after RC |
| FE `/version.json` full SHA + `release_id` on production | Only after FE flip |
| Public website Studio order / AR-EN mobile smoke on valueor.org | Only after FE + migration 516 |

## Blocked pending your Meta authorization

| Item | Notes |
|---|---|
| WhatsApp Business Profile GET/UPDATE success for company `2d27f7fb-…` | Code path + diagnose endpoint ready. **Do not disconnect.** Complete Full control on WhatsApp + Messaging assets, Advanced Access, new System User token via Settings UI. See `docs/WHATSAPP_BP10_META_ADMIN_GATE.md`. |

## Not implemented (with reason)

| Item | Reason |
|---|---|
| Bulk merge of dirty Evolution/RBAC/email local tree | Explicitly out of scope; preserved on `feat/evolution-manage-rbac` |
| Cart / variants / stock on public website | Product decision: PDP-lite only |
| New `/products/:id` route | Path guards / public RPC; in-page sheet instead |
| Official `systemd-release-deploy.sh` / GitHub `vps-deploy` | Would wipe first-party overlays |

---

## Remaining three-way diffs

| Layer | State |
|---|---|
| `origin/main` | Still at `3e08f82d…` until PR #108 merges |
| Hotfix PR | Ahead of main with verified hotfix set |
| Production Contabo | Still on prior overlay (`remind-enable1` / related); **RC not flipped** |
| Dirty local | Untouched; still diverges heavily from main |

---

## Unblock Contabo RC deploy (you)

```powershell
Get-Service ssh-agent | Set-Service -StartupType Manual
Start-Service ssh-agent
ssh-add $env:USERPROFILE\.ssh\valueor_contabo
ssh -i $env:USERPROFILE\.ssh\valueor_contabo -o IdentitiesOnly=yes -o BatchMode=yes root@45.94.66.210 "echo SSH_OK"
```

Then (from hotfix worktree):

```powershell
scp -i $env:USERPROFILE\.ssh\valueor_contabo `
  .tmp-reconcile-rc-overlay.tgz `
  deploy/vps/scoped-reconcile-rc-deploy.sh `
  root@45.94.66.210:/tmp/
ssh -i $env:USERPROFILE\.ssh\valueor_contabo -o IdentitiesOnly=yes root@45.94.66.210 `
  "sed -i 's/\r$//' /tmp/scoped-reconcile-rc-deploy.sh; mv /tmp/.tmp-reconcile-rc-overlay.tgz /tmp/reconcile-rc-overlay.tgz; VALUEOR_RC_COMMIT=c1f4100d7db1d6daa6172d819c18912f5c752642 VALUEOR_RC_LABEL=fp-reconcile1 VALUEOR_RC_OVERLAY_TGZ=/tmp/reconcile-rc-overlay.tgz bash /tmp/scoped-reconcile-rc-deploy.sh"
```

Abort if health fails. After flip, confirm `https://valueor.org/version.json` has full SHA `c1f4100d…` and apply migration 516 on Contabo DB.
