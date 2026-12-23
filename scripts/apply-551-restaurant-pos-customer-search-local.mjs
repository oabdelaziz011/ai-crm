/**
 * Local-only: apply migration 551 and record schema_migrations.
 */
import { applyLocalMigration } from "./_lib-apply-migration-local.mjs";

await applyLocalMigration({
  version: "551",
  migrationFile: "551_restaurant_pos_customer_search.sql",
  verifySql: async (c) => {
    const fn = await c.query(
      "select pg_get_functiondef('public.restaurant_pos_customer_search(uuid,text)'::regprocedure) as def",
    );
    const def = String(fn.rows[0]?.def || "");
    return {
      searchesName: def.includes("c.name ilike"),
      searchesPhone: def.includes("phone_e164"),
    };
  },
});
