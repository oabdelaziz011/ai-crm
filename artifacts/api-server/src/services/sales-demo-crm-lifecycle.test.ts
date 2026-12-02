import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  advanceLeadToDemoScheduled,
  completeSalesDemo,
  completeSalesDemoAsProposalSent,
  demoBookingShouldSyncCrm,
  syncSalesDemoBookingCancelledToCrm,
  syncSalesDemoBookingToCrm,
} from "./sales-demo-crm-lifecycle.js";
import type { LeadPlatformServices, LeadRecord, LeadServiceContext } from "@workspace/lead-platform";
import type { SupabaseClient } from "@supabase/supabase-js";

function lead(overrides: Partial<LeadRecord> & Pick<LeadRecord, "id" | "lifecycleStatus" | "pipelineId">): LeadRecord {
  return {
    companyId: "co-1",
    stageId: "stage-current",
    title: "Lead",
    contactName: "A",
    email: null,
    phone: null,
    sourceId: null,
    assignedUserId: null,
    customerId: "cust-1",
    conversationId: null,
    score: 0,
    temperature: "warm",
    priority: "normal",
    expectedValue: null,
    currency: "USD",
    expectedCloseDate: null,
    isQualified: true,
    qualifiedAt: null,
    convertedAt: null,
    lostReason: null,
    notes: null,
    tags: [],
    metadata: {},
    createdBy: null,
    updatedBy: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    deletedAt: null,
    ...overrides,
  } as LeadRecord;
}

function ctx(): LeadServiceContext {
  return {
    userId: "user-1",
    companyId: "co-1",
    isSuperAdmin: true,
    hasPermission: () => true,
  };
}

