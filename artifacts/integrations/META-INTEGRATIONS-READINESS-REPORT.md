# ValueOR — Meta Integrations Readiness Report

**Branch:** `feat/meta-integrations-readiness`  
**HEAD:** `b774d2eec8e5d425700381643d0b08b065575b0b`  
**Report date:** 2026-12-03  
**Scope:** Local implementation + evidence only. No Production deploy, no Meta Business settings changes, no Production migrations.

---

## Executive statuses

| Area | Status |
|---|---|
| WhatsApp Meta approval (live Meta dashboard) | **BLOCKED** |
| Production / published Meta App ID | **CONFIRMED** `1400885884891475` (owner Published) — **App Mode still UNVERIFIED** |
| Meta Coexistence DEMO activation (local) | **CODE READY — OWNER ACTION REQUIRED** — see `META-COEXISTENCE-READINESS.md` |
| Instagram App Review | **NOT SUBMITTED** (package prepared) |
| Messenger App Review | **NOT SUBMITTED** (package prepared) |
| Silent Meta fallback when Evolution active | **PASS** (mocked) — shared resolver + WhatsApp routes + login-app queue fallback (C1/H1) |
| Provider RPC soft-default to Meta | **PASS** (mocked) — throws `WhatsAppActiveProviderResolutionError` |
| Evolution QR lifecycle (create/QR/refresh; no phone scan) | **PASS** (real Evolution API) |
| Evolution pairing → Connected | **BLOCKED** (requires physical WhatsApp scan — not claimed) |
| Provider switching / credential independence | **PASS** (mocked) |
| Channel-platform regression | **PASS** (mocked/automated) |
| IG/Messenger OAuth automated | **PASS** (mocked Meta) |
| Production Contabo deploy | **BLOCKED** (explicit + prior Supabase egress) |

---

## 1. WhatsApp Meta approval status and evidence

**Status: BLOCKED**

- Meta Developer / Business Manager was **owner-only** this session — no live dashboard query.
- Last in-repo owner checklist (`docs/operations/whatsapp-meta-owner-checklist.md`, 2026-11-11): Access Verification **pending**; Development App unpublished.
- Development App ID `1400885884891475` (ValueOR Local Test) is **not** treated as Production.
- **No APPROVED claim.**

---

## 2. WhatsApp Meta permission matrix

| Permission / capability | Required | Current access | Approval | Evidence |
|---|---|---|---|---|
| `whatsapp_business_messaging` | Yes (Meta Cloud) | Unknown | **BLOCKED** | Owner dashboard required; code expects it in outbound health |
| `whatsapp_business_management` | Yes (templates/profile) | Unknown | **BLOCKED** | Same |
| Embedded Signup / FLB CONFIG | Yes for self-serve | Dev documented only | **BLOCKED** | Owner checklist |
| Production messaging eligibility | Yes | Unknown | **BLOCKED** | No Production App ID |

Full matrix: `meta-config-inventory.json`.

---

## 3. Instagram permission and App Review status

**App Review: NOT SUBMITTED**

Implemented scopes: `pages_show_list`, `pages_manage_metadata`, `instagram_basic`, `instagram_manage_messages`.

Package: `app-review/instagram-app-review-package.md`.

Live Advanced Access: **BLOCKED** (owner evidence).

Automated OAuth tests: **PASS** (mocked) — `evidence/meta-ig-messenger-oauth-regression.txt`.

---

## 4. Messenger permission and App Review status

**App Review: NOT SUBMITTED**

Implemented scopes: `pages_show_list`, `pages_messaging`, `pages_manage_metadata`, `pages_read_engagement`.

Package: `app-review/messenger-app-review-package.md`.

Live Advanced Access: **BLOCKED**.

Automated OAuth tests: **PASS** (mocked) — same evidence file.

---

## 5. Actual submission IDs and timestamps

**None.** No Meta App Review submission was performed.

---

## 6. WhatsApp Meta connection test results

| Test | Kind | Status | Evidence |
|---|---|---|---|
| Credential lifecycle / #131005 messaging | Mocked | Covered in channel-platform suite | `evidence/channel-platform-regression.txt` (566 pass) |
| Embedded Signup live Production | Real | **BLOCKED** | Owner Meta + Production App ID |
| Live outbound to real numbers | Real | **BLOCKED** / not run | No customer messaging |

