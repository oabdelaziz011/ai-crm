# Evolution WhatsApp — Contabo readiness (do not enable yet)

Status: **code present, infrastructure blocked**. Production must keep `EVOLUTION_WHATSAPP_ENABLED` unset/false.

## Current Contabo gaps (BLOCKED)

| Requirement | Status |
|-------------|--------|
| `EVOLUTION_WHATSAPP_ENABLED=true` | Not set (correct) |
| `EVOLUTION_API_BASE_URL` | Missing (code default `http://127.0.0.1:8080`) |
| `EVOLUTION_API_KEY` | Missing |
| `EVOLUTION_WEBHOOK_SECRET` (optional global) / per-company `instance_token` | Recommended before enable |
| Evolution API Docker/service on Contabo | Not confirmed running |
| Public webhook reachability `/api/webhooks/evolution-whatsapp/:companyId` | Depends on nginx/API already exposing `/api/webhooks` |
| Dedicated non-conflicting port (avoid 5432/8000/3001) | Not allocated |

## Code readiness already in this PR (flag stays false)

- Webhook shared-secret check (`apikey` / `x-evolution-secret` / Bearer) when token or `EVOLUTION_WEBHOOK_SECRET` is set.
- `ensureEvolutionWhatsAppChannel` never rewrites Meta-owned `company_channels` rows.
- Inbound parser ignores `SEND_MESSAGE` events and non-owner `fromMe` echoes.

## Safe enablement plan (separate approval)

1. Install Evolution API on Contabo (loopback-only bind recommended).
2. Set `EVOLUTION_API_BASE_URL` + `EVOLUTION_API_KEY` (+ optional `EVOLUTION_WEBHOOK_SECRET`) in API env; restart API only after health check.
3. Flip `EVOLUTION_WHATSAPP_ENABLED=true` for a single pilot company.
4. Verify QR connect, inbound webhook auth, outbound send, provider switch Meta↔Evolution.
5. Confirm Meta Cloud channel row remains intact alongside Evolution channel.

## Explicit non-goals

- Do not open a new public port without review.
- Do not enable on Production in this PR.
- Meta Cloud WhatsApp must remain the default active provider.
