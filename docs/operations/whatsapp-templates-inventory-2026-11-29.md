# WhatsApp purpose templates inventory — 2026-11-29

Source of truth in code: `artifacts/login-app/src/lib/notifications/providers/whatsapp/templates/whatsapp-purpose-templates.ts`.  
Runtime send is blocked unless company bindings report Meta **APPROVED** (`isWhatsAppPurposeApprovedForSend`).

| Purpose key | Recommended Meta name | Category | Recipient | Variables | Trigger |
|-------------|----------------------|----------|-----------|-----------|---------|
| `connection_test` | `hello_world` (existing) | UTILITY | operator | none | Connection test |
| `delivery_worker_dispatch` | `valueor_delivery_worker_dispatch` | UTILITY | worker | orderNumber, customerName, deliveryAddress, customerPhone, totalAmount | Assign / auto-assign delivery |
| `delivery_worker_cancellation` | `valueor_delivery_worker_cancellation` | UTILITY | worker | orderNumber, customerName | Cancellation after assign |
| `customer_order_status_pending_approval` | `valueor_order_pending_approval` | UTILITY | customer | customerName, orderNumber | Order created pending approval |
| `customer_order_status_confirmed` | `valueor_order_confirmed` | UTILITY | customer | customerName, orderNumber | Approve |
| `customer_order_status_processing` | `valueor_order_processing` | UTILITY | customer | customerName, orderNumber | Lifecycle → processing |
| `customer_order_status_out_for_delivery` | `valueor_order_out_for_delivery` | UTILITY | customer | customerName, orderNumber | Delivery assign |
| `customer_order_status_delivered` | `valueor_order_delivered` | UTILITY | customer | customerName, orderNumber | Mark delivered |
| `customer_order_status_cancelled` | `valueor_order_cancelled` | UTILITY | customer | customerName, orderNumber | Reject / cancel |

## Approval status (Production)

Do **not** treat code presence as Meta approval. Last documented Production WABA audit: only `hello_world` verified APPROVED. All other purposes remain **externally blocked** until Meta shows APPROVED and `company_whatsapp_settings.template_bindings` / company templates rows are updated with `approvalStatus: approved`.

## Failure behavior

- Unapproved purpose → send refused with clear template/readiness error (no freeform fallback for worker notify).
- Delivery dispatch after Meta accept: provider `message_id` is persisted as a receipt before status `sent`; retries reconcile without re-send when receipt exists.
