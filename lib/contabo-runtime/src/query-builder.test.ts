import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bindRpcParameter, compileDataQuery, compileRpc, parseSelect } from "./query-builder.js";
import { resolveEmbedForeignKey, resolveReverseEmbedForeignKey } from "./data-executor.js";
import { assertStorageAccess } from "./storage-access.js";
import { parseRealtimePayload } from "./realtime-listen.js";

describe("contabo query compiler", () => {
  it("compiles nested selects, json filters, counts, and parameterized or clauses", () => {
    const parsed = parseSelect("id, branches(id, name), companies!inner(id)");
    assert.equal(parsed.embeds.length, 2);
    const aliased = parseSelect(
      "*, communication_channel:communication_channels!channel_id(id, key)",
    );
    assert.equal(aliased.embeds[0]?.relation, "communication_channels");
    assert.equal(aliased.embeds[0]?.alias, "communication_channel");
    assert.equal(aliased.embeds[0]?.foreignKey, "channel_id");
    assert.equal(
      resolveEmbedForeignKey({ channel_id: "ch-1" }, { relation: "communication_channels", foreignKey: null }),
      "channel_id",
    );
    assert.equal(
      resolveEmbedForeignKey({ branch_id: "br-1" }, { relation: "branches", foreignKey: null }),
      "branch_id",
    );
    assert.equal(
      resolveEmbedForeignKey(
        { id: "conn-1", provider_id: "prov-1" },
        { relation: "ai_provider_definitions", foreignKey: null },
      ),
      "provider_id",
    );
    assert.equal(
      resolveEmbedForeignKey(
        { id: "conn-1", provider_id: "prov-1" },
        { relation: "ai_provider_definitions", foreignKey: "provider_id" },
      ),
      "provider_id",
    );
    assert.equal(
      resolveReverseEmbedForeignKey(
        "companies",
        { id: "co-1" },
        { relation: "company_billing_profiles", foreignKey: null },
      ),
      "company_id",
    );
    assert.equal(
      resolveReverseEmbedForeignKey("companies", { id: "co-1" }, { relation: "branches", foreignKey: null }),
      "company_id",
    );
    assert.equal(
      resolveReverseEmbedForeignKey(
        "scheduling_resources",
        { id: "res-1", branch_id: "br-1" },
        { relation: "branches", foreignKey: null },
      ),
      null,
    );
    const compiled = compileDataQuery({
      table: "profiles",
      action: "select",
      columns: "id, company_id",
      filters: [
        { op: "eq", column: "company_id", value: "company-1" },
        { op: "not_is", column: "metadata->emailRoutingClassification", value: null },
      ],
      or: "id.eq.user-1,user_id.eq.user-1",
      count: "exact",
      head: true,
    });
    assert.match(compiled.sql, /count\(\*\)/);
    const countedRows = compileDataQuery({
      table: "notifications",
      action: "select",
      columns: "id, title",
      filters: [{ op: "eq", column: "company_id", value: "company-1" }],
      count: "exact",
      limit: 12,
    });
    assert.match(countedRows.sql, /select "id", "title"/);
    assert.equal(countedRows.sql.includes("count(*)"), false);
    assert.match(compiled.sql, /"metadata"->'emailRoutingClassification' is not null/);
    assert.equal(compiled.values.includes("company-1"), true);
    assert.equal(compiled.sql.includes("company-1"), false);
    const inbox = compileDataQuery({
      table: "conversations",
      action: "select",
      columns: "*",
      or: "channel_type.in.(whatsapp,sms),and(channel_type.eq.web_chat,metadata->>publicWebChat.eq.true,metadata->>channelProvider.eq.valueor.web_widget)",
    });
    assert.match(inbox.sql, /"channel_type" in \(\$1, \$2\)/);
    assert.match(inbox.sql, /"metadata"->>'publicWebChat' = \$4/);
    assert.deepEqual(inbox.values, ["whatsapp", "sms", "web_chat", "true", "valueor.web_widget"]);
    const visibility = compileDataQuery({
      table: "conversations",
      action: "select",
      or: "assigned_user_id.eq.user-1,and(assigned_user_id.is.null,department_id.eq.dept-1),department_id.in.(dept-2,dept-3)",
    });
    assert.match(visibility.sql, /"assigned_user_id" is null/);
    assert.match(visibility.sql, /"department_id" in \(\$3, \$4\)/);
    const negated = compileDataQuery({
      table: "scheduling_bookings",
      action: "select",
      filters: [{ op: "not_eq", column: "status", value: "rescheduled" }],
    });
    assert.match(negated.sql, /"status" is distinct from \$1/);
    const updated = compileDataQuery({
      table: "notifications",
      action: "update",
      values: { is_read: true },
      filters: [{ op: "eq", column: "id", value: "note-1" }],
      columns: "id,is_read",
    });
    assert.match(updated.sql, /set "is_read" = \$1 where "id" = \$2/);
    assert.deepEqual(updated.values, [true, "note-1"]);
  });

  it("compiles multiline profile selects with embedded relations", () => {
    const parsed = parseSelect(`
      id,
      user_id,
      companies (
        id,
        name
      )
    `);
    assert.deepEqual(parsed.columns, ["id", "user_id"]);
    assert.equal(parsed.embeds[0]?.relation, "companies");
    assert.equal(parsed.embeds[0]?.columns, "id, name");
    const compiled = compileDataQuery({
      table: "profiles",
      action: "select",
      columns: `
        id,
        full_name,
        companies (
          id,
          name
        )
      `,
      filters: [{ op: "eq", column: "id", value: "user-1" }],
    });
    assert.match(compiled.sql, /select "id", "full_name" from public\."profiles"/);
    assert.equal(compiled.embeds.length, 1);
  });

  it("rejects unsafe identifiers and compiles named RPC arguments", () => {
    assert.throws(() => compileDataQuery({ table: "profiles;drop", action: "select" }), /invalid_identifier/);
    const rpc = compileRpc("load_user_auth_context", { p_user_id: "user-1" });
    assert.match(rpc.sql, /public\."load_user_auth_context"/);
    assert.deepEqual(rpc.values, ["user-1"]);
  });

  it("JSON-encodes jsonb arrays and leaves Postgres array arguments native", () => {
    const items = [{ product_id: "prod-1", quantity: 1, modifier_ids: [] }];
    const unbound = compileRpc("restaurant_pos_add_items_to_open_order", {
      p_order_id: "order-1",
      p_items: items,
      p_idempotency_key: "append-1",
    });
    assert.equal(Array.isArray(unbound.values[1]), true);

    const bound = compileRpc(
      "restaurant_pos_add_items_to_open_order",
      {
        p_order_id: "order-1",
        p_items: items,
        p_idempotency_key: "append-1",
      },
      { p_order_id: "uuid", p_items: "jsonb", p_idempotency_key: "text" },
    );
    assert.equal(bound.values[1], JSON.stringify(items));
    assert.equal(bindRpcParameter([], "jsonb"), "[]");
    const toolWrite = compileDataQuery(
      {
        table: "ai_employees",
        action: "update",
        values: {
          allowed_tool_keys: ["knowledge_search", "search_customer"],
          allowed_skill_ids: ["11111111-1111-4111-8111-111111111111"],
          runtime_configuration: { retryCount: 2 },
        },
        filters: [{ op: "eq", column: "id", value: "emp-1" }],
      },
      {
        allowed_tool_keys: "jsonb",
        allowed_skill_ids: "_uuid",
        runtime_configuration: "jsonb",
      },
    );
    assert.equal(toolWrite.values[0], JSON.stringify(["knowledge_search", "search_customer"]));
    assert.deepEqual(toolWrite.values[1], ["11111111-1111-4111-8111-111111111111"]);
    assert.equal(toolWrite.values[2], JSON.stringify({ retryCount: 2 }));
    const emptyTools = compileDataQuery(
      {
        table: "ai_employees",
        action: "insert",
        values: { allowed_tool_keys: [], tags: [] },
      },
      { allowed_tool_keys: "jsonb", tags: "jsonb" },
    );
    assert.deepEqual(emptyTools.values, ["[]", "[]"]);
    assert.equal(bindRpcParameter(JSON.stringify(items), "jsonb"), JSON.stringify(items));
    assert.deepEqual(bindRpcParameter(["card", "cash"], "text[]"), ["card", "cash"]);
    assert.deepEqual(bindRpcParameter(["11111111-1111-4111-8111-111111111111"], "uuid[]"), [
      "11111111-1111-4111-8111-111111111111",
    ]);

    const driver = compileRpc(
      "restaurant_driver_save",
      {
        p_branch_ids: ["branch-1"],
        p_working_hours: { mon: ["09:00", "17:00"] },
      },
      { p_branch_ids: "uuid[]", p_working_hours: "jsonb" },
    );
    assert.deepEqual(driver.values[0], ["branch-1"]);
    assert.equal(driver.values[1], JSON.stringify({ mon: ["09:00", "17:00"] }));
  });

  it("denies avatar path traversal and cross-user avatar writes", () => {
    assert.throws(
      () => assertStorageAccess({
        bucket: "avatars",
        objectPath: "../secret",
        userId: "user-1",
        companyId: "company-1",
        isSuperAdmin: false,
      }),
      /invalid_storage_path/,
    );
    assert.throws(
      () => assertStorageAccess({
        bucket: "avatars",
        objectPath: "user-2/photo.png",
        userId: "user-1",
        companyId: "company-1",
        isSuperAdmin: false,
      }),
      /storage_forbidden/,
    );
  });

  it("parses company-scoped realtime payloads and ignores foreign shapes", () => {
    const event = parseRealtimePayload(JSON.stringify({
      companyId: "company-1",
      table: "notifications",
      type: "INSERT",
      recordId: "note-1",
      new: { id: "note-1" },
    }));
    assert.equal(event?.recordId, "note-1");
    assert.equal(parseRealtimePayload("{"), null);
  });
});
