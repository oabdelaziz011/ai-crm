# ValueOR — Production Rollback Plan (Forward Repair)

## Prefer

1. **Preferred for current test-data Production:** drop/rebuild affected WB/tax objects from local schema reference (`supabase_db_project` / repo migrations) or recreate Cloud project schema from known-good local tip — Supabase Pro Backup ID is **not** required for this posture.
2. Optional later: Dashboard restore / PITR / offsite `pg_dump` into a **new** project if validating a customer-data DB.

## Limitations

- Restore reverts **all** DB changes since the restore point (not only website/tax).  
- **Storage objects** (13× `company-branding`) are **not** guaranteed by DB backup alone — keep an independent Storage export/evidence before apply.  
- Forward migration has **no** down migration file.  
- Contabo FE SHA stays until a separate deploy/rollback of `/var/www/valueor.previous`.  
- Keep Vercel `app.valueor.org` and Hetzner available.

## If apply fails mid-file

1. **STOP** — do not continue.  
2. Do not forge `schema_migrations`.  
3. Assess partial objects via read-only postverify probes.  
4. Restore from backup if schema is inconsistent.  
5. Re-rehearse before any retry.

## After successful apply + bad app behavior

1. Keep DB if objects are correct; fix FE separately (B.2 deploy is a **different** approval).  
2. If schema wrong: restore DB backup; leave FE unchanged.
