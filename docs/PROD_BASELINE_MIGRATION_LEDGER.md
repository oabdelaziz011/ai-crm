# Production migration ledger (read-only reconciliation)

**Source of truth:** Contabo release `c2245db2541b258f-fp-reconcile1`  
**Probed:** 2026-12-18 (no Production writes)

## Applied in `supabase_migrations.schema_migrations` (500+)

| Version | Status |
|---------|--------|
| 503 | recorded |
| 504 | recorded |
| 505 | recorded |
| 506 | recorded |
| 509 | recorded |
| 510 | recorded |
| 511 | recorded |
| 512 | recorded |
| 516 | recorded |

## Present on release disk but **not** recorded in `schema_migrations`

These files remain in the Local baseline because Production ships them. Do **not** invent ledger rows. Do **not** apply blindly to Production.

| Version | File purpose | Production schema evidence | Resolution |
|---------|--------------|----------------------------|------------|
| 500 | `app_runtime` first-party auth tables | `app_runtime.auth_sessions` **exists** | Effects present; ledger gap (applied out-of-band). Keep file; do not re-apply. |
| 501 | Contabo realtime notify | Additive function/triggers (file on disk) | Keep file; treat as Contabo overlay artifact. Confirm before any re-apply. |
| 502 | `notification.read` / `notification.write` permissions | `notification.read` permission **missing** | **Intentionally not applied** (file header: wait for staging/cutover). Keep file; do not apply without explicit approval. |
| 507 | Reminder timezone mode columns | `timezone_mode`, `timezone_detection_source`, `timezone_detected_at` **exist** | Effects present; ledger gap. Keep file; do not re-apply. |
| 508 | Independent WhatsApp connections | `company_whatsapp_connections` **exists** | Effects present; ledger gap. Keep file; do not re-apply. |
| 513 | Order status notify audience | `company_order_settings.status_notify_audience` **exists** | Effects present; ledger gap. Keep file; do not re-apply. |
| 514 | Template status history | `company_whatsapp_template_status_history` **exists** | Effects present; ledger gap. Keep file; do not re-apply. |
| 515 | Reminder test-send tracking | `test_last_*` columns on `appointment_reminder_settings` **exist** | Effects present; ledger gap. Keep file; do not re-apply. |

## Local policy

1. Baseline includes **all** Production release migration files `500`–`516` (and siblings present on the release).
2. Local fresh databases should apply migrations in order; Production must **not** be force-synced by inserting fake `schema_migrations` rows.
3. Gap: Production DB effects ≈ files, but ledger incomplete for 500/501/507/508/513/514/515; 502 not applied.
