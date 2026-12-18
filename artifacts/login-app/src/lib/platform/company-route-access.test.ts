import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getDashboardRouteById,
  isDashboardRoutePermitted,
} from "../../config/dashboard-route-registry.ts";

describe("platform company route", () => {
  it("is platform-only for a super admin", () => {
    const route = getDashboardRouteById("companies");
    assert.equal(route.superAdminOnly, true);
    assert.equal(isDashboardRoutePermitted(route, true, () => false), true);
    assert.equal(isDashboardRoutePermitted(route, false, () => true), false);
  });

  it("opens Unified Inbox for view_assigned without view", () => {
    const route = getDashboardRouteById("omnichannel");
    const has = (code: string) => code === "ai.conversations.view_assigned";
    assert.equal(isDashboardRoutePermitted(route, false, has, () => true, () => true), true);
    assert.equal(
      isDashboardRoutePermitted(route, false, () => false, () => true, () => true),
      false,
    );
  });
});
