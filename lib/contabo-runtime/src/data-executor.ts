import { compileDataQuery, compileRpc, type DataQueryRequest } from "./query-builder.js";
import { tenantContextSql, type TenantQueryContext } from "./tenant-context.js";
import type { SqlClient } from "./postgres-auth-store.js";

const PUBLIC_RPCS = new Set([
  "resolve_public_company_host",
  "website_public_resolve",
  "website_public_products",
  "website_public_submit_contact",
  "website_booking_catalog",
  "website_service_pricing",
  "website_slug_available",
  "portal_start_auth_challenge",
  "portal_verify_auth_challenge",
  "portal_resolve_customer_by_phone",
  "portal_upsert_customer",
  "portal_consume_check_in_token",
  "portal_create_check_in_token",
  "portal_get_document_signed_url",
]);

export function isPublicRpc(name: string): boolean {
  return PUBLIC_RPCS.has(name);
}

export type SqlPool = {
  connect(): Promise<SqlClient & { release(): void }>;
};

async function withTenant<T>(
  pool: SqlPool,
  context: TenantQueryContext | null,
  run: (client: SqlClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  await client.query("begin");
  try {
    if (context) {
      const role = context.role === "service_role" ? "service_role" : "authenticated";
      await client.query(`set local role ${role}`);
      const settings = tenantContextSql(context);
      await client.query(settings.sql, settings.values);
    } else {
      await client.query("set local role anon");
    }
    const result = await run(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

function unwrapRpcRows(rows: Array<Record<string, unknown>>): unknown {
  if (rows.length === 0) return null;
  const keys = Object.keys(rows[0] ?? {});
  if (rows.length === 1) {
    if (keys.length === 1) return rows[0]?.[keys[0] ?? ""] ?? null;
    return rows[0];
  }
  if (keys.length === 1) return rows.map((row) => row[keys[0] ?? ""]);
  return rows;
}

function singularStem(name: string): string {
  if (name.endsWith("ies") && name.length > 3) return `${name.slice(0, -3)}y`;
  if (name.endsWith("ches") || name.endsWith("shes") || name.endsWith("xes") || name.endsWith("zes")) {
    return name.slice(0, -2);
  }
  if (name.endsWith("s") && !name.endsWith("ss")) return name.slice(0, -1);
  return name;
}

function singularForeignKey(relation: string): string {
  return `${singularStem(relation)}_id`;
}

/** Resolve the parent-row FK used to load an embedded relation. */
export function resolveEmbedForeignKey(
  row: Record<string, unknown> | undefined,
  embed: { relation: string; foreignKey: string | null },
): string {
  if (embed.foreignKey && (!row || embed.foreignKey in row)) return embed.foreignKey;
  const guessed = singularForeignKey(embed.relation);
  if (row && guessed in row) return guessed;
  // company_channels.channel_id references communication_channels.id
  if (embed.relation === "communication_channels" && row && "channel_id" in row) return "channel_id";
  if (embed.foreignKey) return embed.foreignKey;
  if (row && `${embed.relation}_id` in row) return `${embed.relation}_id`;
  return guessed;
}

/** Child column that points back at the parent row when the parent does not store the relation id. */
export function resolveReverseEmbedForeignKey(
  parentTable: string,
  row: Record<string, unknown> | undefined,
  embed: { relation: string; foreignKey: string | null },
): string | null {
  if (!row || !("id" in row)) return null;
  const belongsTo = resolveEmbedForeignKey(row, embed);
  if (belongsTo in row) return null;
  if (embed.foreignKey && !(embed.foreignKey in row)) return embed.foreignKey;
  return `${singularStem(parentTable)}_id`;
}

function embedColumnsWithForeignKey(columns: string, foreignKey: string): string {
  if (columns.trim() === "*") return "*";
  const selected = columns.split(",").map((column) => column.trim()).filter(Boolean);
  if (selected.includes(foreignKey)) return columns;
  return `${columns}, ${foreignKey}`;
}

async function childHasColumn(client: SqlClient, table: string, column: string): Promise<boolean> {
  const result = await client.query(
    `select 1
       from information_schema.columns
      where table_schema = 'public'
        and table_name = $1
        and column_name = $2
      limit 1`,
    [table, column],
  );
  return result.rows.length > 0;
}

async function attachEmbeds(
  client: SqlClient,
  rows: Array<Record<string, unknown>>,
  embeds: ReturnType<typeof compileDataQuery>["embeds"],
  parentTable: string,
): Promise<Array<Record<string, unknown>>> {
  if (rows.length === 0 || embeds.length === 0) return rows;
  const next = rows.map((row) => ({ ...row }));
  for (const embed of embeds) {
    const attach = (row: Record<string, unknown>, value: unknown) => {
      row[embed.relation] = value;
      if (embed.alias) row[embed.alias] = value;
    };
    const reverseKey = resolveReverseEmbedForeignKey(parentTable, next[0], embed);
    if (reverseKey && (await childHasColumn(client, embed.relation, reverseKey))) {
      const parentIds = [...new Set(next.map((row) => row.id).filter((value) => value != null))];
      if (parentIds.length === 0) {
        for (const row of next) attach(row, []);
        continue;
      }
      const compiled = compileDataQuery({
        table: embed.relation,
        action: "select",
        columns: embedColumnsWithForeignKey(embed.columns, reverseKey),
        filters: [{ op: "in", column: reverseKey, value: parentIds }],
      });
      const related = await client.query(compiled.sql, compiled.values);
      const grouped = new Map<string, Array<Record<string, unknown>>>();
      for (const relatedRow of related.rows) {
        const key = String(relatedRow[reverseKey] ?? "");
        const bucket = grouped.get(key) ?? [];
        bucket.push(relatedRow);
        grouped.set(key, bucket);
      }
      for (const row of next) {
        attach(row, grouped.get(String(row.id ?? "")) ?? []);
      }
      continue;
    }

    const foreignKey = resolveEmbedForeignKey(next[0], embed);
    const ids = [...new Set(next.map((row) => row[foreignKey]).filter((value) => value != null))];
    if (ids.length === 0) {
      for (const row of next) attach(row, null);
      continue;
    }
    const compiled = compileDataQuery({
      table: embed.relation,
      action: "select",
      columns: embed.columns,
      filters: [{ op: "in", column: "id", value: ids }],
    });
    const related = await client.query(compiled.sql, compiled.values);
    const byId = new Map(related.rows.map((row) => [String(row.id), row]));
    for (const row of next) {
      attach(row, byId.get(String(row[foreignKey] ?? "")) ?? null);
    }
  }
  return embedInnerFilter(next, embeds);
}

function embedInnerFilter(
  rows: Array<Record<string, unknown>>,
  embeds: ReturnType<typeof compileDataQuery>["embeds"],
): Array<Record<string, unknown>> {
  return rows.filter((row) =>
    embeds.every((embed) => {
      if (!embed.inner) return true;
      const value = row[embed.relation];
      if (Array.isArray(value)) return value.length > 0;
      return value != null;
    }),
  );
}

export async function executeDataQuery(
  pool: SqlPool,
  request: DataQueryRequest,
  context: TenantQueryContext | null,
): Promise<{ data: unknown; error: { message: string } | null; count: number | null }> {
  try {
    const compiled = compileDataQuery(request);
    const rows = await withTenant(pool, context, async (client) => {
      const result = await client.query(compiled.sql, compiled.values);
      if (request.count === "exact" && request.head === true) return result.rows;
      const dataRows = await attachEmbeds(client, result.rows, compiled.embeds, request.table);
      if (request.count !== "exact") return dataRows;
      const countQuery = compileDataQuery({ ...request, head: true });
      const counted = await client.query(countQuery.sql, countQuery.values);
      return { dataRows, count: Number(counted.rows[0]?.count ?? 0) };
    });
    if (request.count === "exact" && request.head === true) {
      const count = Number((rows as Array<{ count?: number }>)[0]?.count ?? 0);
      return { data: null, error: null, count };
    }
    if (request.count === "exact") {
      const counted = rows as { dataRows: Array<Record<string, unknown>>; count: number };
      return { data: counted.dataRows, error: null, count: counted.count };
    }
    return { data: rows, error: null, count: null };
  } catch (error) {
    return { data: null, error: { message: error instanceof Error ? error.message : "query_failed" }, count: null };
  }
}

export async function executeRpc(
  pool: SqlPool,
  name: string,
  args: Record<string, unknown>,
  context: TenantQueryContext | null,
): Promise<{ data: unknown; error: { message: string } | null }> {
  try {
    if (!context && !isPublicRpc(name)) {
      return { data: null, error: { message: "authentication_required" } };
    }
    const compiled = compileRpc(name, args);
    const result = await withTenant(pool, context, (client) => client.query(compiled.sql, compiled.values));
    return { data: unwrapRpcRows(result.rows), error: null };
  } catch (error) {
    return { data: null, error: { message: error instanceof Error ? error.message : "rpc_failed" } };
  }
}
