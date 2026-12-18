# WhatsApp Business Profile Graph #10 — Meta admin gate

## What failed

Meta returns Graph `#10` / `#200` on `/{phone-number-id}/whatsapp_business_profile` while phone, WABA, and templates GETs may still succeed. ValueOR maps this to `BP_PERMISSION_DENIED` / `profileAccessDenied`. This is an **asset / app Advanced Access / Full control** problem, not a simple reconnect.

## Do not

- Disconnect or reconnect WhatsApp as the fix.
- Paste access tokens into chat, tickets, or logs.
- Replace a working token until a new System User token passes all probes below.

## Tokenless verification (API)

Authenticated company admins can call:

`POST /whatsapp/business-profile/diagnose` with `{ "companyId": "<uuid>" }`

Response includes probe status/meta codes only (phone, WABA, templates, profile) plus the Meta admin checklist. No tokens are returned.

## Meta Business Admin steps

1. Meta Business Suite → Business Settings → Users → System Users → Employee system user for ValueOR.
2. Assign assets: WhatsApp account **and** Messaging account with **Full control**; assign the ValueOR app.
3. App Dashboard → App Review / Permissions: `whatsapp_business_management` + `whatsapp_business_messaging` **Advanced Access**; app in **Live**.
4. Generate a **new System User token** (never a human user token) inside Meta; save it only through ValueOR WhatsApp Settings credential UI.
5. Keep the old token until the new token passes: phone GET, WABA GET, templates GET, **profile GET**, **profile UPDATE**, read-back, and picture upload if supported.

## Pass criteria

- Diagnose: all four probes `ok`.
- Profile GET no longer sets `profileAccessDenied`.
- Profile UPDATE and read-back succeed.
