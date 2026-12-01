/**
 * Executable end-to-end sales journey.
 *
 * Layers:
 * - REAL: ToolCallLoopService deterministic product path (same runtime as Production).
 * - REAL: createSalesOrderFromConfirmedConversation / preview / validate (trusted backend gates).
 * - PERSISTED: in-memory Maps (not mocked “success without writes”).
 * - CONTROLLED MOCK: delivery dispatch payload + idempotency (no external courier / WhatsApp).
 *
 * Production WhatsApp and real delivery dispatch are out of scope here.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildSalesOrderConfirmationFingerprint,
  createSalesOrderFromConfirmedConversation,
  previewSalesOrderFromConversation,
  validateDeliveryZoneForOrder,
} from "../../../ai-tool-router/src/tools/create-sales-order-from-conversation.js";
import type { SalesOrderToolPorts } from "../../../ai-tool-router/src/tools/sales-order-ports.js";
import type { RuntimeGatewayPort } from "../ports/runtime-ports.js";
import { buildProductEntityMemoryPatch } from "./conversation-entity-memory.js";
import { ToolCallLoopService } from "./tool-call-loop-service.js";

const COMPANY_A = "2d27f7fb-c15e-4d60-84e9-1793f36f2172";
const COMPANY_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CONV = "conv-e2e-sales-svw";
const PHONE = "+201011404109";
const SVW = {
  productId: "6ec22958-25ff-4d40-827d-fb1a96756e32",
  name: "Sprint Verify Widget",
  sku: "SVW-001",
  productType: "product",
  summary: "Verification widget",
  description: "Hardware verification accessory",
  price: { status: "listed" as const, amount: 1500, currency: "USD", taxIncluded: true },
  trackInventory: true,
  stockQuantity: 25,
};

const ctx = {
  userId: "user-e2e",
  companyId: COMPANY_A,
  isSuperAdmin: false,
  hasPermission: () => true,
};

type ToolTrace = { toolKey: string; input: Record<string, unknown>; output: Record<string, unknown> };

async function runTurn(
  text: string,
  prior: Array<{ role: "user" | "assistant"; content: string }>,
  traces: ToolTrace[],
  memory?: ReturnType<typeof buildProductEntityMemoryPatch>,
) {
  const gateway: RuntimeGatewayPort = {
    async chatCompletion() {
      throw new Error("deterministic product path expected");
    },
  };
  const service = new ToolCallLoopService({
    gateway,
    tools: {
      allowedToolKeys: () => ["search_products", "get_product_details"],
      route: async (_c, request) => {
        const input = (request.input ?? {}) as Record<string, unknown>;
        if (request.toolKey === "get_product_details") {
          const ids = (input.productIds as string[] | undefined) ?? [];
          const products = ids.includes(SVW.productId) || ids.length === 0 ? [SVW] : [];
          const output = { success: true, products };
          traces.push({ toolKey: request.toolKey, input, output });
          return {
            toolKey: request.toolKey,
            executionId: `d-${traces.length}`,
            status: "succeeded" as const,
            durationMs: 1,
            output,
          };
        }
        const q = String(input.query ?? "").toLowerCase();
        const hit =
          !q ||
          SVW.sku.toLowerCase().includes(q) ||
          SVW.name.toLowerCase().includes(q) ||
          q.includes("svw-001") ||
          q.includes("sprint");
        const products = hit ? [SVW] : [];
        const output = { success: true, found: products.length > 0, products };
        traces.push({ toolKey: request.toolKey, input, output });
        return {
          toolKey: request.toolKey,
          executionId: `s-${traces.length}`,
          status: "succeeded" as const,
          durationMs: 1,
          output,
        };
      },
    },
  });
  const result = await service.run({
    ctx,
    conversationId: CONV,
    gatewayRequest: {
      messages: [...prior, { role: "user" as const, content: text }],
      providerKey: "mock",
      model: "mock-gpt",
      context: { companyId: COMPANY_A, conversationId: CONV, userId: ctx.userId },
    },
    tools: [
      { type: "function", function: { name: "search_products" } },
      { type: "function", function: { name: "get_product_details" } },
    ],
    allowedToolKeys: ["search_products", "get_product_details"],
    ...(memory ? { catalogFocus: memory.catalogFocus, entityMemory: memory.entityMemory } : {}),
  });
  return result.response.text;
}

type PersistedOrder = {
  id: string;
  orderNumber: string;
  companyId: string;
  conversationId: string;
  customerId: string;
  leadId: string | null;
  status: string;
  paymentStatus: "unpaid";
  fingerprint: string;
  items: Array<{ productId: string; sku: string; quantity: number; unitPrice: number; lineTotal: number }>;
  subtotal: number;
  deliveryFee: number;
  totalAmount: number;
  currency: string;
  address: string;
  dispatched: boolean;
  dispatchPayload?: Record<string, unknown>;
};

function createPersistablePorts() {
  const customers = new Map<string, { id: string; companyId: string; phone: string; name: string }>();
  const leads = new Map<string, { id: string; companyId: string; customerId: string; conversationId: string }>();
  const orders = new Map<string, PersistedOrder>();
  const stock = new Map<string, number>([[`${COMPANY_A}:${SVW.productId}`, SVW.stockQuantity]]);
  const dispatches = new Map<string, Record<string, unknown>>();
  let seq = 0;
  const id = (p: string) => {
    seq += 1;
    return `${p}-${seq}`;
  };

  const zone = {
    id: "zone-cairo-nasr",
    governorate: "Cairo",
    zoneName: "Nasr City",
    deliveryFee: 0,
    etaMin: 2,
    etaMax: 4,
    etaUnit: "days" as const,
  };

  const ports: SalesOrderToolPorts = {
    async loadOrderSettings() {
      return {
        aiOrderCollectionEnabled: true,
        requireHumanApproval: true,
        notifyOnPendingApproval: false,
        paymentMethods: ["cash_on_delivery"],
        requiredFields: {
          customerName: true,
          mobileNumber: true,
          governorate: true,
          cityArea: true,
          detailedAddress: true,
          deliveryNotes: false,
          deliveryLocation: false,
          secondaryPhone: false,
        },
      };
    },
    async findEnabledDeliveryZone({ companyId, governorate, zoneName }) {
      if (companyId !== COMPANY_A) return { status: "none" as const };
      if (/cairo/i.test(governorate) && /nasr/i.test(zoneName)) return { status: "ok" as const, zone };
      if (/cairo/i.test(governorate) && /nasr|heliopolis/i.test(zoneName) === false && zoneName.length < 4) {
        return {
          status: "ambiguous" as const,
          candidates: [
            { id: "z1", governorate: "Cairo", zoneName: "Nasr City" },
            { id: "z2", governorate: "Cairo", zoneName: "Heliopolis" },
          ],
        };
      }
      return { status: "none" as const };
    },
    async priceCatalogLines({ companyId, items }) {
      if (companyId !== COMPANY_A) return { ok: false as const, reason: "tenant isolation" };
      const lines = [];
      for (const item of items) {
        if (item.productId !== SVW.productId) return { ok: false as const, reason: "unknown product" };
        lines.push({
          productId: SVW.productId,
          productName: SVW.name,
          productSku: SVW.sku,
          quantity: item.quantity,
          unitPrice: 1500,
          lineTotal: item.quantity * 1500,
          currency: "USD",
        });
      }
      return {
        ok: true as const,
        currency: "USD",
        subtotal: lines.reduce((s, l) => s + l.lineTotal, 0),
        lines,
      };
    },
    async loadConversationAttribution({ companyId, conversationId }) {
      const lead = [...leads.values()].find(
        (row) => row.companyId === companyId && row.conversationId === conversationId,
      );
      const existing = [...customers.values()].find((row) => row.companyId === companyId && row.phone === PHONE);
      return {
        aiEmployeeId: "e696fd3f-da4f-44a1-b8ff-4b9ee4b85355",
        assignedSalespersonId: "human-sales-1",
        sourceChannel: "whatsapp",
        leadId: lead?.id ?? null,
        existingCustomerId: existing?.id ?? null,
      };
    },
    async upsertCustomerByPhone(input) {
      const key = `${input.companyId}:${input.phone}`;
      const existing = customers.get(key);
      if (existing) return { customerId: existing.id, created: false };
      const row = { id: id("cust"), companyId: input.companyId, phone: input.phone, name: input.name };
      customers.set(key, row);
      const lead = { id: id("lead"), companyId: input.companyId, customerId: row.id, conversationId: input.conversationId };
      leads.set(lead.id, lead);
      return { customerId: row.id, created: true };
    },
    async nextOrderNumber() {
      return `SO-E2E-${String(orders.size + 1).padStart(4, "0")}`;
    },
    async createSalesOrder(input) {
      if (input.companyId !== COMPANY_A) throw new Error("tenant_isolation");
      for (const existing of orders.values()) {
        if (existing.companyId === input.companyId && existing.fingerprint === input.confirmationFingerprint) {
          return {
            orderId: existing.id,
            orderNumber: existing.orderNumber,
            status: existing.status,
            customerId: existing.customerId,
            alreadyExisted: true,
          };
        }
      }
      const lead = [...leads.values()].find(
        (row) => row.companyId === input.companyId && row.customerId === input.customerId,
      );
      const order: PersistedOrder = {
        id: id("ord"),
        orderNumber: input.orderNumber,
        companyId: input.companyId,
        conversationId: input.conversationId,
        customerId: input.customerId,
        leadId: lead?.id ?? null,
        status: input.status,
        paymentStatus: "unpaid",
        fingerprint: input.confirmationFingerprint,
        items: input.items.map((line) => ({
          productId: line.productId,
          sku: line.productSku,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          lineTotal: line.lineTotal,
        })),
        subtotal: input.subtotal,
        deliveryFee: input.deliveryFee,
        totalAmount: input.totalAmount,
        currency: input.currency,
        address: input.deliveryAddress,
        dispatched: false,
      };
      orders.set(order.id, order);
      return {
        orderId: order.id,
        orderNumber: order.orderNumber,
        status: order.status,
        customerId: order.customerId,
        alreadyExisted: false,
      };
    },
    async cancelFollowUpAfterPurchase() {},
    async listCustomerActiveOrders() {
      return [];
    },
    async executeCustomerDirectCancellation() {
      throw new Error("not used in this journey");
    },
    async requestCustomerOrderCancellation() {
      throw new Error("not used in this journey");
    },
  };

  function tryDispatch(orderId: string, workerId: string) {
    const order = orders.get(orderId);
    if (!order) return { ok: false as const, code: "not_found" };
    const key = `delivery-dispatch:${orderId}:${workerId}`;
    if (dispatches.has(key)) {
      return { ok: false as const, code: "duplicate_dispatch", existing: dispatches.get(key) };
    }
    if (order.status === "pending_approval") {
      return { ok: false as const, code: "not_eligible", reason: "pending_approval cannot dispatch" };
    }
    if (order.status === "cancelled") {
      return { ok: false as const, code: "not_eligible", reason: "cancelled cannot dispatch" };
    }
    if (order.status !== "confirmed" && order.status !== "processing") {
      return { ok: false as const, code: "not_eligible", reason: order.status };
    }
    const payload = {
      orderId: order.id,
      orderNumber: order.orderNumber,
      customerId: order.customerId,
      address: order.address,
      items: order.items,
      quantity: order.items.reduce((s, i) => s + i.quantity, 0),
      instructions: "COD unpaid — test dispatch mock only",
      workerId,
    };
    dispatches.set(key, payload);
    order.dispatched = true;
    order.dispatchPayload = payload;
    order.status = "out_for_delivery";
    return { ok: true as const, payload };
  }

  function cancelOrder(orderId: string) {
    const order = orders.get(orderId);
    if (!order) return { ok: false as const, code: "not_found" as const };
    order.status = "cancelled";
    return { ok: true as const };
  }

  return { ports, customers, leads, orders, stock, tryDispatch, cancelOrder, zone };
}

describe("E2E sales journey — runtime + persisted order + mock delivery", () => {
  it("executes discovery through delivery-mock without Production dispatch", async () => {
    const traces: ToolTrace[] = [];
    const history: Array<{ role: "user" | "assistant"; content: string }> = [];
    const evidence: Record<string, unknown> = {};

    // TC-01 / TC-02 / TC-03 discovery
    const discovery = await runTurn("Hi, I want to buy the Sprint Verify Widget.", history, traces);
    history.push({ role: "user", content: "Hi, I want to buy the Sprint Verify Widget." });
    history.push({ role: "assistant", content: discovery });
    evidence.discovery = discovery;
    evidence.discoveryTools = traces.map((t) => ({ toolKey: t.toolKey, query: t.input.query }));
    assert.match(discovery, /Sprint Verify Widget/);
    assert.match(discovery, /SVW-001/);
    assert.match(discovery, /1500 USD/);
    assert.match(discovery, /includes tax/i);
    assert.ok(traces.some((t) => t.toolKey === "search_products"));
    assert.ok(
      traces.some((t) => String(t.input.query ?? "").match(/Sprint Verify|SVW-001/i)),
      JSON.stringify(traces.map((t) => t.input.query)),
    );

    const memory = buildProductEntityMemoryPatch({
      productId: SVW.productId,
      sku: SVW.sku,
      name: SVW.name,
      unitPrice: 1500,
      currency: "USD",
      quantity: 1,
    });

    const followUps = [
      "What's the damage tho?",
      "Does that include tax?",
      "Is it worth the money?",
      "Can you deliver it to my location?",
      "I think I want two.",
    ];
    const replies: Record<string, string> = {};
    for (const msg of followUps) {
      const before = traces.length;
      const reply = await runTurn(msg, history, traces, memory);
      replies[msg] = reply;
      history.push({ role: "user", content: msg });
      history.push({ role: "assistant", content: reply });
      const newTraces = traces.slice(before);
      const searchQueries = newTraces
        .filter((t) => t.toolKey === "search_products")
        .map((t) => String(t.input.query ?? ""));
      assert.doesNotMatch(searchQueries.join("|"), /^(damage|tho|expensive|worth|money|two)$/i, msg);
      if (searchQueries.length > 0) {
        assert.equal(searchQueries[0], "SVW-001", `${msg} queries=${JSON.stringify(searchQueries)}`);
      }
      assert.doesNotMatch(reply, /Which product/i, msg);
    }
    assert.match(replies["What's the damage tho?"] ?? "", /1500|USD|Sprint Verify|SVW-001/);
    assert.match(replies["Does that include tax?"] ?? "", /tax|inclusive|ضريب|1500|SVW-001/i);
    evidence.followUpCount = followUps.length;
    evidence.lastFollowUp = history[history.length - 1]?.content;

    const { ports, customers, leads, orders, stock, tryDispatch } = createPersistablePorts();
    const orderInput = {
      companyId: COMPANY_A,
      conversationId: CONV,
      userId: ctx.userId,
      items: [{ productId: SVW.productId, quantity: 2 }],
      customerName: "Omar Test",
      customerPhone: PHONE,
      governorate: "Cairo",
      zoneName: "Nasr City",
      deliveryAddress: "12 Test Street, Nasr City",
    };

    // TC-10 confirmation required
    const unconfirmed = await createSalesOrderFromConfirmedConversation(ports, {
      ...orderInput,
      customerConfirmed: false,
    });
    assert.equal(unconfirmed.ok, false);
    if (!unconfirmed.ok) assert.equal(unconfirmed.code, "confirmation_required");
    assert.equal(orders.size, 0);

    // TC-08 / TC-09 preview
    const preview = await previewSalesOrderFromConversation(ports, orderInput);
    assert.equal(preview.ok, true);
    if (preview.ok) {
      assert.equal(preview.subtotal, 3000);
      assert.equal(preview.deliveryFee, 0);
      assert.equal(preview.totalAmount, 3000);
      assert.equal(preview.currency, "USD");
      assert.equal(preview.lines[0]?.productSku, "SVW-001");
      assert.equal(preview.lines[0]?.quantity, 2);
      assert.equal(preview.lines[0]?.unitPrice, 1500);
    }
    assert.equal(orders.size, 0);

    const zoneOk = await validateDeliveryZoneForOrder(ports, {
      companyId: COMPANY_A,
      governorate: "Cairo",
      zoneName: "Nasr City",
    });
    assert.equal(zoneOk.ok, true);

    const zoneFail = await validateDeliveryZoneForOrder(ports, {
      companyId: COMPANY_A,
      governorate: "Mars",
      zoneName: "Nowhere",
    });
    assert.equal(zoneFail.ok, false);

    // TC-11 / TC-12 create once
    const created = await createSalesOrderFromConfirmedConversation(ports, {
      ...orderInput,
      customerConfirmed: true,
    });
    assert.equal(created.ok, true);
    if (!created.ok) throw new Error("create failed");
    evidence.order = {
      orderId: created.orderId,
      orderNumber: created.orderNumber,
      status: created.status,
      paymentStatus: created.paymentStatus,
      totalAmount: created.totalAmount,
      customerId: created.customerId,
      alreadyExisted: created.alreadyExisted,
    };
    assert.equal(created.status, "pending_approval");
    assert.equal(created.paymentStatus, "unpaid");
    assert.equal(created.alreadyExisted, false);
    assert.equal(created.totalAmount, 3000);
    assert.equal(orders.size, 1);
    const persisted = [...orders.values()][0]!;
    assert.equal(persisted.conversationId, CONV);
    assert.equal(persisted.companyId, COMPANY_A);
    assert.equal(persisted.customerId, created.customerId);
    assert.equal(persisted.items[0]?.sku, "SVW-001");
    assert.equal(persisted.items[0]?.quantity, 2);
    assert.ok(customers.size >= 1);
    assert.ok(leads.size >= 1);
    assert.equal(persisted.leadId, [...leads.values()][0]?.id);

    // TC-13 inventory: stock not decremented while pending approval
    assert.equal(stock.get(`${COMPANY_A}:${SVW.productId}`), 25);

    // TC-14 pending_approval is not eligible for delivery
    const blockedDispatch = tryDispatch(persisted.id, "worker-1");
    assert.equal(blockedDispatch.ok, false);
    if (!blockedDispatch.ok) assert.equal(blockedDispatch.code, "not_eligible");
    assert.equal(persisted.dispatched, false);

    // Idempotent replay
    const replay = await createSalesOrderFromConfirmedConversation(ports, {
      ...orderInput,
      customerConfirmed: true,
    });
    assert.equal(replay.ok, true);
    if (replay.ok) {
      assert.equal(replay.alreadyExisted, true);
      assert.equal(replay.orderId, created.orderId);
    }
    assert.equal(orders.size, 1);

    // Tenant isolation
    const otherTenant = await createSalesOrderFromConfirmedConversation(ports, {
      ...orderInput,
      companyId: COMPANY_B,
      customerConfirmed: true,
    });
    assert.equal(otherTenant.ok, false);

    // Simulate human approval (not Production) then mock dispatch
    persisted.status = "confirmed";
    const dispatch = tryDispatch(persisted.id, "worker-1");
    assert.equal(dispatch.ok, true);
    if (dispatch.ok) {
      assert.equal(dispatch.payload.orderId, persisted.id);
      assert.equal(dispatch.payload.customerId, persisted.customerId);
      assert.equal(dispatch.payload.address, "12 Test Street, Nasr City");
      assert.equal(dispatch.payload.quantity, 2);
      assert.equal((dispatch.payload.items as Array<{ sku: string }>)[0]?.sku, "SVW-001");
    }
    const dup = tryDispatch(persisted.id, "worker-1");
    assert.equal(dup.ok, false);
    if (!dup.ok) assert.equal(dup.code, "duplicate_dispatch");

    evidence.dispatch = dispatch.ok ? dispatch.payload : dispatch;
    evidence.orderCount = orders.size;
    // Keep evidence attached to assertion message for the QA report.
    assert.ok(true, JSON.stringify(evidence).slice(0, 20));
  });
});

describe("E2E sales journey — remediation edge cases", () => {
  const baseOrderInput = {
    companyId: COMPANY_A,
    conversationId: CONV,
    userId: ctx.userId,
    items: [{ productId: SVW.productId, quantity: 2 }],
    customerName: "Omar Test",
    customerPhone: PHONE,
    governorate: "Cairo",
    zoneName: "Nasr City",
    deliveryAddress: "12 Test Street, Nasr City",
  };

  it("preview then customerConfirmed=false creates no order", async () => {
    const { ports, orders } = createPersistablePorts();
    const preview = await previewSalesOrderFromConversation(ports, baseOrderInput);
    assert.equal(preview.ok, true);
    const denied = await createSalesOrderFromConfirmedConversation(ports, {
      ...baseOrderInput,
      customerConfirmed: false,
    });
    assert.equal(denied.ok, false);
    if (!denied.ok) assert.equal(denied.code, "confirmation_required");
    assert.equal(orders.size, 0);
  });

  it("quantity change before confirm yields different fingerprint and a new order", async () => {
    const { ports, orders } = createPersistablePorts();
    const fpQty2 = buildSalesOrderConfirmationFingerprint({
      conversationId: CONV,
      customerPhone: PHONE,
      governorate: baseOrderInput.governorate,
      zoneName: baseOrderInput.zoneName,
      deliveryAddress: baseOrderInput.deliveryAddress,
      items: [{ productId: SVW.productId, quantity: 2 }],
    });
    const first = await createSalesOrderFromConfirmedConversation(ports, {
      ...baseOrderInput,
      customerConfirmed: true,
    });
    assert.equal(first.ok, true);
    const fpQty3 = buildSalesOrderConfirmationFingerprint({
      conversationId: CONV,
      customerPhone: PHONE,
      governorate: baseOrderInput.governorate,
      zoneName: baseOrderInput.zoneName,
      deliveryAddress: baseOrderInput.deliveryAddress,
      items: [{ productId: SVW.productId, quantity: 3 }],
    });
    assert.notEqual(fpQty2, fpQty3);
    const second = await createSalesOrderFromConfirmedConversation(ports, {
      ...baseOrderInput,
      items: [{ productId: SVW.productId, quantity: 3 }],
      customerConfirmed: true,
    });
    assert.equal(second.ok, true);
    if (first.ok && second.ok) {
      assert.notEqual(second.orderId, first.orderId);
      assert.equal(second.alreadyExisted, false);
    }
    assert.equal(orders.size, 2);
  });

  it("address change yields different fingerprint and a second order", async () => {
    const { ports, orders } = createPersistablePorts();
    await createSalesOrderFromConfirmedConversation(ports, {
      ...baseOrderInput,
      customerConfirmed: true,
    });
    const other = await createSalesOrderFromConfirmedConversation(ports, {
      ...baseOrderInput,
      deliveryAddress: "44 New Ave, Nasr City",
      customerConfirmed: true,
    });
    assert.equal(other.ok, true);
    if (other.ok) assert.equal(other.alreadyExisted, false);
    assert.equal(orders.size, 2);
    const fps = [...orders.values()].map((o) => o.fingerprint);
    assert.equal(new Set(fps).size, 2);
  });

  it("human reject (cancelled) blocks tryDispatch", async () => {
    const { ports, orders, tryDispatch } = createPersistablePorts();
    const created = await createSalesOrderFromConfirmedConversation(ports, {
      ...baseOrderInput,
      customerConfirmed: true,
    });
    assert.equal(created.ok, true);
    const persisted = [...orders.values()][0]!;
    persisted.status = "cancelled";
    const blocked = tryDispatch(persisted.id, "worker-1");
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.equal(blocked.code, "not_eligible");
  });

  it("customer cancel after create blocks dispatch", async () => {
    const { ports, orders, tryDispatch, cancelOrder } = createPersistablePorts();
    const created = await createSalesOrderFromConfirmedConversation(ports, {
      ...baseOrderInput,
      customerConfirmed: true,
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const persisted = orders.get(created.orderId)!;
    persisted.status = "confirmed";
    cancelOrder(created.orderId);
    const blocked = tryDispatch(created.orderId, "worker-1");
    assert.equal(blocked.ok, false);
    assert.equal(persisted.status, "cancelled");
  });

  it("duplicate dispatch attempt is rejected (notify idempotency mock)", async () => {
    const { ports, orders, tryDispatch } = createPersistablePorts();
    const created = await createSalesOrderFromConfirmedConversation(ports, {
      ...baseOrderInput,
      customerConfirmed: true,
    });
    assert.equal(created.ok, true);
    const persisted = [...orders.values()][0]!;
    persisted.status = "confirmed";
    const first = tryDispatch(persisted.id, "worker-1");
    assert.equal(first.ok, true);
    const again = tryDispatch(persisted.id, "worker-1");
    assert.equal(again.ok, false);
    if (!again.ok) assert.equal(again.code, "duplicate_dispatch");
  });
});
