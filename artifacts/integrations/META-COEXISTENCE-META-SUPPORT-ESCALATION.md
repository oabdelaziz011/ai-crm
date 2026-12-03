# Meta Direct Support — WhatsApp Business App Coexistence Escalation Package

**Prepared:** 2026-12-03T01:59:01Z (UTC)  
**Scope:** Evidence + ready-to-send ticket only. No Meta/code/env/provider changes.

---

## Official support channel

Use **Meta Direct Support** (Business Manager):

1. Open https://business.facebook.com/direct-support  
2. Select business **Value Or Software Business Solutions** (`130640986136345`)  
3. **Ask a Question** with routing from Meta’s Coexistence docs:

| Field | Value |
|---|---|
| Question Topic | `WABiz: Onboarding` **or** `TechProvider: Onboarding` |
| Request Type | `Embedded Signup - Coexistence Onboarding` |

Source: [Onboard WhatsApp Business app users → Need support?](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users)

**Backup (if Direct Support auto-closes):**  
Developer Community Forum → WhatsApp Business API → Tech Provider / Embedded Signup Coexistence thread, linking the Direct Support case ID.

**Do not** use consumer WhatsApp contact pages for this issue.

---

## Evidence checklist (attach to ticket)

### Identifiers
- [x] App ID: `1400885884891475` (ValueOR, published)
- [x] Business / Portfolio ID: `130640986136345`
- [x] Embedded Signup Config ID: `1643157670017785`
- [x] Graph API version used by launcher: `v21.0`
- [x] HTTPS opener origin: `https://localhost`
- [ ] Meta Embedded Signup **session UUID** from popup (if shown in URL/devtools) — *not available until FB.login; add from next reproduction*
- [x] Approximate reproduction timestamp: **2026-12-03 ~01:59 UTC** (and your local popup time)

### Eligibility (already verified)
- [x] Business Verification: **approved**
- [x] Tech Provider onboarding: **complete** (“أنت الآن موفر خدمات فنية”)
- [x] Advanced Access `whatsapp_business_management`: **approved** (App Review 2026-12-02)
- [x] Advanced Access `whatsapp_business_messaging`: **approved** (App Review 2026-12-02)
- [x] Access Verification: **not required** (retired 2026-10-09)

### Launch payload (ValueOR → FB.login)
- [x] `config_id`: `1643157670017785`
- [x] `response_type`: `code`
- [x] `override_default_response_type`: `true`
- [x] `extras.setup`: `{}`
- [x] `extras.featureType`: `whatsapp_business_app_onboarding`
- [x] Protocol: Embedded Signup **v4** (no `sessionInfoVersion` / no legacy version knobs)

### Screenshots to attach
- [ ] Meta popup phone step showing only **Create a new phone number** / **virtual number**
- [ ] Tech Provider congratulations / completed steps page
- [ ] App Review approval for the two WhatsApp permissions
- [ ] Business Verification approved
- [ ] Webhook field subscriptions (Coexistence fields)
- [ ] Optional: browser Network/console capture of `FB.login` args at click time

### Webhooks (Coexistence)
Owner previously confirmed (attach screenshot for ticket currency):

| Field | Status |
|---|---|
| `account_update` | active |
| `history` | subscribed successfully |
| `smb_app_state_sync` | subscribed successfully |
| `smb_message_echoes` | subscribed successfully |
| `message_echoes` | failed — **distinct field**; not a substitute for `smb_message_echoes` |

Read-only re-check this session: Meta WhatsApp tools UI shell did not expose the webhook field list in the DOM; rely on owner screenshots for the ticket.

Machine evidence file: `artifacts/integrations/evidence/coexistence-meta-escalation-evidence.json`

---

## Ready-to-send support message

**Subject:** Embedded Signup ignores `featureType=whatsapp_business_app_onboarding` — only Cloud API new/virtual number UI (Tech Provider)

```text
Hello Meta WhatsApp / Tech Provider Support,

We are a verified Tech Provider. Embedded Signup opens successfully, but the Coexistence (WhatsApp Business App onboarding) path never appears. Meta shows only standard Cloud API phone options.

Business / App
- Business ID: 130640986136345 (Value Or Software Business Solutions)
- App ID: 1400885884891475 (ValueOR) — Published
- Business Verification: Approved
- Tech Provider onboarding: Complete
- Advanced Access approved for:
  - whatsapp_business_management
  - whatsapp_business_messaging
- Access Verification: not applicable (retired 2026-10-09)

Embedded Signup launch
- Config ID: 1643157670017785
- Graph version: v21.0
- Opener origin: https://localhost
- FB.login payload (exact):
  {
    "config_id": "1643157670017785",
    "response_type": "code",
    "override_default_response_type": true,
    "extras": {
      "setup": {},
      "featureType": "whatsapp_business_app_onboarding"
    }
  }
- Embedded Signup protocol: v4 (no sessionInfoVersion)

Observed UI (unexpected)
- Only: “Create a new phone number”
- Only: “Use a display name with a virtual number”
- Missing: connect existing WhatsApp Business App account / QR or in-app verification code path
- Per Meta docs, featureType enablement should replace account selection with the existing WhatsApp Business App connect option. That is not happening.

Webhooks (Coexistence fields)
- account_update: active
- history: subscribed
- smb_app_state_sync: subscribed
- smb_message_echoes: subscribed
- Note: message_echoes failed separately; we understand this is distinct from smb_message_echoes

Request
Please investigate why featureType=whatsapp_business_app_onboarding is accepted in the launch payload but the popup still serves standard Cloud API phone onboarding, and restore/enable the WhatsApp Business App Coexistence Embedded Signup path for this app/config.

We are not creating a new or virtual number, and we are not migrating/deleting the existing WhatsApp Business App account.

Reproduction timestamp (UTC): 2026-12-03T01:59:01Z (plus attached popup screenshots with local time).
Screenshots and identifiers attached.

Thank you.
```

---

## Routing reminder

- Onboarding / missing Coexistence UI → **TechProvider: Onboarding** + **Embedded Signup - Coexistence Onboarding**
- Later sync/webhook API issues only → **WABiz: Cloud API** + **Coexistence Data Synchronization APIs and Webhooks**
