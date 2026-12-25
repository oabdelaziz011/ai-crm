import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PROMPT_TEMPLATE_DEFAULT_TOOL_KEYS,
  SALES_DEMO_TOOL_KEYS,
  WEBHOOK_STUB_TOOL_KEYS,
  clearAvailableToolKeys,
  groupAvailableToolsByCapability,
  intersectAllowedToolKeysWithEntitlements,
  intersectToolKeysWithAvailable,
  resolveAvailableEmployeeTools,
  resolveEntitledAssignedToolKeys,
  resolveEntitledToolKeys,
  resolveRequiredFeatureCodesForTool,
  selectAllAvailableToolKeys,
  splitAssignedToolKeys,
  toggleAvailableToolKey,
  toolSatisfiesCommercialFeatures,
  upgradeLegacyKnowledgeToolKeys,
} from "./ai-employee-capability-catalog.js";

const catalog = [
  { key: "search_customer", displayName: "Search Customers", category: "crm" },
  { key: "create_customer", displayName: "Create Customer", category: "crm" },
  { key: "update_customer", displayName: "Update Customer", category: "crm" },
  { key: "search_availability", displayName: "Search Availability", category: "scheduling" },
  { key: "create_booking", displayName: "Create Booking", category: "scheduling" },
  { key: "search_bookings", displayName: "Search Bookings", category: "scheduling" },
  { key: "reschedule_booking", displayName: "Reschedule Booking", category: "scheduling" },
  { key: "cancel_booking", displayName: "Cancel Booking", category: "scheduling" },
  { key: "check_in", displayName: "Check In", category: "scheduling" },
  { key: "check_out", displayName: "Check Out", category: "scheduling" },
  { key: "list_demo_types", displayName: "List Demo Types", category: "scheduling" },
  { key: "search_demo_availability", displayName: "Search Demo Availability", category: "scheduling" },
  { key: "find_next_demo", displayName: "Find Next Demo", category: "scheduling" },
  { key: "create_demo_booking", displayName: "Create Demo Booking", category: "scheduling" },
  { key: "create_ticket", displayName: "Create Ticket", category: "support" },
  { key: "search_ticket", displayName: "Search Tickets", category: "support" },
  { key: "create_lead", displayName: "Create Lead", category: "sales" },
  { key: "search_lead", displayName: "Search Leads", category: "sales" },
  { key: "escalate_to_human", displayName: "Escalate To Human", category: "handoff" },
  { key: "queue_handoff", displayName: "Queue Handoff", category: "handoff" },
  { key: "return_to_ai", displayName: "Return To AI", category: "handoff" },
  { key: "knowledge_search", displayName: "Knowledge Search", category: "knowledge" },
  { key: "invoice_search", displayName: "Invoice Search", category: "billing" },
  { key: "transfer_to_workflow", displayName: "Transfer To Workflow", category: "automation" },
  { key: "knowledge_lookup", displayName: "Knowledge Lookup", category: "knowledge" },
];

