# Messenger — Meta App Review Package (NOT SUBMITTED)

**Status:** NOT SUBMITTED  
**Reason:** Production Meta App ID is UNKNOWN this session; Meta Developer console is owner-only. Do not submit against Development App `1400885884891475` or an unverified App.

**Package date:** 2026-12-03  
**Code scopes (implemented):** `pages_show_list`, `pages_messaging`, `pages_manage_metadata`, `pages_read_engagement`  
**Source:** `META_MESSENGER_OAUTH_SCOPES` in `artifacts/api-server/src/services/meta-pages-oauth-flags.ts`.

---

## 1. Business justification

ValueOR companies connect a Facebook Page so Messenger conversations are handled in the shared omnichannel inbox with AI employee and human agent support.

## 2. Feature mapping per permission

| Permission | ValueOR feature |
|---|---|
| `pages_show_list` | Let the admin select which Page to connect |
| `pages_messaging` | Send/receive Messenger messages |
| `pages_manage_metadata` | Subscribe Page webhooks to ValueOR |
| `pages_read_engagement` | Pages Login package compatibility for messaging setup |

## 3. Reviewer steps

1. Login to ValueOR as allowlisted demo company (`META_MESSENGER_OAUTH_ALLOWED_COMPANY_IDS`).
2. **Settings → Messenger** → Connect with Facebook.
3. Authorize Pages permissions; select the Page.
4. Confirm Connected only after token health + webhook subscription (not OAuth alone).
5. Send a Messenger message to the Page; confirm inbox thread.
6. Reply from ValueOR; confirm delivery.
7. Disconnect/reconnect; confirm verify token preserved and secrets not exposed.

## 4. Test account requirements

- Facebook Page owned by reviewer.
- ValueOR demo company allowlisted.
- `META_MESSENGER_OAUTH_ENABLED=true` on Local.
- Production redirect URIs on the **verified Production App**.

## 5. Screen recording requirements

- OAuth + Page selection.
- Connected state with health.
- Inbound + outbound Messenger.
- Disconnect without leaking tokens.

## 6. Privacy / data handling

- Page access tokens encrypted at rest; FE readiness APIs omit secrets.
- Company allowlist deny-by-default.
- Webhook signature verification.
- Tenant-scoped Page credentials.

## 7. Local evidence

- `artifacts/integrations/evidence/meta-ig-messenger-oauth-regression.txt` — Messenger OAuth tests PASS (mocked Meta).

## 8. Owner submission checklist

Same as Instagram package: discover Production App ID → Business Verification → Privacy/Terms/deletion → screencast → submit → record IDs → then public allowlist rollout.
