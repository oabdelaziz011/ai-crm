# Sales Order Payment & Inventory Limitations (F7 / F8)

## Payment (F7)

**Supported create path:** `cash_on_delivery` only, always `payment_status = unpaid` at creation.

| Concern | Behavior |
|---------|----------|
| Schema `sales_orders.payment_method` | Constrained to `cash_on_delivery` |
| `company_order_settings.payment_methods` | Must include COD (or be empty/default). Create fails with `payment_method_unavailable` if COD is absent |
| Online / card / bank transfer | **Not implemented** for AI sales orders. Billing `company_payment_methods` is SaaS billing, not checkout |
| Payment success claims | Forbidden without a trusted provider confirmation path (none wired) |
| COD settlement to `paid` / `failed` | Schema allows enum values; **no application writer** updates them after create |

Do not fabricate a payment provider in this remediation. When additional methods are productized, add provider confirmation + idempotent settlement before enabling them in settings UI.

## Inventory (F8)

| Concern | Behavior |
|---------|----------|
| `products.stock_quantity` / `track_inventory` | Admin catalog fields only |
| Order create / approve / reject / dispatch | **Does not** reserve or decrement stock |
| AI product tools | Instruct the model that stock/availability is **not** reported |
| Concurrent oversell protection | **Not implemented** at order write time |

Until a reservation RPC exists, the AI must not invent availability, and rejected/unapproved orders correctly leave stock unchanged because stock was never mutated.
