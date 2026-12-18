import {
  executeDataQuery,
  executeRpc,
  type DataQueryRequest,
  type TenantQueryContext,
} from "@workspace/contabo-runtime";
import { contaboPool } from "./contabo-pool.js";

type QueryResult = { data: unknown; error: { message: string } | null };

class QueryBuilder implements PromiseLike<QueryResult> {
  private request: DataQueryRequest;
  private singleMode: "many" | "single" | "maybe" = "many";

  constructor(
    table: string,
    private readonly context: TenantQueryContext,
  ) {
    this.request = { table, action: "select", columns: "*" };
  }

  select(columns = "*") {
    this.request.columns = columns;
    return this;
  }

  insert(values: Record<string, unknown> | Array<Record<string, unknown>>) {
    this.request.action = "insert";
    this.request.values = values;
    return this;
  }

  update(values: Record<string, unknown>) {
    this.request.action = "update";
    this.request.values = values;
    return this;
  }

  upsert(values: Record<string, unknown> | Array<Record<string, unknown>>, options?: { onConflict?: string }) {
    this.request.action = "upsert";
    this.request.values = values;
    this.request.onConflict = options?.onConflict;
    return this;
  }

  delete() {
    this.request.action = "delete";
    return this;
  }

  eq(column: string, value: unknown) { return this.filter("eq", column, value); }
  neq(column: string, value: unknown) { return this.filter("neq", column, value); }
  gt(column: string, value: unknown) { return this.filter("gt", column, value); }
  gte(column: string, value: unknown) { return this.filter("gte", column, value); }
  lt(column: string, value: unknown) { return this.filter("lt", column, value); }
  lte(column: string, value: unknown) { return this.filter("lte", column, value); }
  like(column: string, value: unknown) { return this.filter("like", column, value); }
  ilike(column: string, value: unknown) { return this.filter("ilike", column, value); }
  in(column: string, value: unknown[]) { return this.filter("in", column, value); }
  is(column: string, value: unknown) { return this.filter("is", column, value); }
  contains(column: string, value: unknown) { return this.filter("contains", column, value); }

  or(expression: string) {
    this.request.or = expression;
    return this;
  }

  order(column: string, options?: { ascending?: boolean }) {
    this.request.order = [...(this.request.order ?? []), { column, ascending: options?.ascending !== false }];
    return this;
  }

  limit(count: number) {
    this.request.limit = count;
    return this;
  }

  range(from: number, to: number) {
    this.request.offset = from;
    this.request.limit = to - from + 1;
    return this;
  }

  single() {
    this.singleMode = "single";
    return this;
  }

  maybeSingle() {
    this.singleMode = "maybe";
    return this;
  }

  private filter(op: NonNullable<DataQueryRequest["filters"]>[number]["op"], column: string, value: unknown) {
    this.request.filters = [...(this.request.filters ?? []), { op, column, value }];
    return this;
  }

  then<TResult1 = QueryResult, TResult2 = never>(
    onfulfilled?: ((value: QueryResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ) {
    return this.execute().then(onfulfilled, onrejected);
  }

  private async execute(): Promise<QueryResult> {
    const result = await executeDataQuery(contaboPool, this.request, this.context);
    if (result.error) return result;
    const rows = Array.isArray(result.data) ? result.data : [];
    if (this.singleMode === "many") return { data: rows, error: null };
    if (rows.length === 1) return { data: rows[0], error: null };
    if (this.singleMode === "maybe" && rows.length === 0) return { data: null, error: null };
    return { data: null, error: { message: "JSON object requested, multiple (or no) rows returned" } };
  }
}

export function createContaboServiceClient() {
  const context: TenantQueryContext = {
    userId: "00000000-0000-4000-8000-000000000000",
    role: "service_role",
    companyId: null,
    isSuperAdmin: true,
  };
  return {
    from(table: string) {
      return new QueryBuilder(table, context);
    },
    async rpc(name: string, args: Record<string, unknown> = {}) {
      return executeRpc(contaboPool, name, args, context);
    },
  };
}
