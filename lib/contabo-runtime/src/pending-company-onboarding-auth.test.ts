import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FirstPartyAuthService } from "./auth-service.js";
import { MemoryAuthStore } from "./memory-auth-store.js";

const secret = "first-party-auth-secret-value-32chars";

describe("pending company onboarding", () => {
  it("stores the registration draft and returns it until a company is assigned", async () => {
    const store = new MemoryAuthStore();
    const auth = new FirstPartyAuthService(store, secret, {}, "https://valueor.org");
    await auth.register("owner@example.com", "password1", {
      payload: { name: "North Clinic" },
      branches: [{ clientId: "main" }],
    });
    const user = await store.findUserByEmail("owner@example.com");
    assert.ok(user);
    const pending = await auth.pendingCompanyOnboarding(user.id);
    assert.equal(pending?.payload.name, "North Clinic");
    user.companyId = "company-3";
    assert.equal(await auth.pendingCompanyOnboarding(user.id), null);
    assert.equal(await auth.pendingCompanyOnboarding(user.id), null);
  });
});
