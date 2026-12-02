# Owner — Meta App Review Submission Checklist

**Cursor session cannot submit.** Meta Developer / Business Manager is owner-only.

## Blockers before any Production submission

1. **Production Meta App ID unknown** — see `../production-meta-app-id-discovery.json`. Provide public App ID + source (dashboard screenshot).
2. Do **not** submit against Development App `1400885884891475` (ValueOR Local Test).
3. WhatsApp Access Verification / Advanced Access remain **BLOCKED** until owner dashboard evidence (last documented pending: 2026-11-11).

## After Production App ID is confirmed

1. Open Meta App Dashboard for that App only.
2. Confirm products: WhatsApp, Instagram, Messenger / Facebook Login for Business as needed.
3. Confirm Access Verification / Business Verification state (screenshot).
4. Register Production OAuth redirect URIs (`https://api.valueor.org/...` as implemented).
5. Attach Privacy Policy, Terms, Data Deletion instructions.
6. Use packages:
   - `instagram-app-review-package.md`
   - `messenger-app-review-package.md`
7. Upload screencasts from a working Local or staging build with allowlisted demo company.
8. Submit → paste **submission IDs + timestamps** into `META-INTEGRATIONS-READINESS-REPORT.md`.
9. After Meta **APPROVED**, follow `docs/operations/meta-oauth-public-rollout.md` (still no Contabo deploy while egress gate blocked).

## WhatsApp-specific owner evidence needed

| Item | Needed evidence |
|---|---|
| App mode (Dev/Live) | Screenshot |
| Access Verification | Approved / pending / rejected |
| `whatsapp_business_messaging` access | Standard vs Advanced |
| `whatsapp_business_management` access | Standard vs Advanced |
| WABA + phone ownership | WABA id (non-secret) + display name |
| Webhook subscriptions | Field list screenshot |
| Embedded Signup CONFIG IDs | Cloud API (+ Coexistence only if Meta-verified) |
