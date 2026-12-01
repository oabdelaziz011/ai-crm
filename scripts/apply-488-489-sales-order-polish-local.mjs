/**
 * Local-only: apply migrations 488 (order number counters) and 489 (follow-up pacing).
 */
import { applyLocalMigration } from "./_lib-apply-migration-local.mjs";

await applyLocalMigration({
  version: "488",
  migrationFile: "488_sales_order_daily_counters.sql",
  verifySql: async (c) => {
    const fn = await c.query(
      `select proname from pg_proc where proname = 'allocate_sales_order_number'`,
    );
    const tbl = await c.query(
      `select to_regclass('public.company_sales_order_daily_counters') as reg`,
    );
    return {
      function: fn.rows[0]?.proname ?? null,
      table: tbl.rows[0]?.reg ?? null,
    };
  },
});

await applyLocalMigration({
  version: "489",
  migrationFile: "489_sales_follow_up_outbound_pacing.sql",
  verifySql: async (c) => {
    const col = await c.query(
      `select column_name from information_schema.columns
       where table_schema = 'public' and table_name = 'sales_follow_up_settings'
         and column_name = 'min_seconds_between_outbound'`,
    );
    return { column: col.rows[0]?.column_name ?? null };
  },
});