describe("sales-demo-crm-lifecycle", () => {
  it("advances qualified → demo_scheduled via changeLeadStage", async () => {
    const stageCalls: string[] = [];
    const platform = {
      queries: {
        async listStages() {
          return {
            stages: [
              { id: "s-demo", lifecycleStatus: "demo_scheduled", pipelineId: "p1" },
              { id: "s-prop", lifecycleStatus: "proposal_sent", pipelineId: "p1" },
              { id: "s-contact", lifecycleStatus: "contacted", pipelineId: "p1" },
            ],
          };
        },
        async getLead() {
          return { lead: lead({ id: "lead-1", lifecycleStatus: "qualified", pipelineId: "p1" }) };
        },
      },
      commands: {
        async changeLeadStage(_c: LeadServiceContext, input: { stageId: string }) {
          stageCalls.push(input.stageId);
          const status =
            input.stageId === "s-demo"
              ? "demo_scheduled"
              : input.stageId === "s-contact"
                ? "contacted"
                : "proposal_sent";
          return {
            lead: lead({
              id: "lead-1",
              lifecycleStatus: status as LeadRecord["lifecycleStatus"],
              pipelineId: "p1",
              stageId: input.stageId,
            }),
          };
        },
      },
    } as unknown as LeadPlatformServices;

    const result = await advanceLeadToDemoScheduled(platform, ctx(), {
      id: "lead-1",
      lifecycleStatus: "qualified",
      pipelineId: "p1",
    });
    assert.equal(result.already, false);
    assert.equal(result.lead.lifecycleStatus, "demo_scheduled");
    assert.deepEqual(stageCalls, ["s-demo"]);
  });

  it("hops new → contacted → demo_scheduled when direct jump is forbidden", async () => {
    const stageCalls: string[] = [];
    const platform = {
      queries: {
        async listStages() {
          return {
            stages: [
              { id: "s-demo", lifecycleStatus: "demo_scheduled", pipelineId: "p1" },
              { id: "s-contact", lifecycleStatus: "contacted", pipelineId: "p1" },
            ],
          };
        },
      },
      commands: {
        async changeLeadStage(_c: LeadServiceContext, input: { stageId: string }) {
          stageCalls.push(input.stageId);
          return {
            lead: lead({
              id: "lead-1",
              lifecycleStatus: (input.stageId === "s-demo" ? "demo_scheduled" : "contacted") as LeadRecord["lifecycleStatus"],
              pipelineId: "p1",
              stageId: input.stageId,
            }),
          };
        },
      },
    } as unknown as LeadPlatformServices;

    const result = await advanceLeadToDemoScheduled(platform, ctx(), {
      id: "lead-1",
      lifecycleStatus: "new",
      pipelineId: "p1",
    });
    assert.equal(result.hoppedViaContacted, true);
    assert.deepEqual(stageCalls, ["s-contact", "s-demo"]);
    assert.equal(result.lead.lifecycleStatus, "demo_scheduled");
  });

  it("completeSalesDemo requires demo_scheduled then advances to demo_completed", async () => {
    const platform = {
      queries: {
        async getLead() {
          return {
            lead: lead({ id: "lead-1", lifecycleStatus: "demo_scheduled", pipelineId: "p1" }),
          };
        },
        async listStages() {
          return {
            stages: [{ id: "s-done", lifecycleStatus: "demo_completed", pipelineId: "p1" }],
          };
        },
      },
      commands: {
        async changeLeadStage() {
          return {
            lead: lead({
              id: "lead-1",
              lifecycleStatus: "demo_completed",
              pipelineId: "p1",
              stageId: "s-done",
            }),
          };
        },
      },
    } as unknown as LeadPlatformServices;

    const { lead: next } = await completeSalesDemo(platform, ctx(), {
      companyId: "co-1",
      leadId: "lead-1",
    });
    assert.equal(next.lifecycleStatus, "demo_completed");
  });

  it("completeSalesDemo rejects booking-only / non-demo stages", async () => {
    const platform = {
      queries: {
        async getLead() {
          return { lead: lead({ id: "lead-1", lifecycleStatus: "qualified", pipelineId: "p1" }) };
        },
      },
      commands: {},
    } as unknown as LeadPlatformServices;

    await assert.rejects(
      () =>
        completeSalesDemo(platform, ctx(), {
          companyId: "co-1",
          leadId: "lead-1",
        }),
      /demo_scheduled/,
    );
  });

  it("deprecated completeSalesDemoAsProposalSent delegates to demo_completed", async () => {
    const platform = {
      queries: {
        async getLead() {
          return {
            lead: lead({ id: "lead-1", lifecycleStatus: "demo_scheduled", pipelineId: "p1" }),
          };
        },
        async listStages() {
          return {
            stages: [{ id: "s-done", lifecycleStatus: "demo_completed", pipelineId: "p1" }],
          };
        },
      },
      commands: {
        async changeLeadStage() {
          return {
            lead: lead({
              id: "lead-1",
              lifecycleStatus: "demo_completed",
              pipelineId: "p1",
              stageId: "s-done",
            }),
          };
        },
      },
    } as unknown as LeadPlatformServices;

    const { lead: next } = await completeSalesDemoAsProposalSent(platform, ctx(), {
      companyId: "co-1",
      leadId: "lead-1",
    });
    assert.equal(next.lifecycleStatus, "demo_completed");
  });

  it("cancel sync reverts demo_scheduled → contacted and never completes", async () => {
    const stageCalls: string[] = [];
    const platform = {
      queries: {
        async getLead() {
          return {
            lead: lead({ id: "lead-1", lifecycleStatus: "demo_scheduled", pipelineId: "p1" }),
          };
        },
        async listStages() {
          return {
            stages: [
              { id: "s-contact", lifecycleStatus: "contacted", pipelineId: "p1" },
              { id: "s-demo", lifecycleStatus: "demo_scheduled", pipelineId: "p1" },
            ],
          };
        },
      },
      commands: {
        async changeLeadStage(_c: LeadServiceContext, input: { stageId: string }) {
          stageCalls.push(input.stageId);
          return {
            lead: lead({
              id: "lead-1",
              lifecycleStatus: "contacted",
              pipelineId: "p1",
              stageId: input.stageId,
            }),
          };
        },
      },
    } as unknown as LeadPlatformServices;

    const client = {
      from(table: string) {
        if (table === "scheduling_bookings") {
          return {
            select() {
              return {
                eq() {
                  return {
                    eq() {
                      return {
                        is() {
                          return {
                            async maybeSingle() {
                              return {
                                data: {
                                  id: "bk-1",
                                  customer_id: "cust-1",
                                  lead_id: "lead-1",
                                  service_id: "svc-demo",
                                },
                                error: null,
                              };
                            },
                          };
                        },
                      };
                    },
                  };
                },
              };
            },
          };
        }
        if (table === "scheduling_services") {
          return {
            select() {
              return {
                eq() {
                  return {
                    eq() {
                      return {
                        async maybeSingle() {
                          return { data: { service_kind: "sales_demo" }, error: null };
                        },
                      };
                    },
                  };
                },
              };
            },
          };
        }
        if (table === "product_demo_bookings") {
          return {
            select() {
              return {
                eq() {
                  return {
                    eq() {
                      return {
                        is() {
                          return {
                            async maybeSingle() {
                              return { data: null, error: null };
                            },
                          };
                        },
                      };
                    },
                  };
                },
              };
            },
          };
        }
        throw new Error(`unexpected table ${table}`);
      },
    } as unknown as SupabaseClient;

    const result = await syncSalesDemoBookingCancelledToCrm(
      client,
      { companyId: "co-1", userId: "user-1", bookingId: "bk-1" },
      () => platform,
    );
    assert.equal(result.ok, true);
    assert.equal(result.lifecycleStatus, "contacted");
    assert.deepEqual(stageCalls, ["s-contact"]);
    assert.notEqual(result.lifecycleStatus, "proposal_sent");
  });

  it("book/cancel/reschedule paths never invoke completeSalesDemo", async () => {
    // Regression guard: completion is helper-only and must not be wired into booking lifecycle.
    const source = await import("node:fs").then((fs) =>
      fs.readFileSync(new URL("./sales-demo-crm-lifecycle.ts", import.meta.url), "utf8"),
    );
    assert.equal(source.includes("syncSalesDemoBookingToCrm"), true);
    assert.equal(source.includes("syncSalesDemoBookingCancelledToCrm"), true);
    assert.equal(source.includes("syncSalesDemoBookingRescheduledToCrm"), true);
    const syncSection = source.slice(source.indexOf("export async function syncSalesDemoBookingToCrm"));
    assert.equal(/\bcompleteSalesDemo\s*\(/.test(syncSection), false);
    assert.equal(/changeToLifecycle\([^)]*proposal_sent/.test(syncSection), false);
    assert.equal(/changeToLifecycle\([^)]*demo_completed/.test(syncSection), false);
  });

  it("cancel sync no-ops for operational bookings", async () => {
    const platform = {
      queries: {},
      commands: {
        async changeLeadStage() {
          throw new Error("must not change stage for operational cancel");
        },
      },
    } as unknown as LeadPlatformServices;

    const client = {
      from(table: string) {
        if (table === "scheduling_bookings") {
          return {
            select() {
              return {
                eq() {
                  return {
                    eq() {
                      return {
                        is() {
                          return {
                            async maybeSingle() {
                              return {
                                data: {
                                  id: "bk-op",
                                  customer_id: "cust-1",
                                  lead_id: "lead-1",
                                  service_id: "svc-op",
                                },
                                error: null,
                              };
                            },
                          };
                        },
                      };
                    },
                  };
                },
              };
            },
          };
        }
        if (table === "scheduling_services") {
          return {
            select() {
              return {
                eq() {
                  return {
                    eq() {
                      return {
                        async maybeSingle() {
                          return { data: { service_kind: "operational" }, error: null };
                        },
                      };
                    },
                  };
                },
              };
            },
          };
        }
        if (table === "product_demo_bookings") {
          return {
            select() {
              return {
                eq() {
                  return {
                    eq() {
                      return {
                        is() {
                          return {
                            async maybeSingle() {
                              return { data: null, error: null };
                            },
                          };
                        },
                      };
                    },
                  };
                },
              };
            },
          };
        }
        throw new Error(`unexpected table ${table}`);
      },
    } as unknown as SupabaseClient;

    const result = await syncSalesDemoBookingCancelledToCrm(
      client,
      { companyId: "co-1", userId: "user-1", bookingId: "bk-op" },
      () => platform,
    );
    assert.equal(result.ok, true);
    assert.equal(result.reason, "not_sales_demo");
  });
});

/** Chainable fake: every filter returns the builder; awaiting / maybeSingle yields table rows. */
function fakeCrmClient(tables: Record<string, unknown[]>) {
  const updates: Array<{ table: string; payload: Record<string, unknown> }> = [];
  const inserts: string[] = [];
  const eqCalls: Array<{ table: string; column: string; value: unknown }> = [];
  const client = {
    from(table: string) {
      const rows = tables[table] ?? [];
      const builder: unknown = new Proxy(
        {},
        {
          get(_target, prop) {
            if (prop === "then") {
              return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
                Promise.resolve({ data: rows, error: null }).then(resolve, reject);
            }
            if (prop === "maybeSingle" || prop === "single") {
              return async () => ({ data: rows[0] ?? null, error: null });
            }
            if (prop === "update") {
              return (payload: Record<string, unknown>) => {
                updates.push({ table, payload });
                return builder;
              };
            }
            if (prop === "insert" || prop === "upsert") {
              return () => {
                inserts.push(table);
                return builder;
              };
            }
            if (prop === "eq") {
              return (column: string, value: unknown) => {
                eqCalls.push({ table, column, value });
                return builder;
              };
            }
            return () => builder;
          },
        },
      );
      return builder;
    },
  } as unknown as SupabaseClient;
  return { client, updates, inserts, eqCalls };
}

function stagePlatform(options: { current: LeadRecord["lifecycleStatus"]; stageCalls: string[] }) {
  return {
    queries: {
      async listStages() {
        return {
          stages: [
            { id: "s-demo", lifecycleStatus: "demo_scheduled", pipelineId: "p1" },
            { id: "s-contact", lifecycleStatus: "contacted", pipelineId: "p1" },
          ],
        };
      },
      async getLead() {
        return {
          lead: lead({
            id: "lead-9",
            lifecycleStatus: options.current,
            pipelineId: "p1",
            customerId: null,
          }),
        };
      },
    },
    commands: {
      async changeLeadStage(_c: LeadServiceContext, input: { stageId: string }) {
        options.stageCalls.push(input.stageId);
        return {
          lead: lead({
            id: "lead-9",
            lifecycleStatus: (input.stageId === "s-demo"
              ? "demo_scheduled"
              : "contacted") as LeadRecord["lifecycleStatus"],
            pipelineId: "p1",
            customerId: null,
          }),
        };
      },
    },
  } as unknown as LeadPlatformServices;
}

describe("sales-demo-crm-lifecycle lead-only demos (Phase 3)", () => {
  it("demoBookingShouldSyncCrm allows a lead without a customer, but never neither", () => {
    assert.equal(
      demoBookingShouldSyncCrm({ success: true, bookingId: "bk-1", customerId: null, leadId: "lead-9" }),
      true,
    );
    assert.equal(
      demoBookingShouldSyncCrm({ success: true, bookingId: "bk-1", customerId: "cust-1" }),
      true,
    );
    assert.equal(demoBookingShouldSyncCrm({ success: true, bookingId: "bk-1" }), false);
    assert.equal(
      demoBookingShouldSyncCrm({ success: true, bookingId: "bk-1", customerId: " ", leadId: "" }),
      false,
    );
    assert.equal(
      demoBookingShouldSyncCrm({ success: false, bookingId: "bk-1", leadId: "lead-9" }),
      false,
    );
    assert.equal(
      demoBookingShouldSyncCrm({ success: true, bookingId: null, leadId: "lead-9" }),
      false,
    );
  });

  it("sync advances a lead-only booking's lead to demo_scheduled without a customer", async () => {
    const stageCalls: string[] = [];
    const { client, updates, inserts, eqCalls } = fakeCrmClient({
      leads: [
        { id: "lead-9", lifecycle_status: "contacted", pipeline_id: "p1", conversation_id: "conv-1" },
      ],
      product_demo_bookings: [{ id: "bk-1" }],
    });

    const result = await syncSalesDemoBookingToCrm(
      client,
      {
        companyId: "co-1",
        userId: "user-1",
        customerId: null,
        leadId: "lead-9",
        bookingId: "bk-1",
        conversationId: "conv-1",
      },
      () => stagePlatform({ current: "contacted", stageCalls }),
    );

    assert.equal(result.ok, true);
    assert.equal(result.leadId, "lead-9");
    assert.equal(result.lifecycleStatus, "demo_scheduled");
    assert.deepEqual(stageCalls, ["s-demo"]);
    // Booking is linked to the lead; no Customer is looked up or created.
    assert.ok(updates.some((u) => u.table === "product_demo_bookings" && u.payload.lead_id === "lead-9"));
    assert.equal(eqCalls.some((c) => c.column === "customer_id"), false);
    assert.equal(inserts.includes("customers"), false);
    assert.equal(updates.some((u) => u.table === "customers"), false);
  });

  it("an explicit lead is authoritative: unknown/closed lead does not fall back to another lead", async () => {
    const stageCalls: string[] = [];
    const { client } = fakeCrmClient({ leads: [], product_demo_bookings: [{ id: "bk-1" }] });
    const result = await syncSalesDemoBookingToCrm(
      client,
      {
        companyId: "co-1",
        userId: "user-1",
        leadId: "lead-gone",
        bookingId: "bk-1",
        conversationId: "conv-1",
      },
      () => stagePlatform({ current: "contacted", stageCalls }),
    );
    assert.equal(result.ok, false);
    assert.equal(result.reason, "no_open_lead");
    assert.deepEqual(stageCalls, []);
  });

  it("cancel moves a lead-only booking's lead demo_scheduled → contacted without a customer", async () => {
    const stageCalls: string[] = [];
    const { client, eqCalls } = fakeCrmClient({
      product_demo_bookings: [{ id: "bk-1", customer_id: null, lead_id: "lead-9" }],
    });

    const result = await syncSalesDemoBookingCancelledToCrm(
      client,
      { companyId: "co-1", userId: "user-1", bookingId: "bk-1" },
      () => stagePlatform({ current: "demo_scheduled", stageCalls }),
    );

    assert.equal(result.ok, true);
    assert.equal(result.leadId, "lead-9");
    assert.equal(result.lifecycleStatus, "contacted");
    assert.deepEqual(stageCalls, ["s-contact"]);
    assert.equal(eqCalls.some((c) => c.column === "customer_id"), false);
  });

  it("cancel for a lead-only booking whose lead is closed does not query by an empty customer", async () => {
    const stageCalls: string[] = [];
    const { client, eqCalls } = fakeCrmClient({
      product_demo_bookings: [{ id: "bk-1", customer_id: null, lead_id: "lead-9" }],
    });
    const platform = {
      queries: {
        async getLead() {
          return {
            lead: lead({ id: "lead-9", lifecycleStatus: "lost", pipelineId: "p1", customerId: null }),
          };
        },
      },
      commands: {
        async changeLeadStage() {
          stageCalls.push("x");
          throw new Error("must not change a closed lead");
        },
      },
    } as unknown as LeadPlatformServices;

    const result = await syncSalesDemoBookingCancelledToCrm(
      client,
      { companyId: "co-1", userId: "user-1", bookingId: "bk-1" },
      () => platform,
    );
    assert.equal(result.reason, "no_open_lead");
    assert.deepEqual(stageCalls, []);
    assert.equal(eqCalls.some((c) => c.column === "customer_id"), false);
  });

  it("staff product-demos confirm/cancel routes are wired to CRM sync", async () => {
    const source = await import("node:fs").then((fs) =>
      fs.readFileSync(new URL("../routes/product-demos.ts", import.meta.url), "utf8"),
    );
    const confirm = source.slice(
      source.indexOf('"/product-demos/bookings/confirm"'),
      source.indexOf('router.get("/product-demos/bookings"'),
    );
    assert.match(confirm, /demoBookingShouldSyncCrm\(/);
    assert.match(confirm, /syncSalesDemoBookingToCrm\(/);
    assert.match(confirm, /leadId: booking\.leadId/);
    const cancel = source.slice(source.indexOf('"/product-demos/bookings/:bookingId/cancel"'));
    assert.match(cancel, /syncSalesDemoBookingCancelledToCrm\(/);
  });
});
