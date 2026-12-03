# Real-device Coexistence checklist (DEMO Beta only)

**Status:** NOT STARTED — waiting on owner Meta dashboard evidence + physical scan.  
**Company:** `d0000010-0001-4001-8001-000000000002`  
**Do not use Evolution QR. Do not message real customers.**

| Step | Owner / Eng | Status |
|---|---|---|
| App Mode screenshot (Live/Development) | Owner | **PENDING** |
| Webhook fields subscribed + screenshot | Owner | **PENDING** |
| Access Verification screenshot | Owner | **PENDING** |
| Local API restarted with DEMO Coexistence env | Eng | **PENDING restart** |
| Meta Coexistence CTA launches FB.login with `featureType=whatsapp_business_app_onboarding` + config `1643157670017785` | Eng verify | **PENDING** |
| Meta shows Business App connect UI (not only new-number) | Owner observe | **PENDING** |
| Meta QR / code scanned in WhatsApp Business App | Owner | **PENDING** |
| Owner confirms in WhatsApp Business App | Owner | **PENDING** |
| Callback → token exchange → WABA + phone persisted for DEMO only | Eng | **PENDING** |
| Graph phone probe OK (`is_on_biz_app` / platform fields) | Eng | **PENDING** |
| `fullyOnboarded=true` (webhook subscribe + probe) | Eng | **PENDING** |
| Active provider still `evolution_api` until explicit switch | Eng | **PASS baseline** (pre-onboarding) |
| Explicit DEMO switch active provider → `meta_cloud` | Owner+Eng | **PENDING** |
| Inbound test from authorized test number | Owner+Eng | **PENDING** |
| Outbound test via Meta only (no Evolution send) | Eng | **PENDING** |
| Message still works in WhatsApp Business App (coexistence) | Owner | **PENDING** |
| `smb_message_echoes` observed (if applicable) | Eng | **PENDING** |

**Success verdict allowed only when every verification row above is PASS.**
