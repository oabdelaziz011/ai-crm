/**
 * Local-only: apply migration 555 for the POS order board.
 */
import { applyLocalMigration } from "./_lib-apply-migration-local.mjs";

await applyLocalMigration({
  version: "555",
  migrationFile: "555_restaurant_pos_order_board.sql",
  verifySql: async (c) => {
    const functions = await c.query(`
      select proname
      from pg_proc
      where proname = 'restaurant_pos_order_board'
    `);
    return { functionCount: functions.rowCount ?? 0 };
  },
});
