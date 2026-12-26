export type QueryFilter = {
  op: "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "like" | "ilike" | "in" | "is" | "contains" | "not_eq" | "not_is";
  column: string;
  value: unknown;
};

export type QueryOrder = { column: string; ascending: boolean };

export type DataQueryRequest = {
  table: string;
  action: "select" | "insert" | "update" | "delete" | "upsert";
  columns?: string;
  filters?: QueryFilter[];
  or?: string;
  order?: QueryOrder[];
  limit?: number;
  offset?: number;
  values?: Record<string, unknown> | Array<Record<string, unknown>>;
  onConflict?: string;
  count?: "exact";
  head?: boolean;
};

export type CompiledQuery = {
  sql: string;
  values: unknown[];
  embeds: Array<{
    relation: string;
    alias: string | null;
    columns: string;
    foreignKey: string | null;
    inner: boolean;
  }>;
};

const IDENT = /^[a-z_][a-z0-9_]*$/i;

export function assertIdentifier(value: string, label: string): string {
  if (!IDENT.test(value)) throw new Error(`invalid_${label}`);
  return value;
}

function quoteIdent(value: string): string {
  return `"${assertIdentifier(value, "identifier")}"`;
}

function quoteColumn(column: string): string {
  const match = column.match(/^([a-z_][a-z0-9_]*)((?:->>?[A-Za-z_][A-Za-z0-9_]*)*)$/);
  if (!match) throw new Error("invalid_column");
  let sql = quoteIdent(match[1] ?? "");
  const operators = (match[2] ?? "").match(/->>?[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
  for (const operator of operators) {
    if (operator.startsWith("->>")) sql += `->>'${operator.slice(3)}'`;
    else sql += `->'${operator.slice(2)}'`;
  }
  return sql;
}

export function parseSelect(columns: string | undefined): {
  columns: string[];
  embeds: CompiledQuery["embeds"];
} {
  const source = (columns ?? "*").replace(/\s+/g, " ").trim() || "*";
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  for (const char of source) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) parts.push(current.trim());

  const selected: string[] = [];
  const embeds: CompiledQuery["embeds"] = [];
  for (const part of parts) {
    const embed = part.match(/^(?:([a-z_][a-z0-9_]*)\s*:\s*)?([a-z_][a-z0-9_]*)(?:!([a-z_][a-z0-9_]*))?\s*\((.*)\)$/i);
    if (embed) {
      const relation = embed[2] ?? "";
      const hint = embed[3] ?? null;
      embeds.push({
        relation,
        alias: embed[1] ?? null,
        columns: embed[4]?.trim() || "*",
        foreignKey: hint && hint !== "inner" ? hint : null,
        inner: hint === "inner" || part.includes("!inner"),
      });
      continue;
    }
    if (part === "*") {
      selected.push("*");
      continue;
    }
    const alias = part.match(/^([a-z_][a-z0-9_]*)\s*:\s*([a-z_][a-z0-9_]*)$/i);
    selected.push(alias ? alias[2] ?? part : part);
  }
  return { columns: selected.length ? selected : ["*"], embeds };
}

function compileFilters(filters: QueryFilter[] | undefined, values: unknown[]): string[] {
  const clauses: string[] = [];
  for (const filter of filters ?? []) {
    const column = quoteColumn(filter.column);
    if (filter.op === "is" || filter.op === "not_is") {
      const isNull = filter.value === null || filter.value === "null";
      if (filter.op === "is") clauses.push(isNull ? `${column} is null` : `${column} is not null`);
      else clauses.push(isNull ? `${column} is not null` : `${column} is null`);
      continue;
    }
    if (filter.op === "not_eq") {
      values.push(filter.value);
      clauses.push(`${column} is distinct from $${values.length}`);
      continue;
    }
    if (filter.op === "in") {
      const list = Array.isArray(filter.value) ? filter.value : [];
      if (list.length === 0) {
        clauses.push("false");
        continue;
      }
      const placeholders = list.map((item) => {
        values.push(item);
        return `$${values.length}`;
      });
      clauses.push(`${column} in (${placeholders.join(", ")})`);
      continue;
    }
    values.push(filter.value);
    const placeholder = `$${values.length}`;
    const operator =
      filter.op === "eq" ? "="
        : filter.op === "neq" ? "<>"
          : filter.op === "gt" ? ">"
            : filter.op === "gte" ? ">="
              : filter.op === "lt" ? "<"
                : filter.op === "lte" ? "<="
                  : filter.op === "like" ? "like"
                    : filter.op === "ilike" ? "ilike"
                      : filter.op === "contains" ? "@>"
                        : null;
    if (!operator) throw new Error("invalid_filter");
    clauses.push(`${column} ${operator} ${placeholder}`);
  }
  return clauses;
}

function splitTopLevel(expression: string): string[] {
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  for (const char of expression) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (depth < 0) throw new Error("invalid_or_filter");
    if (char === "," && depth === 0) {
      if (current.trim()) parts.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (depth !== 0) throw new Error("invalid_or_filter");
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function compileOrClause(part: string, values: unknown[]): string {
  const grouped = part.match(/^and\((.*)\)$/i);
  if (grouped) {
    const inner = splitTopLevel(grouped[1] ?? "").map((item) => compileOrClause(item, values));
    if (inner.length === 0) throw new Error("invalid_or_filter");
    return `(${inner.join(" and ")})`;
  }
  const inMatch = part.match(/^([a-z_][a-z0-9_]*(?:->>?[A-Za-z_][A-Za-z0-9_]*)*)\.in\.\((.*)\)$/i);
  if (inMatch) {
    const column = quoteColumn(inMatch[1] ?? "");
    const list = (inMatch[2] ?? "").split(",").map((item) => item.trim()).filter(Boolean);
    if (list.length === 0) return "false";
    const placeholders = list.map((item) => {
      values.push(item);
      return `$${values.length}`;
    });
    return `${column} in (${placeholders.join(", ")})`;
  }
  const match = part.match(/^([a-z_][a-z0-9_]*(?:->>?[A-Za-z_][A-Za-z0-9_]*)*)\.(eq|neq|gt|gte|lt|lte|ilike|like|is)\.(.*)$/i);
  if (!match) throw new Error("invalid_or_filter");
  const column = quoteColumn(match[1] ?? "");
  const op = match[2] ?? "";
  const raw = match[3] ?? "";
  if (op === "is") return raw === "null" ? `${column} is null` : `${column} is not null`;
  values.push(raw);
  const placeholder = `$${values.length}`;
  const operator = op === "eq" ? "=" : op === "neq" ? "<>" : op === "ilike" ? "ilike" : op === "like" ? "like" : op;
  return `${column} ${operator} ${placeholder}`;
}

function compileOr(expression: string | undefined, values: unknown[]): string | null {
  if (!expression?.trim()) return null;
  const clauses = splitTopLevel(expression).map((part) => compileOrClause(part, values));
  return clauses.length ? `(${clauses.join(" or ")})` : null;
}

export function compileDataQuery(
  request: DataQueryRequest,
  columnTypes: Record<string, string> = {},
): CompiledQuery {
  const table = quoteIdent(request.table);
  const values: unknown[] = [];
  const bindColumn = (column: string, value: unknown) => bindRpcParameter(value ?? null, columnTypes[column]);
  const parsed = parseSelect(request.columns);
  const selectSql = parsed.columns.includes("*")
    ? "*"
    : parsed.columns.map((column) => quoteIdent(column)).join(", ");
  const orderSql = request.order?.length
    ? ` order by ${request.order.map((item) => `${quoteIdent(item.column)} ${item.ascending ? "asc" : "desc"}`).join(", ")}`
    : "";
  const limitSql = request.limit != null ? ` limit ${Math.max(0, Math.min(1000, Math.trunc(request.limit)))}` : "";
  const offsetSql = request.offset != null ? ` offset ${Math.max(0, Math.trunc(request.offset))}` : "";
  const compileWhere = () => {
    const where = [
      ...compileFilters(request.filters, values),
      compileOr(request.or, values),
    ].filter((item): item is string => Boolean(item));
    return {
      where,
      whereSql: where.length ? ` where ${where.join(" and ")}` : "",
    };
  };

  if (request.action === "select") {
    const { whereSql } = compileWhere();
    const countOnly = request.count === "exact" && request.head === true;
    return {
      sql: countOnly
        ? `select count(*)::int as count from public.${table}${whereSql}`
        : `select ${selectSql} from public.${table}${whereSql}${orderSql}${limitSql}${offsetSql}`,
      values,
      embeds: countOnly ? [] : parsed.embeds,
    };
  }

  const rows = Array.isArray(request.values) ? request.values : request.values ? [request.values] : [];
  if (request.action === "insert" || request.action === "upsert") {
    if (rows.length === 0) throw new Error("missing_values");
    const columns = Object.keys(rows[0] ?? {}).map((column) => assertIdentifier(column, "column"));
    const tuples = rows.map((row) => {
      const placeholders = columns.map((column) => {
        values.push(bindColumn(column, row[column]));
        return `$${values.length}`;
      });
      return `(${placeholders.join(", ")})`;
    });
    const conflict = request.action === "upsert"
      ? ` on conflict (${(request.onConflict ?? "id").split(",").map((item) => quoteIdent(item.trim())).join(", ")}) do update set ${columns.map((column) => `${quoteIdent(column)} = excluded.${quoteIdent(column)}`).join(", ")}`
      : "";
    return {
      sql: `insert into public.${table} (${columns.map(quoteIdent).join(", ")}) values ${tuples.join(", ")}${conflict} returning ${selectSql === "*" ? "*" : selectSql}`,
      values,
      embeds: parsed.embeds,
    };
  }

  if (request.action === "update") {
    const patch = Array.isArray(request.values) ? request.values[0] : request.values;
    if (!patch) throw new Error("missing_values");
    const assignments = Object.keys(patch).map((column) => {
      values.push(bindColumn(column, patch[column]));
      return `${quoteIdent(column)} = $${values.length}`;
    });
    const { where: updateWhere, whereSql } = compileWhere();
    if (updateWhere.length === 0) throw new Error("update_requires_filter");
    return {
      sql: `update public.${table} set ${assignments.join(", ")}${whereSql} returning ${selectSql === "*" ? "*" : selectSql}`,
      values,
      embeds: parsed.embeds,
    };
  }

  const { where, whereSql } = compileWhere();
  if (where.length === 0) throw new Error("delete_requires_filter");
  return {
    sql: `delete from public.${table}${whereSql} returning ${selectSql === "*" ? "*" : selectSql}`,
    values,
    embeds: parsed.embeds,
  };
}

function isJsonPgType(pgType: string | undefined): boolean {
  const normalized = (pgType ?? "").trim().toLowerCase();
  return normalized === "json" || normalized === "jsonb";
}

/** Bind one RPC argument for node-pg using the declared Postgres parameter type. */
export function bindRpcParameter(value: unknown, pgType?: string): unknown {
  if (value == null) return null;
  if (!isJsonPgType(pgType)) return value;
  // Callers sometimes pre-stringify jsonb. Re-encoding would turn the payload into a JSON string.
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  // node-pg serializes JS arrays as Postgres array literals (`{...}`), which Postgres cannot cast to json/jsonb.
  return JSON.stringify(value);
}

export function compileRpc(
  name: string,
  args: Record<string, unknown>,
  argTypes: Record<string, string> = {},
): CompiledQuery {
  const fn = assertIdentifier(name, "rpc");
  const values: unknown[] = [];
  const named = Object.entries(args).map(([key, value]) => {
    values.push(bindRpcParameter(value, argTypes[key]));
    return `${assertIdentifier(key, "rpc_arg")} := $${values.length}`;
  });
  return {
    sql: `select * from public.${quoteIdent(fn)}(${named.join(", ")})`,
    values,
    embeds: [],
  };
}
