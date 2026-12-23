/**
 * Local-only: apply migration 548 and record schema_migrations.
 */
import { applyLocalMigration } from "./_lib-apply-migration-local.mjs";

await applyLocalMigration({
  version: "548",
  migrationFile: "548_restaurant_menu_item_edit.sql",
  verifySql: async (c) => {
    const row = await c.query(
      "select pg_get_functiondef('public.catalog_products_enforce_sensitive_update()'::regprocedure) as def",
    );
    return { allowsRestaurantMenuEdit: String(row.rows[0]?.def || "").includes("restaurant.menu.edit") };
  },
});
