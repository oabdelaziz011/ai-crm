# External dependency register — 2026-11-29

Items that **cannot** be completed by repository code alone.

| # | Required action | Responsible | Provider account | Config / credential (names only) | Verified status | Next step | Blocks pilot? | Blocks public launch? |
|---|-----------------|-------------|------------------|----------------------------------|-----------------|-----------|---------------|------------------------|
| 1 | Meta Access Verification (Tech Provider) | Owner | Meta Business | Access Verification CTA | **BLOCKED** historically | Complete Meta verification | Soft (pilot allowlist) | **YES** |
| 2 | Meta App Review / Live permissions | Owner | Meta App | Advanced Access for WA messaging/management | Incomplete | Submit App Review | Soft | **YES** |
| 3 | Embedded Signup CONFIG_ID + secrets | Owner | Meta FLB v4 | `META_EMBEDDED_SIGNUP_*`, `WHATSAPP_EMBEDDED_SIGNUP_*` | Env overlays exist; public `*` refused | Keep pilot allowlist UUIDs only | Soft | **YES** until self-serve |
| 4 | WhatsApp template APPROVED statuses | Owner | WABA Message Templates | Bindings in `company_whatsapp_settings` / templates table | Only `hello_world` last audited | Create+approve purpose templates | **YES** for worker/status WA | **YES** |
| 5 | Custom SMTP + sender domain | Owner | Supabase Auth / SMTP | SMTP host/user/pass, sender domain SPF/DKIM | Not re-verified live | Configure Custom SMTP; raise rate limits | Soft if invites manual | Soft |
| 6 | Messenger / Instagram App Review | Owner | Meta | `META_MESSENGER_*`, `META_INSTAGRAM_*` allowlists | Deny-by-default; public-all refused in deploy | Review + set allowlist when approved | No for WA pilot | Soft |
| 7 | Online payments onboarding | Product | Stripe/Paymob/Fawry | Provider secrets | **Not productized** for AI sales (COD only) | Future epic | No | Soft |
| 8 | Courier beyond Meta worker notify | Product | N/A | Templates + worker phones | Meta path only | Approve templates | Soft | Soft |
| 9 | Cloudflare `*.valueor.org` DNS + wildcard Origin Cert | Owner | Cloudflare + Contabo | DNS CNAME `*`, Origin Cert SAN | Nginx OK; **public DNS missing** | Add wildcard DNS/cert | Soft (use app host) | Soft for branded hosts |
| 10 | Supabase Auth redirect allow-list for tenants | Owner | Supabase Auth | `https://*.valueor.org/**` | Script updated; dashboard not auto-applied | Run allow-list update with management token | Soft | Soft |

Never mark an item complete without external evidence (dashboard screenshot / provider status).
