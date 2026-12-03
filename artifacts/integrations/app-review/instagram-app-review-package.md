# Instagram — Meta App Review Package (NOT SUBMITTED)

**Status:** NOT SUBMITTED  
**Reason:** Production Meta App ID is UNKNOWN this session; Meta Developer console is owner-only. Do not submit against Development App `1400885884891475` or an unverified App.

**Package date:** 2026-12-03  
**Code scopes (implemented):** `pages_show_list`, `pages_manage_metadata`, `instagram_basic`, `instagram_manage_messages`  
**Source:** [`meta-pages-oauth-flags.ts`](../../login-app/../api-server/src/services/meta-pages-oauth-flags.ts) via `META_INSTAGRAM_OAUTH_SCOPES` / Instagram Login OAuth service.

---

## 1. Business justification

ValueOR is a multi-tenant CRM/omnichannel platform. Companies connect their Instagram Professional account so customer DMs appear in the ValueOR inbox, AI employees can assist, and human agents can reply — without leaving ValueOR.

## 2. Feature mapping per permission

| Permission | ValueOR feature |
|---|---|
| `instagram_basic` | Identify Professional/Business Instagram account after OAuth |
| `instagram_manage_messages` | Receive and send Instagram messaging (inbox + AI/human replies) |
| `pages_show_list` | List Facebook Pages linked to the Instagram Professional account |
| `pages_manage_metadata` | Subscribe the Page/IG asset to ValueOR webhooks |

Do **not** request unused permissions.

## 3. Reviewer steps (Local / allowlisted demo)

1. Open ValueOR login for the DEMO / reviewer company (allowlisted via `META_INSTAGRAM_LOGIN_ALLOWED_COMPANY_IDS`).
2. Go to **Settings → Instagram**.
3. Click **Connect with Instagram** (OAuth).
4. Complete Meta authorization with a Professional Instagram account linked to a Facebook Page.
5. Confirm UI shows Connected only after asset selection + token health + webhook readiness (OAuth alone is not Connected).
6. Send a test DM from a personal IG account to the connected Professional account.
7. Confirm the conversation appears in Omnichannel / Conversations.
8. Reply from ValueOR; confirm delivery on Instagram.

## 4. Test account requirements

- Meta reviewer Instagram Professional account + linked Facebook Page.
- ValueOR demo company UUID allowlisted.
- Server flags: `META_INSTAGRAM_LOGIN_ENABLED=true` (Local only until Production App Review).
- Redirect URI registered on the **verified Production App** (not assumed here).

## 5. Screen recording requirements

- Settings → Instagram Connect flow.
- Successful Connected state (health + webhook).
- Inbound DM → conversation.
- Outbound reply.
- Disconnect / reconnect without exposing tokens.

## 6. Privacy / data handling

- Page/IG tokens stored encrypted server-side; never returned to the browser.
- Deny-by-default company allowlists until public rollout after Advanced Access.
- Webhook signature verification on inbound.
- Tenant isolation via company-scoped credentials and RLS.

## 7. Local evidence (mocked / automated)

- `artifacts/integrations/evidence/meta-ig-messenger-oauth-regression.txt` — Instagram Login OAuth tests PASS (mocked Meta endpoints).

## 8. Owner submission checklist (blocked until Production App ID known)

1. Confirm Production Meta App ID (see `production-meta-app-id-discovery.json`).
2. Add Instagram product + required permissions on that App.
3. Complete Business Verification / Access Verification if Meta requires it.
4. Privacy Policy, Terms, Data Deletion callback URLs.
5. Upload screencast + reviewer notes from this package.
6. Submit App Review → record submission ID/timestamp.
7. Only then flip Production allowlists per `docs/operations/meta-oauth-public-rollout.md`.
