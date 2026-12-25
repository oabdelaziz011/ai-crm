import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  authorizeRealtimeEvent,
  minimizeRealtimeEvent,
  type RealtimePermissionChecker,
  type RealtimeSubscriberIdentity,
} from "./realtime-event-authorization.js";
import type { RealtimeEvent } from "@workspace/contabo-runtime";

const companyA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const companyB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const userA = "11111111-1111-4111-8111-111111111111";
const userB = "22222222-2222-4222-8222-222222222222";

function checker(overrides: Partial<RealtimePermissionChecker> = {}): RealtimePermissionChecker {
  return {
    hasCompanyPermission: async () => true,
    canReadConversation: async () => true,
    loadRow: async () => null,
    ...overrides,
  };
}

function event(partial: Partial<RealtimeEvent> & Pick<RealtimeEvent, "table">): RealtimeEvent {
  return {
    companyId: companyA,
    type: "INSERT",
    recordId: "33333333-3333-4333-8333-333333333333",
    new: { id: "33333333-3333-4333-8333-333333333333", company_id: companyA },
    old: null,
    ...partial,
  };
}

const member: RealtimeSubscriberIdentity = { userId: userA, companyId: companyA, isSuperAdmin: false };

describe("realtime event authorization", () => {
  it("fails closed when identity or company context is missing", async () => {
    assert.equal(await authorizeRealtimeEvent(null, companyA, event({ table: "customers" }), checker()), false);
    assert.equal(await authorizeRealtimeEvent(member, "", event({ table: "customers" }), checker()), false);
  });

  it("rejects events from another company", async () => {
    const foreign = event({ table: "customers", companyId: companyB, new: { id: "c1", company_id: companyB } });
    assert.equal(await authorizeRealtimeEvent(member, companyA, foreign, checker()), false);
  });

  it("withholds customer events when the role lacks company-wide customer access", async () => {
    const allowed = await authorizeRealtimeEvent(
      member,
      companyA,
      event({ table: "customers" }),
      checker({ hasCompanyPermission: async (_company, permission) => permission !== "customers.view" }),
    );
    assert.equal(allowed, false);
  });

  it("delivers private notifications only to the owner", async () => {
    const own = event({ table: "notifications", new: { id: "n1", company_id: companyA, user_id: userA, message: "mine" } });
    const other = event({ table: "notifications", new: { id: "n2", company_id: companyA, user_id: userB, message: "secret" } });
    assert.equal(await authorizeRealtimeEvent(member, companyA, own, checker()), true);
    assert.equal(await authorizeRealtimeEvent(member, companyA, other, checker()), false);
  });

  it("delivers company-wide notifications with no owner to company members", async () => {
    const shared = event({ table: "notifications", new: { id: "n3", company_id: companyA, user_id: null, message: "ops" } });
    assert.equal(await authorizeRealtimeEvent(member, companyA, shared, checker()), true);
    assert.equal(
      await authorizeRealtimeEvent(
        member,
        companyA,
        shared,
        checker({ hasCompanyPermission: async (_company, permission) => permission !== "notification.read" }),
      ),
      false,
    );
  });

  it("keeps super-admin private notifications limited to the owner", async () => {
    const admin: RealtimeSubscriberIdentity = { userId: userA, companyId: companyA, isSuperAdmin: true };
    const own = event({ table: "notifications", new: { id: "n1", company_id: companyA, user_id: userA, message: "mine" } });
    const other = event({ table: "notifications", new: { id: "n2", company_id: companyA, user_id: userB, message: "secret" } });
    const shared = event({ table: "notifications", new: { id: "n3", company_id: companyA, user_id: null, message: "ops" } });
    assert.equal(await authorizeRealtimeEvent(admin, companyA, own, checker()), true);
    assert.equal(await authorizeRealtimeEvent(admin, companyA, other, checker()), false);
    assert.equal(await authorizeRealtimeEvent(admin, companyA, shared, checker()), true);
    assert.equal(await authorizeRealtimeEvent(admin, companyA, event({ table: "notifications", new: { id: "n4", company_id: companyA } }), checker({ loadRow: async () => null })), false);
  });

  it("keeps conversation visibility checks in force", async () => {
    const message = event({
      table: "conversation_messages",
      new: { id: "m1", conversation_id: "c1", content: "hello" },
    });
    assert.equal(await authorizeRealtimeEvent(member, companyA, message, checker({ canReadConversation: async () => false })), false);
    assert.equal(await authorizeRealtimeEvent(member, companyA, message, checker({ canReadConversation: async () => true })), true);
  });

  it("lets a permitted company role receive company-wide lead events", async () => {
    assert.equal(await authorizeRealtimeEvent(member, companyA, event({ table: "leads" }), checker()), true);
    assert.equal(
      await authorizeRealtimeEvent(member, companyA, event({ table: "leads" }), checker({ hasCompanyPermission: async () => false })),
      false,
    );
  });

  it("allows super-admin cross-company delivery only for the opened company stream", async () => {
    const admin: RealtimeSubscriberIdentity = { userId: userA, companyId: companyA, isSuperAdmin: true };
    const opened = event({ table: "customers", companyId: companyB, new: { id: "c2", company_id: companyB } });
    assert.equal(await authorizeRealtimeEvent(admin, companyB, opened, checker()), true);
    assert.equal(await authorizeRealtimeEvent(admin, companyA, opened, checker()), false);
    assert.equal(
      await authorizeRealtimeEvent(admin, companyB, opened, checker({ hasCompanyPermission: async () => false })),
      false,
    );
  });

  it("requires conversation permission even for super admin", async () => {
    const admin: RealtimeSubscriberIdentity = { userId: userA, companyId: companyA, isSuperAdmin: true };
    const message = event({
      table: "conversation_messages",
      new: { id: "m1", conversation_id: "c1", content: "hello" },
    });
    assert.equal(await authorizeRealtimeEvent(admin, companyA, message, checker({ canReadConversation: async () => false })), false);
    assert.equal(await authorizeRealtimeEvent(admin, companyA, message, checker({ canReadConversation: async () => true })), true);
  });

  it("authorizes every published table through an explicit rule", async () => {
    const tables = [
      "customers",
      "leads",
      "lead_stages",
      "opportunities",
      "opportunity_history",
      "opportunity_stages",
      "scheduling_bookings",
      "invoices",
      "agent_presence",
      "channel_sessions",
      "entity_activities",
    ];
    for (const table of tables) {
      assert.equal(await authorizeRealtimeEvent(member, companyA, event({ table }), checker()), true);
      assert.equal(
        await authorizeRealtimeEvent(null, companyA, event({ table }), checker()),
        false,
      );
    }
    assert.equal(
      await authorizeRealtimeEvent(member, companyA, event({ table: "leads" }), checker({ hasCompanyPermission: async () => false })),
      false,
    );
  });

  it("minimizes payloads and drops unrelated fields", () => {
    const minimized = minimizeRealtimeEvent(event({
      table: "customers",
      new: {
        id: "c1",
        company_id: companyA,
        user_id: userA,
        email: "hidden@example.com",
        notes: "private",
        updated_at: "2026-01-01",
      },
    }));
    assert.deepEqual(minimized.new, {
      id: "c1",
      company_id: companyA,
      user_id: userA,
      updated_at: "2026-01-01",
    });
  });

  it("rejects unknown tables", async () => {
    assert.equal(await authorizeRealtimeEvent(member, companyA, event({ table: "auth_sessions" }), checker()), false);
  });
});
