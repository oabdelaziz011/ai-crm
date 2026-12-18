# Production environment keys (Local template)

**Runtime file on Contabo:** `/opt/valueor/.env` (systemd `EnvironmentFiles` for `valueor-api`)  
**Secrets:** never copy Production secret values into Git. Generate Local-only values.

## Required / commonly set keys (names only)

| Key | Purpose |
|-----|---------|
| `VALUEOR_ENV` | Topology label (`production` on Contabo; use `local` / `development` locally) |
| `NODE_ENV` | Node runtime mode |
| `PORT` | API listen port (prod uses 3001 behind proxy) |
| `DATABASE_URL` | Postgres connection |
| `REDIS_URL` | Redis |
| `SESSION_SECRET` | Session signing |
| `FIRST_PARTY_AUTH_SECRET` | First-party auth HMAC/secret |
| `INTERNAL_API_KEY` | Internal service calls |
| `FRONTEND_ORIGIN` / `VITE_APP_ORIGIN` / `VITE_SITE_URL` | Browser origins |
| `VITE_API_SERVER_URL` | API URL baked/used by FE |
| `WEBHOOK_BASE_URL` / `VITE_WEBHOOK_BASE_URL` / `PUBLIC_WEBHOOK_BASE_URL` | Webhook public base |
| `VALUEOR_AUTH_HOST_ROOT` | Auth host root (e.g. `valueor.org`) |
| `VALUEOR_FILE_STORAGE_ROOT` | File storage root |
| `VALUEOR_TOPOLOGY` | Deployment topology flag |
| `APPOINTMENT_REMINDER_ALLOW_SEND` | Gate live reminder sends (`true` on prod) |
| `APPOINTMENT_REMINDER_WORKER_ENABLED` | Reminder worker |
| `WHATSAPP_COEXISTENCE_ENABLED` | Coexistence feature gate |
| `WHATSAPP_EMBEDDED_SIGNUP_*` | Embedded signup + Meta config |
| `META_*` | Meta / Instagram / Messenger OAuth app config |
| `EVOLUTION_*` | Evolution WhatsApp API |
| `OPENAI_API_KEY` | AI provider |
| `VALUEOR_EMAIL_SEND_ENABLED` | Outbound email gate |
| Worker toggles | `EMBEDDING_*`, `EMAIL_POLL_*`, `SALES_FOLLOW_UP_*`, `BILLING_LIFECYCLE_*`, `SESSION_IDLE_*`, `WHATSAPP_REPLY_RECOVERY_*` |

Safe starting point for Local: copy `deploy/vps/production.env.example` → `.env.local` (gitignored), set `VALUEOR_ENV=local`, point `DATABASE_URL` at a Local DB, leave Production secrets empty, keep send gates **false** unless intentionally testing.
