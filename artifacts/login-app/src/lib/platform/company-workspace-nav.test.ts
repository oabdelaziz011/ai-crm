import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { actsAsPlatformSuperAdmin, isTenantCompanyHost } from "./company-workspace-nav.ts";

describe("company workspace navigation", () => {
  it("keeps the platform menu on the platform host", () => {
    assert.equal(isTenantCompanyHost("valueor.org"), false);
    assert.equal(actsAsPlatformSuperAdmin(true, "app.valueor.org"), true);
  });

  it("uses the company menu when a super admin opens a company host", () => {
    assert.equal(isTenantCompanyHost("swftwyr.valueor.org"), true);
    assert.equal(actsAsPlatformSuperAdmin(true, "swftwyr.valueor.org"), false);
    assert.equal(actsAsPlatformSuperAdmin(false, "swftwyr.valueor.org"), false);
  });

  it("treats local valueor.localhost as the ValueOR company host", () => {
    assert.equal(isTenantCompanyHost("valueor.localhost"), true);
    assert.equal(actsAsPlatformSuperAdmin(true, "valueor.localhost"), false);
    assert.equal(actsAsPlatformSuperAdmin(true, "valueor.valueor.org"), true);
  });
});
