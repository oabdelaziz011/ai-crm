/**
 * Local-only: apply migration 549 and record schema_migrations.
 */
import { applyLocalMigration } from "./_lib-apply-migration-local.mjs";

await applyLocalMigration({
  version: "549",
  migrationFile: "549_restaurant_variant_image.sql",
  verifySql: async (c) => {
    const column = await c.query(
      "select 1 from information_schema.columns where table_schema = 'public' and table_name = 'restaurant_variants' and column_name = 'image_url'",
    );
    const fn = await c.query(
      "select pg_get_function_identity_arguments('public.restaurant_variant_save'::regproc) as args",
    );
    return {
      hasImageUrl: (column.rowCount ?? 0) > 0,
      saveArgs: String(fn.rows[0]?.args || ""),
    };
  },
});
