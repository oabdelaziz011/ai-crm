# Owner actions — Meta Coexistence DEMO Beta (local only)

**App:** ValueOR · App ID `1400885884891475`  
**DEMO company:** `d0000010-0001-4001-8001-000000000002` (DEMO Beta — Active Professional)  
**FLB config candidate:** `1643157670017785`  
**Do not change Production Contabo / Production secrets / other tenants.**

Engineering has prepared **local** `.env.localstack` for DEMO Coexistence (flags + allowlist + Coexistence CONFIG_ID).  
**App Mode, webhooks, Access Verification, and physical QR cannot be completed without you.**

---

## 1. App Mode (required — Published ≠ Live)

1. Open https://developers.facebook.com/apps/1400885884891475/settings/basic/  
2. Screenshot **App ID** + **App Mode** (must show Live or Development explicitly).  
3. Send the screenshot to engineering.

## 2. FLB configuration evidence (assets / permissions / token)

1. Open https://developers.facebook.com/apps/1400885884891475/create-login-configuration/?config_id=1643157670017785  
2. Screenshot: products (Cloud API + Marketing Messages already noted), **Assets**, **Permissions**, **token type**.  
3. No Meta setting changes required unless a screenshot shows a missing required asset/permission.

## 3. WhatsApp webhook subscriptions (Coexistence fields)

App Dashboard → WhatsApp → Configuration (Messaging account webhook fields).  
Subscribe (in addition to `messages` / statuses):

- `account_update`
- `history`
- `smb_app_state_sync`
- `smb_message_echoes`

Callback URL must be a Meta-reachable HTTPS URL that hits ValueOR WhatsApp webhooks, e.g. your existing tunnel:  
`https://webhook-omar.valueor.org/api/webhooks/whatsapp`  
(Verify token must match the DEMO company webhook verify token after onboarding.)

Screenshot the subscribed fields + callback URL.

## 4. Access Verification / Tech Provider

1. Open https://developers.facebook.com/130640986136345/access-verification/  
2. Screenshot **current** status (Approved / pending / rejected).  
3. Meta Coexistence docs require Solution Partner or Tech Provider.

## 5. After engineering confirms local API is running with the new env

1. Login to **local** ValueOR as DEMO Beta Admin for company `d0000010-0001-4001-8001-000000000002`.  
2. Settings → WhatsApp → **Meta / Embedded Signup** → **Start Coexistence** (not Evolution QR).  
3. Complete Meta’s official flow; scan **only** the Meta-presented QR / code in WhatsApp Business App ≥ 2.24.17.  
4. Confirm Meta shows connecting an **existing WhatsApp Business app** account (if you only see “add new number”, stop and report — Coexistence not honored).  
5. Do **not** switch active provider yet — leave Evolution as active until engineering confirms `fullyOnboarded`.  
6. Reply here when the Meta window finishes so engineering can verify Graph + webhooks, then run authorized inbound/outbound tests.

## 6. Explicit later step (after fullyOnboarded)

Only when engineering reports Meta connection fully verified for DEMO:

- Switch DEMO **active provider** to `meta_cloud` (UI/RPC) for message tests.  
- Keep Evolution instance intact (do not delete).  
- Use only an authorized test phone — no real customers.
