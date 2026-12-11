# Mobile → Contabo self-hosted Supabase cutover checklist

Status: **code-ready, not released**. Live mobile builds still use hosted `*.supabase.co`.

## Compatibility changes in repo

- `supabase.valueor.org` is treated as a production public host in mobile build-target checks.
- Hosted `recordedProductionHost` (`lfbtnskmvibikalsxwsm.supabase.co`) remains valid until EAS production is rebaked.
- `prepare-mobile-release-env.mjs` prefers explicit `EXPO_PUBLIC_SUPABASE_*` when set, so Contabo can be baked without deleting hosted `VITE_SUPABASE_*` rollback values.
- Mobile has **no Realtime subscriptions** today (Auth + PostgREST + Storage only).

## Required EAS / env values (do not apply live without approval)

| Variable | Self-host value |
|----------|-----------------|
| `EXPO_PUBLIC_API_URL` | `https://api.valueor.org` |
| `EXPO_PUBLIC_SUPABASE_URL` | `https://supabase.valueor.org` |
| `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Contabo anon/publishable key (must match Auth JWT) |

## Validation before release

1. Auth: sign-in, refresh, sign-out against `supabase.valueor.org`.
2. `GET /api/mobile/session` accepts Contabo-issued JWTs (hosted JWTs against Contabo API must 401).
3. Force re-login / clear SecureStore after Auth host switch (`persistSession` + refresh tokens are host-bound).
4. Deep links: app scheme `valueor://…` only; password-reset redirect allow-list on Contabo GoTrue for `app.valueor.org`.
5. Storage: attachment prepare → direct XHR upload → signed download; confirm no Cloudflare 1010 on device UA.
6. PostgREST list/detail screens under RLS for a pilot company.
7. Keep a rollback EAS profile pointing at hosted Supabase until soak completes.

## Explicit non-goals for this PR

- No live EAS production publish.
- No removal of hosted `RECORDED_PRODUCTION_PROJECT_REF` / hosted bake path.
- No Production API/DNS/Cloudflare changes.
