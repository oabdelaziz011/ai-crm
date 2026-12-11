# Meta WhatsApp Embedded Signup — E2E Checklist

**Status:** Automated tests ready; interactive Meta E2E **BLOCKED**  
**Production UI bake:** must stay `VITE_WHATSAPP_EMBEDDED_SIGNUP_ENABLED=false` until separate approval after E2E PASS  
**Server flag (Contabo):** `WHATSAPP_EMBEDDED_SIGNUP_ENABLED=true` (backend ready)  
**Coexistence:** `WHATSAPP_COEXISTENCE_ENABLED=false`; Contabo `META_EMBEDDED_SIGNUP_COEXISTENCE_CONFIG_ID` = **missing**

---

## Contabo config presence (re-verified, values redacted)

| Variable | Status |
|----------|--------|
| `WHATSAPP_EMBEDDED_SIGNUP_ENABLED` | `true` |
| `WHATSAPP_COEXISTENCE_ENABLED` | `false` |
| `META_EMBEDDED_SIGNUP_APP_ID` | set |
| `META_EMBEDDED_SIGNUP_APP_SECRET` | set |
| `META_EMBEDDED_SIGNUP_STATE_SECRET` | set |
| `META_EMBEDDED_SIGNUP_CLOUD_API_CONFIG_ID` | set |
| `META_EMBEDDED_SIGNUP_COEXISTENCE_CONFIG_ID` | **missing** |
| `WHATSAPP_EMBEDDED_SIGNUP_ALLOWED_COMPANY_IDS` | set |
| `PUBLIC_WEBHOOK_BASE_URL` / `WEBHOOK_BASE_URL` | set |
| FE bake ES | **false** on live Contabo |

---

## Exact missing external requirements

1. **Meta test Business / WABA** with authority to complete Embedded Signup  
2. **Test phone number** eligible for Cloud API (or Coexistence if enabling Option A)  
3. **Facebook Login for Business (FLB) configuration** matching Cloud API config id already set on Contabo  
4. **Coexistence FLB config id** — only if testing coexistence path; set `META_EMBEDDED_SIGNUP_COEXISTENCE_CONFIG_ID` and enable `WHATSAPP_COEXISTENCE_ENABLED` under separate approval  
5. **Permissions** on Meta app / FLB config (typically WhatsApp business management + messaging scopes as configured in Meta UI — not inventable in JS)  
6. **Human operator** to complete the Meta popup (cannot be fully automated)  
7. Confirm Contabo allowlist company id matches the test company  

---

## Interactive E2E steps (when access available)

1. Use a **non-production** or explicitly allowlisted company  
2. Temporarily bake FE with ES UI `true` on a **preview / staging** host first (not Contabo Production without approval)  
3. Open Channels → Embedded Signup → complete Meta popup  
4. Verify authorization-code exchange succeeds (no `ES_CODE_EXCHANGE_FAILED`)  
5. Verify WABA id + phone_number_id persisted for that company only  
6. Verify webhook subscribe / subscribed_apps check  
7. Send inbound WhatsApp → conversation appears for correct company  
8. Send outbound reply via ValueOR  
9. Cancel mid-flow → clean error, no partial channel corruption  
10. Invalid/expired code → mapped error  
11. Existing Meta channel on another company → reclaim/deny behavior as coded  
12. Confirm unrelated companies’ Meta channels unchanged  

---

## Activation gate (Production)

Only after interactive E2E PASS:

1. Prepare Contabo FE bake with `VITE_WHATSAPP_EMBEDDED_SIGNUP_ENABLED=true`  
2. Verify baked literal in `index-*.js`  
3. **Request explicit Production activation approval**  
4. Deploy FE only after approval  
5. Rollback: rebake `false` (`selfhost-esoff` pattern)

**Do not enable Production UI in this workstream without that approval.**


## Automated test evidence (closure)

- API-server ES (this pass focused): **45/45 PASS**
- Login-app ES (this pass focused): **22/22 PASS**
- Prior full family: **76/76 PASS**
- Interactive Meta E2E: still **BLOCKED** (no simulated success)

