/**
 * Local-only: apply migration 554 for dine-in service, table settlement, and CRM orders.
 */
import { applyLocalMigration } from "./_lib-apply-migration-local.mjs";

await applyLocalMigration({
  version: "554",
  migrationFile: "554_restaurant_pos_service_table_settle.sql",
  verifySql: async (c) => {
    const columns = await c.query(`
      select column_name
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'restaurant_carts'
        and column_name = 'pos_service_percent'
    `);
    const functions = await c.query(`
      select proname
      from pg_proc
      where proname in (
        'restaurant_pos_cart_set_service',
        'restaurant_pos_cart_set_customer',
        'restaurant_pos_cart_set_order_type',
        'restaurant_table_settle',
        'restaurant_customer_orders'
      )
    `);
    return {
      hasServiceColumn: (columns.rowCount ?? 0) === 1,
      functionCount: functions.rowCount ?? 0,
    };
  },
});
