/**
 * Local-only: encrypted first-party refresh replay columns.
 */
import { applyLocalMigration } from "./_lib-apply-migration-local.mjs";

await applyLocalMigration({
  version: "589",
  migrationFile: "589_first_party_refresh_replay.sql",
  verifySql: async (c) => {
    const columns = await c.query(`
      select column_name
        from information_schema.columns
       where table_schema = 'app_runtime'
         and table_name = 'auth_sessions'
         and column_name in ('successor_session_id', 'replay_ciphertext', 'replay_expires_at')
       order by column_name
    `);
    const index = await c.query(`
      select 1
        from pg_indexes
       where schemaname = 'app_runtime'
         and indexname = 'auth_sessions_replay_expires_idx'
    `);
    return {
      columns: columns.rows.map((row) => row.column_name),
      indexPresent: (index.rowCount ?? 0) > 0,
    };
  },
});
