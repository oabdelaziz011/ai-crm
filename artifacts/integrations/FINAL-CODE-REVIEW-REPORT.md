# Final Pre-Merge Code Review — `feat/meta-integrations-readiness`

**Review date:** 2026-12-03 (updated after C1/H1 fix)  
**Previous HEAD reviewed:** `39493644baa6a072ff991fdeb915a6a3d13bb8ac`  
**Fix commit:** 1f64548553c4fcb723b13aebc4cde92928b7e85f  
**Compared to:** `origin/main` @ `fe40d37a`  
**Actions not taken:** merge, deploy, Production migrations, Meta Business changes, rebase/reset/force-push

---

## 0. Git comparison

| Check | Result |
|---|---|
| Merge-base with `origin/main` | `fe40d37a` |
| Ahead / behind (at review start) | 1 ahead / 0 behind (plus follow-up fix commit) |
| `7ff1d234` in history? | **Yes** (ancestor) |
| Behind main? | **No** |

---

## 1. Findings status after remediation

### Critical

| ID | Finding | Status |
|---|---|---|
| **C1** | `whatsapp.ts` local `resolveWhatsAppTransport` silent-fell back to Meta | **RESOLVED** — replaced with shared `resolveWhatsAppProviderTransport`; provider errors map to HTTP 503 |

### High

| ID | Finding | Status |
|---|---|---|
| **H1** | `getActiveWhatsAppProvider` soft-defaulted to Meta on RPC error | **RESOLVED** — throws `WhatsAppActiveProviderResolutionError`; no Meta invent; Evolution webhook returns 503 on resolution failure |
| **H2** | Feature-flag short-circuit before reading active provider | **RESOLVED** with C1 (shared resolver checks DB active first) |

### Medium (remaining / accepted)

| ID | Finding | Status |
|---|---|---|
| M1 | Disconnect leaves `activeProvider=evolution_api` | **Accepted** — fail-closed by design; UI unpaired banner |
| M2 | Evolution text-only templates | Product gap; fail-closed correct |
| M3 | DE locale missing `activeNotPairedBanner` | Still open (non-blocking) |
| M4 | Large UTF-16 evidence logs | Hygiene only |
| M5 | Evolution webhook auth depth | Pre-existing; not regressing |

### Low

| ID | Finding | Status |
|---|---|---|
| L1 | Empty companyId | **Hardened** — throws; no Meta dispatch |
| L2–L3 | Synthetic Evolution message ids / evidence formatting | Unchanged |

---

## 2. Remediation summary

1. **`artifacts/api-server/src/routes/whatsapp.ts`** — removed silent Meta helper; uses `resolveWhatsAppProviderTransport`.
2. **`getActiveWhatsAppProvider`** — RPC errors throw `WhatsAppActiveProviderResolutionError`.
3. **`webhooks.ts` Evolution inbound** — resolution failure → **503**, not `ignored: evolution_not_active` via fake Meta.
4. **`channel-providers.ts` login-app fallback** — uses `resolveCompanyWhatsAppTransport` (fail-closed) instead of hardcoded Meta.
5. Repo search: no remaining `return new MetaWhatsAppTransport()` silent fallback paths in api-server WhatsApp resolution.

---

## 3. Test evidence (re-run after fix)

| Suite | Result | Evidence |
|---|---|---|
| Transport + lifecycle + getActive provider | **17/17 PASS** | `evidence/c1-h1-api-server-tests.txt` |
| EvolutionAware adapter | **5/5 PASS** | `evidence/c1-h1-evolution-aware.txt` |
| Login-app company transport | **4/4 PASS** | `evidence/c1-h1-login-app-transport.txt` |
| Channel-platform full suite | **566/566 PASS** | `evidence/channel-platform-regression-post-c1.txt` |

Covered scenarios: Evolution healthy; Evolution incomplete; feature off; settings throw; RPC failure (no dispatch); missing companyId; explicit Meta; adapter no dual-send; lifecycle switch/disconnect.

---

## 4. Explicit limitations (unchanged)

- Physical Evolution QR scan is **still unverified**.
- WhatsApp Meta approval is **BLOCKED** pending owner dashboard evidence.
- Instagram and Messenger App Review packages are **NOT SUBMITTED**.
- Production Meta App ID remains **UNKNOWN / BLOCKED**.

---

## 5. Real-device validation procedure

See prior section in commit `39493644` report body (Procedures A–E). Still required before Production Evolution enablement. **Do not claim physical QR PASS without phone evidence.**

---

## 6. Merge readiness recommendation

| Criterion | Status |
|---|---|
| C1 silent fallback on WhatsApp routes | **PASS (resolved)** |
| H1 RPC soft Meta default | **PASS (resolved)** |
| Automated fail-closed / channel-platform suites | **PASS** |
| Physical QR / live Meta approval / App Review / Prod App ID | **BLOCKED / NOT SUBMITTED / UNKNOWN** |

**Code merge readiness:** C1 and H1 are resolved with tests. Branch may proceed to PR/CI when product accepts remaining Medium items and real-device evidence plan.

**Production enablement:** still blocked on Meta owner evidence, App Review, App Mode proof, physical Meta Coexistence QR validation, and Contabo egress gate — independent of this code fix.

**Coexistence DEMO activation (2026-12-03):** Local `.env.localstack` prepared for DEMO company only; session smoke PASS (`featureType=whatsapp_business_app_onboarding`, config `1643157670017785`). Verdict remains **CODE READY — OWNER ACTION REQUIRED** — not fully connected. See `META-COEXISTENCE-READINESS.md` / `META-COEXISTENCE-OWNER-ACTIONS.md`. Evolution active provider unchanged.

**Do not merge/deploy from this review alone without normal PR workflow.**
