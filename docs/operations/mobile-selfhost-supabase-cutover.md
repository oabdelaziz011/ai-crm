# Mobile → Contabo self-hosted Supabase cutover checklist

Status: **code-ready, not released**. Live mobile builds still use hosted `*.supabase.co`.

## Compatibility changes in repo

- `supabase.valueor.org` is treated as a production public host in mobile build-target checks.
- Hosted `recordedProductionHost` (`*.supabase.co`) remains valid until EAS production is rebaked.

## Required EAS / env values (do not apply live without approval)

| Variable | Self-host value |
|----------|-----------------|
| `EXPO_PUBLIC_API_URL` | `https://api.valueor.org` |
| `EXPO_PUBLIC_SUPABASE_URL` | `https://supabase.valueor.org` |
| `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Contabo anon/publishable key (must match Auth JWT) |

## Validation before release

1. Auth: sign-in, refresh, sign-out against `supabase.valueor.org`.
2. Deep links / recovery emails use Contabo Auth redirect allowlist.
3. Realtime: inbox/notifications subscribe without hosted project refs.
4. Storage: attachment upload + signed download via Contabo Storage (Cloudflare BIC exception for `/storage/v1/object/sign/*` only).
5. JWT: API accepts Contabo-issued tokens (`load_user_auth_context` / company context).
6. Keep a rollback EAS profile pointing at hosted Supabase until soak completes.

## Explicit non-goals for this PR

- No live EAS production publish.
- No removal of hosted configuration.
- No Production API/DNS/Cloudflare changes.
