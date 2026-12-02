# Validation matrix (re-executed 2026-12-02)

| Gate | Result |
|---|---|
| pnpm check:migrations | PASS |
| pnpm typecheck (root) | PASS |
| api-server typecheck | PASS (0 errors; was 193) |
| login-app typecheck | PASS |
| login-app build | PASS |
| api-server build | PASS |
| SO↔Lead live e2e | 8/8 PASS |
| Commercial journey e2e | 6/6 PASS |
| Commercial gaps e2e | 8/8 PASS |
| Purchase recovery tests | 12/12 PASS |
| Quote+Demo focused tests | 112/112 + 24/24 PASS |
| RBAC local RO audit | PASS (exit 0) |

Evidence logs under `artifacts/release/validate/`.
