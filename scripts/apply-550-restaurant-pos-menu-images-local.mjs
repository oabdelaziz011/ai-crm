/**
 * Local-only: apply migration 550 and record schema_migrations.
 */
import { applyLocalMigration } from "./_lib-apply-migration-local.mjs";

await applyLocalMigration({
  version: "550",
  migrationFile: "550_restaurant_pos_menu_images.sql",
  verifySql: async (c) => {
    const fn = await c.query(
      "select pg_get_functiondef('public.restaurant_pos_menu(uuid,uuid,text)'::regprocedure) as def",
    );
    const def = String(fn.rows[0]?.def || "");
    return {
      allowsLocalApiImages: def.includes("api/storage/object/company-branding"),
      includesSizePhoto: def.includes("'imageUrl'"),
    };
  },
});
