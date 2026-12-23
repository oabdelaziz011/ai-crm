/**
 * Local-only: apply migration 552 and record schema_migrations.
 */
import { applyLocalMigration } from "./_lib-apply-migration-local.mjs";

await applyLocalMigration({
  version: "552",
  migrationFile: "552_restaurant_pos_extra_quantity.sql",
  verifySql: async (c) => {
    const column = await c.query(
      `select 1
       from information_schema.columns
       where table_schema = 'public'
         and table_name = 'restaurant_cart_item_modifiers'
         and column_name = 'quantity'`,
    );
    const fn = await c.query(
      "select pg_get_functiondef('internal.restaurant_price_line(uuid,uuid,uuid,uuid,uuid[],integer,text,uuid,text,text,integer)'::regprocedure) as def",
    );
    const def = String(fn.rows[0]?.def || "");
    return {
      hasQuantityColumn: (column.rowCount ?? 0) > 0,
      pricesExtraQuantity: def.includes("m.price * qty.quantity"),
      countsDistinctExtras: def.includes("count(distinct m.id)"),
      allowsRepeatedExtra: !def.includes("duplicate_modifier"),
    };
  },
});
