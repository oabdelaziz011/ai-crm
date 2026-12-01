# Sales Journey — Production Verification Checklist (F13)

Controlled gate for live-channel validation. **Do not execute outbound WhatsApp, courier dispatch, payment capture, or Production order creation from automation.**

## Preconditions

- [ ] Remediation PR merged to `main` after CI green
- [ ] Migration tip includes `486_sales_order_create_atomic` on the target environment (after Production tip 485)
- [ ] Deployed SHA matches release tip (host `RELEASE_SHA` / `version.json`)
- [ ] Company AI order collection enabled; human approval required
- [ ] `showProductPrices` matches intended employee runtime configuration
- [ ] Product SVW-001 (`6ec22958-25ff-4d40-827d-fb1a96756e32`) listed at **1500.00 USD** tax-inclusive
- [ ] Authorized customer only: `+201011404109`
- [ ] Frozen order `E2E-20261128114633` / conversation `9de058d8-…` remain **untouched**

## Manual Stage A — WhatsApp (user-sent only)

1. Customer (Omar) sends a product inquiry from WhatsApp for Sprint Verify Widget / SVW-001.
2. Confirm discovery reply includes **1500 USD** and tax-inclusive wording when prices are enabled.
3. Confirm follow-up price questions reuse the sticky product (no invented amount).
4. Confirm hidden-price mode (if toggled) does not show amounts.
5. Collect delivery details; preview order; **do not confirm** until summary is correct.
6. After explicit summary confirm, allow **one** COD unpaid `pending_approval` order only.
7. Verify order fingerprint replay does not create a second identical order.
8. Human approves or rejects in the login app (ops decision).
9. **Stop before** worker WhatsApp dispatch unless separately approved.

## Manual Stage B — Courier / delivery notify (separate explicit approval)

1. Assign delivery only on `confirmed` / `processing` orders.
2. Confirm notify idempotency key is stable (`delivery-dispatch:{orderId}:{workerId}`).
3. Confirm retry skips when notify status is already `sent` with message id.
4. Confirm rejected / `pending_approval` orders cannot dispatch.
5. No real courier API beyond approved Meta worker notify path.

## Explicitly blocked for automation

- Automated outbound WhatsApp
- Real customer messaging from agents
- Real courier dispatch without approval
- Real payment capture
- Production order / booking creation during remediation runs
- Modification of existing customer orders or closed conversations

## Exit criteria

| Gate | Required for |
|------|----------------|
| Automated unit + adapter + assessment suites green | CONDITIONAL GO |
| Migration 484 applied on target | Deploy eligibility |
| Stage A WhatsApp (user-sent) | Live channel validation |
| Stage B courier notify | Full journey Production claim |

**Automated remediation alone must not claim a fully Production-validated sales journey.**
