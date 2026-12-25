import { logger } from "../lib/logger.js";

type SchemaQuery = (
  sql: string,
  params: string[],
) => Promise<{ rows: Array<{ ready?: boolean }> }>;

export type RestaurantWorkerKind =
  | "delivery-dispatch"
  | "crm-attach-retry"
  | "order-notification"
  | "driver-notification"
  | "notification-template";

const REQUIRED: Record<RestaurantWorkerKind, { procedures: string[]; tables: string[] }> = {
  "delivery-dispatch": {
    procedures: ["public.restaurant_delivery_dispatch_worker_tick(integer)"],
    tables: [],
  },
  "crm-attach-retry": {
    procedures: ["public.restaurant_crm_attach_retry_tick(integer)"],
    tables: [],
  },
  "order-notification": {
    procedures: ["public.restaurant_order_customer_notification_claim(integer)"],
    tables: [],
  },
  "driver-notification": {
    procedures: ["public.restaurant_driver_notification_claim(integer)"],
    tables: [],
  },
  "notification-template": {
    procedures: [],
    tables: ["public.restaurant_whatsapp_template_jobs"],
  },
};

export function restaurantWorkerRequirements(kind: RestaurantWorkerKind): {
  procedures: string[];
  tables: string[];
} {
  return REQUIRED[kind];
}

async function defaultSchemaQuery(sql: string, params: string[]): Promise<{ rows: Array<{ ready?: boolean }> }> {
  const { pool } = await import("@workspace/db");
  return pool.query(sql, params);
}

export async function restaurantWorkerSchemaReady(
  kind: RestaurantWorkerKind,
  query: SchemaQuery = defaultSchemaQuery,
): Promise<boolean> {
  const required = REQUIRED[kind];
  try {
    for (const procedure of required.procedures) {
      const result = await query("select to_regprocedure($1) is not null as ready", [procedure]);
      if (result.rows[0]?.ready !== true) return false;
    }
    for (const table of required.tables) {
      const result = await query("select to_regclass($1) is not null as ready", [table]);
      if (result.rows[0]?.ready !== true) return false;
    }
    return true;
  } catch (error) {
    logger.warn({ err: error, kind }, "Restaurant worker schema probe failed");
    return false;
  }
}