describe("ai-employee-capability-catalog", () => {
  it("handoff tools require ai_employee + omnichannel (offer and route codes match)", () => {
    assert.deepEqual(resolveRequiredFeatureCodesForTool("escalate_to_human"), [
      "ai_employee",
      "omnichannel",
    ]);
    const entitledWithoutOmni = resolveEntitledToolKeys(["ai_employee", "bookings"]);
    assert.equal(entitledWithoutOmni.has("escalate_to_human"), false);
    const entitledWithOmni = resolveEntitledToolKeys(["ai_employee", "omnichannel"]);
    assert.equal(entitledWithOmni.has("escalate_to_human"), true);
  });

  it("intersectAllowedToolKeysWithEntitlements drops escalate without Omnichannel", () => {
    const assigned = ["knowledge_search", "escalate_to_human", "create_booking"];
    assert.deepEqual(
      intersectAllowedToolKeysWithEntitlements(assigned, ["ai_employee", "bookings"]),
      ["knowledge_search", "create_booking"],
    );
    assert.deepEqual(
      intersectAllowedToolKeysWithEntitlements(assigned, ["ai_employee", "bookings", "omnichannel"]),
      assigned,
    );
  });

  it("resolveEntitledAssignedToolKeys never offers escalate without Omnichannel", async () => {
    const assigned = ["knowledge_search", "escalate_to_human"];
    const withoutOmni = await resolveEntitledAssignedToolKeys({
      companyId: "c1",
      assignedToolKeys: assigned,
      isFeatureEnabled: async (_companyId, code) => code === "ai_employee",
    });
    assert.deepEqual(withoutOmni, ["knowledge_search"]);
    assert.equal(withoutOmni.includes("escalate_to_human"), false);

    const withOmni = await resolveEntitledAssignedToolKeys({
      companyId: "c1",
      assignedToolKeys: assigned,
      isFeatureEnabled: async (_companyId, code) =>
        code === "ai_employee" || code === "omnichannel",
    });
    assert.deepEqual(withOmni, assigned);
  });

  it("A. company with bookings: booking tools visible", () => {
    const tools = resolveAvailableEmployeeTools({
      enabledFeatureCodes: ["ai_employee", "bookings"],
      catalogTools: catalog,
      webhookFacing: false,
    });
    const keys = tools.map((tool) => tool.key);
    assert.ok(keys.includes("search_availability"));
    assert.ok(keys.includes("create_booking"));
    assert.ok(keys.includes("reschedule_booking"));
  });

  it("B. company without bookings: booking tools not visible", () => {
    const tools = resolveAvailableEmployeeTools({
      enabledFeatureCodes: ["ai_employee", "customers", "ticketing", "ai_ticketing"],
      catalogTools: catalog,
      webhookFacing: false,
    });
    const keys = tools.map((tool) => tool.key);
    assert.equal(keys.includes("create_booking"), false);
    assert.equal(keys.includes("search_availability"), false);
    assert.ok(keys.includes("search_customer"));
    assert.ok(keys.includes("create_ticket"));
  });

  it("C. company with ticketing: ticket tools visible", () => {
    const tools = resolveAvailableEmployeeTools({
      enabledFeatureCodes: ["ai_employee", "ticketing", "ai_ticketing"],
      catalogTools: catalog,
      webhookFacing: true,
    });
    const keys = tools.map((tool) => tool.key);
    assert.ok(keys.includes("create_ticket"));
    assert.ok(keys.includes("search_ticket"));
  });

  it("D. company without ticketing: ticket tools not visible", () => {
    const tools = resolveAvailableEmployeeTools({
      enabledFeatureCodes: ["ai_employee", "customers"],
      catalogTools: catalog,
      webhookFacing: true,
    });
    const keys = tools.map((tool) => tool.key);
    assert.equal(keys.includes("create_ticket"), false);
    assert.equal(keys.includes("search_ticket"), false);
  });

  it("ticketing alone without ai_ticketing does not unlock tickets", () => {
    const entitled = resolveEntitledToolKeys(["ai_employee", "ticketing"]);
    assert.equal(entitled.has("create_ticket"), false);
  });

  it("without ai_employee no commercial tools are entitled", () => {
    const entitled = resolveEntitledToolKeys(["customers", "bookings", "ticketing", "ai_ticketing"]);
    assert.equal(entitled.size, 0);
  });

  it("E. existing allowed_tool_keys split preserves unavailable assignments", () => {
    const available = ["search_customer", "create_ticket"];
    const allowed = ["search_customer", "cancel_booking", "create_lead"];
    const split = splitAssignedToolKeys(allowed, available);
    assert.deepEqual(split.availableSelected, ["search_customer"]);
    assert.deepEqual(split.unavailableAssigned, ["cancel_booking", "create_lead"]);
  });

  it("F. Select All only selects available tools", () => {
    const available = ["search_customer", "create_ticket"];
    const next = selectAllAvailableToolKeys(["cancel_booking"], available);
    assert.deepEqual(next.sort(), ["cancel_booking", "create_ticket", "search_customer"].sort());
  });

  it("G. Clear All removes available selections and keeps unavailable history", () => {
    const available = ["search_customer", "create_ticket"];
    const next = clearAvailableToolKeys(
      ["search_customer", "create_ticket", "cancel_booking"],
      available,
    );
    assert.deepEqual(next, ["cancel_booking"]);
  });

  it("G2. Clear All becomes empty when only available tools were selected", () => {
    const available = ["search_customer", "create_ticket"];
    const next = clearAvailableToolKeys(["search_customer", "create_ticket"], available);
    assert.deepEqual(next, []);
  });

  it("H. webhook-stub tools never appear on webhook capability surface", () => {
    const tools = resolveAvailableEmployeeTools({
      enabledFeatureCodes: ["ai_employee", "bookings", "leads", "omnichannel"],
      catalogTools: catalog,
      webhookFacing: true,
    });
    const keys = new Set(tools.map((tool) => tool.key));
    for (const stub of WEBHOOK_STUB_TOOL_KEYS) {
      assert.equal(keys.has(stub), false, stub);
    }
    assert.equal(keys.has("check_in"), true);
    assert.equal(keys.has("check_out"), true);
    assert.equal(keys.has("create_lead"), true);
    assert.equal(keys.has("search_lead"), true);
    assert.equal(keys.has("escalate_to_human"), true);
    assert.equal(keys.has("queue_handoff"), true);
    assert.equal(keys.has("return_to_ai"), true);
    assert.ok(keys.has("create_booking"));
    assert.ok(keys.has("search_availability"));
    assert.ok(keys.has("search_bookings"));
    assert.ok(keys.has("reschedule_booking"));
    assert.ok(keys.has("cancel_booking"));
  });

  it("H2. dashboard surface can show reschedule when bookings entitled", () => {
    const tools = resolveAvailableEmployeeTools({
      enabledFeatureCodes: ["ai_employee", "bookings"],
      catalogTools: catalog,
      webhookFacing: false,
    });
    const keys = tools.map((tool) => tool.key);
    assert.ok(keys.includes("reschedule_booking"));
    assert.ok(keys.includes("cancel_booking"));
  });

  it("I. type defaults are intersected with available company capabilities", () => {
    const available = resolveAvailableEmployeeTools({
      enabledFeatureCodes: ["ai_employee", "customers", "ticketing", "ai_ticketing"],
      catalogTools: catalog,
      webhookFacing: true,
    }).map((tool) => tool.key);
    const selected = intersectToolKeysWithAvailable(
      PROMPT_TEMPLATE_DEFAULT_TOOL_KEYS.support,
      available,
    );
    assert.ok(selected.includes("search_customer"));
    assert.ok(selected.includes("create_ticket"));
    assert.equal(selected.includes("create_booking"), false);
  });

  it("J. unmapped tools like knowledge_lookup are never exposed", () => {
    const tools = resolveAvailableEmployeeTools({
      enabledFeatureCodes: ["ai_employee", "customers", "bookings", "ticketing", "ai_ticketing"],
      catalogTools: catalog,
      webhookFacing: false,
    });
    assert.equal(tools.some((tool) => tool.key === "knowledge_lookup"), false);
  });

  it("toggle never grants tools outside available set", () => {
    const available = ["search_customer"];
    const next = toggleAvailableToolKey(["search_customer"], available, "create_booking", true);
    assert.deepEqual(next, ["search_customer"]);
  });

  it("groups tools by business capability for wizard UX", () => {
    const tools = resolveAvailableEmployeeTools({
      enabledFeatureCodes: ["ai_employee", "customers", "bookings"],
      catalogTools: catalog,
      webhookFacing: true,
    });
    const groups = groupAvailableToolsByCapability(tools);
    assert.ok(groups.some((group) => group.group === "customers"));
    assert.ok(groups.some((group) => group.group === "bookings"));
    // Demo tools are entitled via bookings but grouped under sales in the wizard.
    assert.ok(groups.some((group) => group.group === "sales"));
    const salesKeys = groups.find((group) => group.group === "sales")?.tools.map((t) => t.key) ?? [];
    assert.ok(salesKeys.includes("create_demo_booking"));
  });

  it("Phase 2 reverse map: create_booking requires ai_employee + bookings", () => {
    assert.deepEqual(resolveRequiredFeatureCodesForTool("create_booking"), [
      "ai_employee",
      "bookings",
    ]);
  });

  it("Phase 2 reverse map: ticket tools require dual gate", () => {
    assert.deepEqual(resolveRequiredFeatureCodesForTool("create_ticket"), [
      "ai_employee",
      "ticketing",
      "ai_ticketing",
    ]);
  });

  it("Phase 2 reverse map: unmapped tool returns null", () => {
    assert.equal(resolveRequiredFeatureCodesForTool("knowledge_lookup"), null);
  });

  it("restaurant ordering tools require ai_employee + restaurants", () => {
    assert.deepEqual(resolveRequiredFeatureCodesForTool("restaurant_confirm_order"), [
      "ai_employee",
      "restaurants",
    ]);
    const without = resolveEntitledToolKeys(["ai_employee", "omnichannel"]);
    assert.equal(without.has("restaurant_browse_menu"), false);
    const withFeature = resolveEntitledToolKeys(["ai_employee", "restaurants"]);
    assert.equal(withFeature.has("restaurant_browse_menu"), true);
    assert.equal(withFeature.has("restaurant_confirm_order"), true);
    assert.equal(withFeature.has("restaurant_cancel_order"), true);
    assert.equal(withFeature.has("restaurant_search_menu"), true);
    assert.equal(withFeature.has("restaurant_collect_location"), true);
    assert.equal(withFeature.has("restaurant_read_customer_profile"), true);
    assert.equal(withFeature.has("restaurant_present_order_summary"), true);
    assert.equal(withFeature.has("restaurant_create_payment_link"), true);
    assert.equal(withFeature.has("restaurant_read_payment_status"), true);
    assert.equal(resolveRequiredFeatureCodesForTool("restaurant_get_order_status")?.[1], "restaurants");
  });

  it("legacy knowledge tools fold into knowledge_search", () => {
    assert.deepEqual(
      upgradeLegacyKnowledgeToolKeys(["faq", "search_customer", "knowledge_lookup", "knowledge_search"]),
      ["knowledge_search", "search_customer"],
    );
  });

  it("sales template defaults include product, quote, order, and demo tools", () => {
    const sales = PROMPT_TEMPLATE_DEFAULT_TOOL_KEYS.sales;
    for (const key of [
      "search_products",
      "get_product_details",
      "create_draft_quote",
      "request_send_quote",
      "preview_sales_order",
      "create_sales_order",
      "create_demo_booking",
      "qualify_lead",
    ]) {
      assert.ok(sales.includes(key), `sales template missing ${key}`);
    }
  });

  it("DEMO-like features unlock sales sell-journey tools including demos via opportunities", () => {
    const entitled = resolveEntitledToolKeys([
      "ai_employee",
      "customers",
      "leads",
      "opportunities",
      "omnichannel",
    ]);
    for (const key of [
      "search_products",
      "create_draft_quote",
      "create_sales_order",
      "create_demo_booking",
      "list_demo_types",
      "qualify_lead",
      "search_customer",
      "escalate_to_human",
    ]) {
      assert.ok(entitled.has(key), `expected entitled ${key}`);
    }
    // Bookings-only appointment tools stay off without bookings SKU.
    assert.equal(entitled.has("create_booking"), false);

    const available = resolveAvailableEmployeeTools({
      enabledFeatureCodes: ["ai_employee", "customers", "leads", "opportunities", "omnichannel"],
      catalogTools: [
        ...catalog,
        { key: "search_products", displayName: "Search Products", category: "products" },
        { key: "create_draft_quote", displayName: "Create Draft Quote", category: "sales" },
        { key: "create_sales_order", displayName: "Create Sales Order", category: "sales" },
      ],
      webhookFacing: true,
    }).map((tool) => tool.key);

    const selected = intersectToolKeysWithAvailable(PROMPT_TEMPLATE_DEFAULT_TOOL_KEYS.sales, available);
    assert.ok(selected.includes("search_products"));
    assert.ok(selected.includes("create_draft_quote"));
    assert.ok(selected.includes("create_demo_booking"));
    assert.ok(selected.includes("create_sales_order"));
    assert.equal(selected.includes("create_booking"), false);
  });

  it("sales demo tools satisfy commercial features with bookings OR opportunities", () => {
    for (const key of SALES_DEMO_TOOL_KEYS) {
      assert.equal(
        toolSatisfiesCommercialFeatures(key, new Set(["ai_employee", "bookings"])),
        true,
      );
      assert.equal(
        toolSatisfiesCommercialFeatures(key, new Set(["ai_employee", "opportunities"])),
        true,
      );
      assert.equal(toolSatisfiesCommercialFeatures(key, new Set(["ai_employee"])), false);
      assert.equal(
        toolSatisfiesCommercialFeatures(key, new Set(["ai_employee", "customers"])),
        false,
      );
    }
  });
});
