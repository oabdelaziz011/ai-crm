# ValueOR three-way audit (2026-12-18)

## Commits

| Layer | Value |
|---|---|
| `origin/main` / local HEAD | `3e08f82dfd01748114f064421bb1832a11c351d9` |
| Local branch | `feat/evolution-manage-rbac` (~1611 porcelain lines) |
| Production release dir | `3e08f82dfd017481-fp-wa-remind-enable1` |
| Production RELEASE_SHA file | older base `c27ff3a1...` + scoped overlays |

## Classification

### Production-verified hotfixes (must land on Git)

| Item | Local status | On main? | On prod? |
|---|---|---|---|
| Reminder readiness `platform_send_gate` + company auth after test | untracked | no | yes (in `main.mjs`) |
| Multi-tenant reminder test-send (no ValueOR-only gate) | untracked | no | yes |
| Login `invalid_credentials` mapping | modified tracked | partial | yes (FE) |
| `contabo-client` code passthrough + first-party client | untracked | no | yes (FE bundle) |
| Locale platform_send_gate AR/EN | modified tracked | no | yes |
| Migration `515_appointment_reminder_test_send.sql` | untracked | no | columns present on prod; `schema_migrations` tip shows through `512` (513–515 not listed — record/apply carefully) |
| FE `VITE_API_SERVER_URL` bake | deploy discipline | n/a | yes |

### Local-only / unfinished (do NOT bulk-merge)

- Remaining ~1600 dirty files on `feat/evolution-manage-rbac` (Evolution RBAC, email, billing, etc.).
- Preserved in place; not part of reconcile RC.

### Shared

- Tip SHA `3e08f82d` is shared between local HEAD and `origin/main`.
- Production overlay directories are named from the same 16-char prefix but contain post-tip overlays.

### Conflicts

- None forcing a merge: hotfixes will be ported onto a **clean worktree from `origin/main`**, leaving the dirty branch untouched.

## Canonical source of truth

Future releases: `origin/main` + reviewed PRs. Production overlays must stamp full 40-char commit + `release_id`.
