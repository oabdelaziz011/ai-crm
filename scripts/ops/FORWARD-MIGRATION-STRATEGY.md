# ValueOR — Forward Migration Strategy

## File

`supabase/migrations/20261118144500_valueor_website_catalog_cloud_repair.sql`  
**SHA256:** `e0fbfcf879e3abd7bcf646ae2affe55e6b330dd91683b5577b3f685bcd568799`  
**Version:** `20261118144500` (newer than Cloud numeric tip `20260728222949`)

## Contents

Concatenation (marked sections) of historical sources in order:

`398 → 399 → 400 → 401 → 402 → 403 → 404 → 405 → 406 → 407 → 408 → 409 → 416 → 420 → 422 → 424`

**416 before 420** preserved.  
**Excluded:** 410, 418, 419, 421, 423, 434, 447 (any local file).

## Why forward

Historical hole under tip 447 cannot be safely closed with unscoped `db push --include-all` (would pull conflicting `447_whatsapp_connection_lifecycle.sql` per local dry-run suggestion list).

## Proven CLI behavior (local dry-run)

Error `DbPushMissingRemoteError` suggests `--include-all` for:

- `20261118144500_valueor_website_catalog_cloud_repair.sql`
- `447_whatsapp_connection_lifecycle.sql`  ← **unacceptable on Production**

Therefore **Production must not use `db push --include-all`.**

## Approved-direction execution (after human approval)

1. SQL Editor: run **only** the forward file body.  
2. History alignment: only via a **separately approved** method that records `20261118144500` after successful apply — never marks 447 again; never hand-inserts unrelated versions.  
3. Postverify.

## Data/Storage

No bucket drops; gallery policies additive; catalog tax columns defaulted; one Cloud `product` row compatible.
