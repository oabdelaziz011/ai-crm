/**
 * Local-only: apply migration 557 for POS board item prices and fee breakdown.
 */
import { applyLocalMigration } from "./_lib-apply-migration-local.mjs";

await applyLocalMigration({
  version: "557",
  migrationFile: "557_restaurant_pos_board_item_prices.sql",
  verifySql: async (c) => {
    const functions = await c.query(`
      select proname
      from pg_proc
      where proname = 'restaurant_pos_order_board'
    `);
    return { functionCount: functions.rowCount ?? 0 };
  },
});
