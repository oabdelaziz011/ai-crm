/**
 * Local-only: least-privilege notification SELECT/UPDATE/DELETE policies.
 */
import { applyLocalMigration } from "./_lib-apply-migration-local.mjs";

await applyLocalMigration({
  version: "590",
  migrationFile: "590_notification_least_privilege.sql",
  verifySql: async (c) => {
    const policies = await c.query(`
      select policyname, cmd
        from pg_policies
       where schemaname = 'public'
         and tablename = 'notifications'
         and policyname in (
           'notifications_select_company',
           'notifications_update_company',
           'notifications_delete_company'
         )
       order by policyname
    `);
    return { policies: policies.rows };
  },
});
