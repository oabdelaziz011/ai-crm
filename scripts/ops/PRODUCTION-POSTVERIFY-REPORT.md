# ValueOR — Production Postverify Report

**Status:** **PASS**  
**Executed UTC:** 2026-11-18T23:52:37.194Z  
**File:** `20261118144500_valueor_website_catalog_cloud_repair.sql`  
**SHA256:** `e0fbfcf879e3abd7bcf646ae2affe55e6b330dd91683b5577b3f685bcd568799`  
**Already applied:** false

## Checklist

| Check | Expected | Observed |
|-------|----------|----------|
| History row `20261118144500` | present | present (valueor_website_catalog_cloud_repair) |
| Forged history 398–424 | absent (forward strategy) | not inserted by this run |
| Remote 447 name unchanged | `whatsapp_connection_lifecycle` | whatsapp_connection_lifecycle |
| `web_presence_pages` / `web_chat_widgets` | exist | true / true |
| `website_public_resolve` / `website_public_products` | exist | true / true |
| `price_tax_mode` / `aliases` | exist | true / true |
| `catalog_products_select` policy | exist (416) | true |
| Features/perms | present | feat=true perm=true |
| Apply phase | ok/skipped | {"ok":true} |
| History reconcile | ok | true |

## Raw postverify JSON

```json
{
  "gate": "repair_postverify",
  "history": {
    "forward_missing": false,
    "split_rls_select": true,
    "forward_20261118144500": {
      "name": "valueor_website_catalog_cloud_repair",
      "present": true
    },
    "do_not_require_forged_398_424": true
  },
  "rls_flags": {
    "web_chat_widgets": true,
    "web_presence_pages": true,
    "web_chat_visitor_sessions": true,
    "web_chat_rate_limit_buckets": true,
    "web_chat_message_submissions": true
  },
  "required_true": {
    "catalog_aliases": true,
    "web_chat_widgets": true,
    "web_presence_pages": true,
    "catalog_tax_percent": true,
    "catalog_price_tax_mode": true,
    "perm_web_presence_view": true,
    "feature_web_chat_widget": true,
    "perm_web_presence_manage": true,
    "feature_web_presence_page": true,
    "web_chat_visitor_sessions": true,
    "rpc_website_public_resolve": true,
    "rpc_website_slug_available": true,
    "rpc_website_public_products": true,
    "web_chat_rate_limit_buckets": true,
    "web_chat_message_submissions": true
  },
  "captured_at_utc": "2026-11-18T23:52:38.615668",
  "remote_447_unchanged": {
    "name": "whatsapp_connection_lifecycle",
    "version": "447"
  }
}
```

## Probe after

```json
{
  "aliases": true,
  "feat_page": true,
  "remote_447": {
    "name": "whatsapp_connection_lifecycle",
    "version": "447"
  },
  "perm_manage": true,
  "history_name": "valueor_website_catalog_cloud_repair",
  "price_tax_mode": true,
  "split_rls_select": true,
  "web_chat_widgets": true,
  "web_presence_pages": true,
  "history_20261118144500": true,
  "website_public_resolve": true,
  "website_public_products": true
}
```
