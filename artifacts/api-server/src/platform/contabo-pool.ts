import { pool } from "@workspace/db";
import type { SqlPool } from "@workspace/contabo-runtime";

export const contaboPool: SqlPool = {
  async connect() {
    const client = await pool.connect() as unknown as {
      query: (sql: string, values?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
      release: () => void;
    };
    return {
      query: (sql, values) => client.query(sql, values),
      release: () => client.release(),
    };
  },
};
