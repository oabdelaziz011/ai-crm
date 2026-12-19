import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizePendingCompanyOnboarding } from "./pending-company-onboarding.js";

describe("pending company onboarding payload", () => {
  it("keeps a named company draft and rejects an empty one", () => {
    const saved = normalizePendingCompanyOnboarding({
      payload: { name: "  North Clinic  ", city: "Cairo" },
      branches: [{ clientId: "main" }],
    });
    assert.equal(saved?.payload.name, "North Clinic");
    assert.equal(saved?.branches?.length, 1);
    assert.equal(normalizePendingCompanyOnboarding({ payload: { name: "   " } }), null);
  });
});