---

## 7. Evolution QR-code connection test results

| Step | Kind | Status | Evidence |
|---|---|---|---|
| Instance create returns QR (base64 length > 0) | **Real** Evolution `@127.0.0.1:8080` | **PASS** | `evidence/evolution-real-qr-lifecycle.json` |
| Connection state after create = `connecting` | Real | **PASS** | same |
| QR refresh via `/instance/connect` | Real | **PASS** | same |
| Not treated as Connected without scan | Real | **PASS** | state remained `connecting` |
| Logout + delete instance | Real | **PASS** | same |
| Mocked connect leaves `connecting` not `open` | Mocked | **PASS** | `evidence/provider-transport-lifecycle.txt` |
| Status becomes `open` only when Evolution reports open | Mocked | **PASS** | same |
| Physical QR scan → inbound/outbound | Real | **BLOCKED** | Requires authorized test phone; not executed |

---

## 8. Provider switching test results

| Test | Kind | Status | Evidence |
|---|---|---|---|
| Evolution active + missing instance → error, no Meta | Mocked | **PASS** | `evidence/provider-transport-lifecycle.txt` |
| Evolution active + missing API key → error | Mocked | **PASS** | same |
| Evolution active + feature flag off → error | Mocked | **PASS** | same |
| Evolution HTTP failure → no Meta dual-send | Mocked | **PASS** | `evidence/evolution-aware-adapter.txt` |
| Template while Evolution active → error, no Meta | Mocked | **PASS** | same |
| Switch Meta↔Evolution keeps Evolution instance name | Mocked | **PASS** | lifecycle tests |
| Disconnect Evolution does not clear Meta credential flag | Mocked | **PASS** | same |
| `EvolutionWhatsAppActiveProviderError` ≠ rejected (queue retryable) | Mocked | **PASS** | transport tests |

**Code changes (fail-closed):**
- [`resolve-whatsapp-provider-transport.ts`](../api-server/src/platform/resolve-whatsapp-provider-transport.ts) — Evolution incomplete → typed error, never Meta.
- [`whatsapp.ts`](../api-server/src/routes/whatsapp.ts) — `resolveWhatsAppTransport` uses shared resolver (C1; no silent Meta).
- [`evolution-whatsapp-service.ts`](../api-server/src/services/evolution-whatsapp/evolution-whatsapp-service.ts) — RPC failure → `WhatsAppActiveProviderResolutionError` (H1).
- Login-app [`resolve-company-whatsapp-transport.ts`](../../login-app/src/lib/whatsapp/resolve-company-whatsapp-transport.ts) — queue fallback mirrors fail-closed.
- UI banner when Evolution active but unpaired (`whatsapp-evolution-panel.tsx`).

---

## 9. Instagram and Messenger connection test results

| Test | Kind | Status | Evidence |
|---|---|---|---|
| Instagram OAuth state CSRF / company bind | Mocked | **PASS** | `evidence/meta-ig-messenger-oauth-regression.txt` |
| Instagram rejects personal accounts | Mocked | **PASS** | same |
| Messenger Pages scopes in authorize URL | Mocked | **PASS** | same |
| Messenger rejects expired Page tokens before upsert | Mocked | **PASS** | same |
| Readiness APIs omit secrets | Mocked | **PASS** | same |
| Live Production OAuth | Real | **BLOCKED** | Owner + Production App |

---

## 10. Webhook test results

| Test | Kind | Status | Evidence |
|---|---|---|---|
| Evolution inbound normalize / fromMe filters | Mocked | **PASS** | `evidence/evolution-webhook-client-regression.txt` |
| Channel-platform webhook/inbound suite | Mocked | **PASS** | `evidence/channel-platform-regression.txt` |
| Instagram health timeouts / CORS | Mocked | **PASS** | IG/Messenger evidence file |
| Live Production webhook delivery | Real | **BLOCKED** | Not exercised against Production |

---

## 11. Security and tenant-isolation results

