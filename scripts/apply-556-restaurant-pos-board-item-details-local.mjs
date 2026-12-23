/**
 * Local-only: apply migration 556 for POS board item details.
 */
import { applyLocalMigration } from "./_lib-apply-migration-local.mjs";

await applyLocalMigration({
  version: "556",
  migrationFile: "556_restaurant_pos_board_item_details.sql",
  verifySql: async (c) => {
    const functions = await c.query(`
      select proname
      from pg_proc
      where proname in ('restaurant_pos_order_board', 'restaurant_order_get')
    `);
    return { functionCount: functions.rowCount ?? 0 };
  },
});
