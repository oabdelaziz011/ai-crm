import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isHomeWidgetVisible,
  listVisibleHomeWidgets,
  listVisibleQuickActions,
  resolveHomeWorkspaceDestination,
  type HomeAccessContext,
} from "./widget-registry";

function access(
  codes: string[],
  opts?: { isSuperAdmin?: boolean; commercial?: Record<string, boolean> },
): HomeAccessContext {
  const set = new Set(codes);
  return {
    isSuperAdmin: opts?.isSuperAdmin ?? false,
    hasPermission: (code) => set.has(code),
    commercialFeatureEnabled: (code) => opts?.commercial?.[code],
  };
}

describe("home widget registry visibility", () => {
  it("hides finance widgets without invoices.view", () => {
    const ctx = access(["customers.view"], { commercial: { finance: true } });
    const ids = listVisibleHomeWidgets(ctx).map((w) => w.id);
    assert.equal(ids.includes("kpi.collected_revenue"), false);
    assert.equal(ids.includes("kpi.customers_total"), true);
  });

  it("requires commercial entitlement when configured", () => {
    const ctx = access(["bookings.view"], { commercial: {} });
    assert.equal(
      isHomeWidgetVisible(
        listVisibleHomeWidgets(access(["bookings.view"], { commercial: { bookings: true } })).find(
          (w) => w.id === "kpi.bookings",
        )!,
        access(["bookings.view"], { commercial: { bookings: true } }),
      ),
      true,
    );
    assert.equal(
      isHomeWidgetVisible(
        {
          id: "kpi.bookings",
          module: "bookings",
          titleKey: "x",
          requiredAnyPermissions: ["bookings.view"],
          commercialFeatureCode: "bookings",
        },
        ctx,
      ),
      false,
    );
  });

  it("allows assigned-only inbox attention without full view", () => {
    const ctx = access(["ai.conversations.view_assigned"], {
      commercial: { omnichannel: true },
    });
    const ids = listVisibleHomeWidgets(ctx).map((w) => w.id);
    assert.equal(ids.includes("attention.unread_conversations"), true);
    assert.equal(ids.includes("attention.unassigned_conversations"), false);
  });

  it("shows unassigned only with handoff.manage + ai.conversations.view", () => {
    const agent = access(["ai.conversations.view_assigned", "handoff.manage"], {
      commercial: { omnichannel: true },
    });
    assert.equal(
      listVisibleHomeWidgets(agent).some((w) => w.id === "attention.unassigned_conversations"),
      false,
    );
    const admin = access(["ai.conversations.view", "handoff.manage"], {
      commercial: { omnichannel: true },
    });
    assert.equal(
      listVisibleHomeWidgets(admin).some((w) => w.id === "attention.unassigned_conversations"),
      true,
    );
  });

  it("restricts platform companies widget to companies.view / super admin", () => {
    const tenant = access(["customers.view"]);
    assert.equal(
      listVisibleHomeWidgets(tenant).some((w) => w.id === "platform.companies"),
      false,
    );
    const platform = access(["companies.view"]);
    assert.equal(
      listVisibleHomeWidgets(platform).some((w) => w.id === "platform.companies"),
      true,
    );
  });

  it("limits super admin without company context to platform widgets only", () => {
    const sa = {
      ...access([], { isSuperAdmin: true }),
      hasCompanyContext: false,
    };
    const ids = listVisibleHomeWidgets(sa).map((w) => w.id);
    assert.deepEqual(ids, ["platform.companies"]);
  });

  it("gates quick actions by create permissions", () => {
    const viewOnly = listVisibleQuickActions(
      access(["customers.create", "ai.conversations.view_assigned"], {
        commercial: { omnichannel: true },
      }),
    ).map((a) => a.id);
    assert.deepEqual(viewOnly.sort(), ["customer.create"].sort());

    const withReply = listVisibleQuickActions(
      access(["customers.create", "ai.conversations.reply"], {
        commercial: { omnichannel: true },
      }),
    ).map((a) => a.id);
    assert.deepEqual(withReply.sort(), ["customer.create", "inbox.send"].sort());
  });

  it("resolves workspace CTA without requiring operations.read", () => {
    const gammaLike = access(
      ["customers.view", "bookings.view", "ai.conversations.view", "products.view"],
      { commercial: { bookings: true, omnichannel: true, opportunities: true } },
    );
    const dest = resolveHomeWorkspaceDestination(gammaLike);
    assert.ok(dest);
    assert.notEqual(dest!.href, "/operations");
    assert.equal(dest!.href, "/omnichannel");
  });

  it("uses bookings route when inbox is unavailable", () => {
    const dest = resolveHomeWorkspaceDestination(
      access(["bookings.view", "customers.view"], { commercial: { bookings: true } }),
    );
    assert.equal(dest?.href, "/customers");
  });
});