| Check | Status | Notes |
|---|---|---|
| No secrets in discovery evidence | **PASS** | App IDs presence/prefix only; QR bodies stored as lengths |
| Deny-by-default OAuth allowlists | **PASS** (code + tests) | Empty allowlist denies |
| Evolution active → no silent Meta send | **PASS** | Fail-closed error |
| One active provider per company | **PASS** | Migration 487 model preserved |
| Cross-tenant QR/token access | Not newly live-probed | RLS policies present on Evolution tables; full cross-company JWT suite not re-run this session |
| Production deploy / Meta Business mutation | Not done | Per mandate |

---

## 12. Automated test results (summary)

| Suite | Kind | Result | Evidence file |
|---|---|---|---|
| Provider transport fail-closed + lifecycle | Mocked | 11/11 PASS | `evidence/provider-transport-lifecycle.txt` |
| EvolutionAware adapter | Mocked | 5/5 PASS | `evidence/evolution-aware-adapter.txt` |
| Evolution client + inbound parse | Mocked | included in evo regression | `evidence/evolution-webhook-client-regression.txt` |
| Channel platform | Mocked | **566/566 PASS** | `evidence/channel-platform-regression.txt` |
| IG/Messenger OAuth + IG health | Mocked | **39/39 PASS** | `evidence/meta-ig-messenger-oauth-regression.txt` |
| Real Evolution create/QR/refresh/delete | Real | **PASS** | `evidence/evolution-real-qr-lifecycle.json` (re-verified 2026-12-02T23:56Z, instance `valueor-meta-audit-5085`) |
| Plan re-verify: transport fail-closed | Mocked | **10/10 PASS** | `evidence/plan-reverify-api-server.txt` |
| Plan re-verify: lifecycle + RPC H1 | Mocked | **7/7 PASS** | `evidence/plan-reverify-lifecycle.txt` |
| Plan re-verify: EvolutionAware adapter | Mocked | **5/5 PASS** | `evidence/plan-reverify-adapter.txt` |
| Plan re-verify: login-app transport | Mocked | **4/4 PASS** | `evidence/plan-reverify-login-transport.txt` |

---

## 13. Screenshots and recording references

- Prior owner screenshots (Access Verification pending): `docs/operations/whatsapp-onboarding-screenshots/`
- New Local audit screenshots for IG/Messenger OAuth UI (pre-existing): `artifacts/_local-audit-screenshots/local-instagram-settings-oauth-enabled.png`, `local-messenger-settings-oauth-enabled.png`
- **No new Meta App Review screencast** (submission blocked).

---

## 14. Outstanding manual actions

1. Owner provides **Production Meta App public App ID** + dashboard proof (source).
2. Owner opens Meta dashboard: Access Verification, Advanced Access for WA/IG/Messenger permissions — paste evidence to upgrade BLOCKED rows.
3. Physical Evolution QR scan on an authorized test phone; capture inbound/outbound evidence.
4. Submit IG/Messenger App Review **only** against verified Production App; record submission IDs.
5. Resolve Supabase `exceed_egress_quota` before any Contabo `vps-deploy`.
6. After Meta approval: Production redirect URIs + allowlist/`*` rollout per `meta-oauth-public-rollout.md` (still requires explicit deploy authorization).

---

## 15. Production readiness and deployment blockers

| Blocker | Status |
|---|---|
| Production Meta App ID unknown | **BLOCKED** |
| Meta approval evidence missing | **BLOCKED** |
| IG/Messenger App Review not submitted | **NOT SUBMITTED** |
| Supabase egress / production-gate | **BLOCKED** (prior release) |
| Contabo deploy this session | **Not attempted** (mandated) |

### Code delivered on this branch (local)

- Fail-closed Evolution transport resolver + tests.
- EvolutionAware adapter messaging clarified (no Meta dual-send).
- Evolution QR lifecycle mocked tests + real API create/QR/refresh evidence.
- UI: Evolution active-but-unpaired banner (en/ar).
- App Review packages + discovery/inventory artifacts.

---

## Verdict

Engineering reliability for **provider isolation** and **Evolution QR pre-pairing** is evidenced locally. **Meta approval, Production App identity, App Review submission, physical pairing, and Production deploy remain BLOCKED / NOT SUBMITTED** pending owner Meta access and explicit authorization.
