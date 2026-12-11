# ValueOR — Final Complete Resolution (External Integration Closure)

**Generated (UTC):** 2026-12-11T23:30:00Z  
**PR #106 head:** `d3dcc7f2`+ (this evidence commit)  
**Contabo web:** still `7925fbbc` / ES UI bake **false** (**not redeployed**)  
**Migration ledger:** **495** (unchanged)

---

## Workstream status matrix

| Workstream | Implemented | Automated tests | Real E2E | Deployed / running | Prod enabled | Blocker |
|------------|-------------|-----------------|----------|--------------------|--------------|---------|
| Migration 495 | Yes | Yes | N/A | Ledger only | N/A | Done |
| CI #103/#104/#105 | Yes | Gate PASS | N/A | On `main` | N/A | Done |
| Meta Embedded Signup | Yes (PR #96) | **67 ES unit PASS** (45 API + 22 login this pass; prior 76/76 suite family) | **No** | API flags ready; FE bake **false** | **No** | Interactive Meta + phone; coexistence config id missing |
| Evolution WhatsApp | Yes (PR #98) | **27/27 PASS** | **No** | **Containers healthy** on Contabo loopback | **No** (`false`) | QR test phone + enable approval |
| Mobile Android preview | Yes | 40/40 | APK artifact | EAS FINISHED | N/A (preview) | — |
| Mobile iOS simulator | Yes | 40/40 | Simulator artifact | EAS FINISHED | N/A (preview) | — |
| Mobile iOS device IPA | Config ready | — | **No** | — | N/A | Interactive Apple Developer login |
| Contabo web release | — | Health PASS | — | `7925fbbc` | Live | No unnecessary redeploy |

---

## 1) Production regression (non-destructive)

See `closure-regression-matrix.json`.

| Check | Result |
|-------|--------|
| `GET /api/health` | **PASS** 200 |
| FE build `7925fbbc` + selfhost bake | **PASS** |
| FE ES bake off | **PASS** |
| Auth login + `load_user_auth_context` | **PASS** |
| Sales / leads / conversations / AI / channels | **PASS** |
| Wrong-company sales empty | **PASS** |
| Storage buckets | **PASS** |
| Migration 495 | **PASS** (ledger untouched) |
| Meta send/receive live | **NOT_TESTED** |
| ES interactive E2E | **BLOCKED** |
| Evolution QR E2E | **BLOCKED** (infra up, flag false) |
| Realtime WS | **NOT_TESTED** |

---

## 2) Evolution

| Field | Value |
|-------|-------|
| Image | `evoapicloud/evolution-api:v2.2.3` |
| Containers | **healthy** (api + postgres) |
| Bind | `127.0.0.1:8089` only |
| Loopback health | **200** |
| API flag | **`EVOLUTION_WHATSAPP_ENABLED=false`** |
| API base URL | `http://evolution.valueor.internal:8089` |
| Secrets | Generated on-host; present; not printed |
| QR / inbound / outbound | **Not verified** |
| Checklist | `evolution-install-secrets-and-e2e-checklist.md` |

---

## 3) Meta Embedded Signup

| Field | Value |
|-------|-------|
| Server flag | `WHATSAPP_EMBEDDED_SIGNUP_ENABLED=true` |
| FE bake | **false** |
| Coexistence config id | **missing** |
| Automated | API 45 + login 22 PASS this pass |
| Interactive E2E | **BLOCKED** |
| Checklist | `meta-embedded-signup-e2e-checklist.md` |

---

## 4) Mobile

| Build | ID | Status | Artifact |
|-------|-----|--------|----------|
| Android preview APK | `57ec4fa9-0ad9-4fb6-9fae-18dc7be1004c` | **FINISHED** | https://expo.dev/artifacts/eas/lasAoX_C_dd3SDuL96c46pzD9eC2ALSC7Vl1ssKdhbk.apk |
| iOS simulator | `5c2cfde9-fcb8-4caa-9d03-93362a86521b` | **FINISHED** | https://expo.dev/artifacts/eas/7fTJpbC29pg9HVNesyZFqIa6fWG7CNvuwMyw-Q5eyIU.tar.gz |
| iOS device IPA | — | **BLOCKED** | Needs `eas credentials:configure-build -p ios -e preview` + Apple login |

Preview env: Contabo `api` + `supabase.valueor.org` + publishable key on EAS. Store submit: **not performed**.

---

## 5) External actions requiring Omar

1. **Apple Developer login** (interactive) → device iOS IPA  
2. **Meta interactive Embedded Signup** with test Business/phone (+ optional coexistence config id)  
3. **Authorized WhatsApp test phone** + approval to enable Evolution flag for pilot QR E2E  

---

## 6) Preservation

No Contabo FE redeploy. Migration 495 untouched. Evolution **disabled** for tenants. ES UI **off**. No store submit. Git force-push not used.
