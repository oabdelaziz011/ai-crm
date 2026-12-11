# Embedded Signup — Production FE bake prep (NOT deployed)

**Gate:** Only after interactive Meta E2E PASS + **separate explicit activation approval**.

## Intended bake env (Contabo FE)

```bash
VITE_WHATSAPP_EMBEDDED_SIGNUP_ENABLED=true
VITE_WHATSAPP_COEXISTENCE_ENABLED=false   # keep false unless coexistence E2E approved
VITE_SUPABASE_URL=https://supabase.valueor.org
VITE_API_SERVER_URL=https://api.valueor.org
VITE_WEBHOOK_BASE_URL=https://webhook.valueor.org
# + Contabo publishable key
```

## Verify after bake (before publish)

```bash
# must appear in assets/index-*.js
VITE_WHATSAPP_EMBEDDED_SIGNUP_ENABLED:"true"
```

## Rollback

Rebake with `VITE_WHATSAPP_EMBEDDED_SIGNUP_ENABLED=false` (current `selfhost-esoff` pattern) and republish FE symlink.

**Current Contabo:** bake remains `false`. This document does not authorize deployment.
