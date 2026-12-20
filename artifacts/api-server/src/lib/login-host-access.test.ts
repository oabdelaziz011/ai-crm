import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evaluateLoginHostAccess } from "./login-host-access.js";

describe("company login host", () => {
  it("lets a company member sign in only on that company host", () => {
    assert.equal(
      evaluateLoginHostAccess({
        origin: "https://swftwyr.valueor.org",
        isSuperAdmin: false,
        companySubdomain: "swftwyr",
      }).ok,
      true,
    );
    const platform = evaluateLoginHostAccess({
      origin: "https://valueor.org",
      isSuperAdmin: false,
      companySubdomain: "swftwyr",
    });
    assert.equal(platform.ok, false);
    if (!platform.ok) assert.equal(platform.code, "wrong_company_host");
    const other = evaluateLoginHostAccess({
      origin: "https://demo-beta-active-professional.valueor.org",
      isSuperAdmin: false,
      companySubdomain: "swftwyr",
    });
    assert.equal(other.ok, false);
  });

  it("keeps super admin sign-in on the platform host", () => {
    assert.equal(
      evaluateLoginHostAccess({
        origin: "https://valueor.org",
        isSuperAdmin: true,
        companySubdomain: "company",
      }).ok,
      true,
    );
    assert.equal(
      evaluateLoginHostAccess({
        origin: "https://swftwyr.valueor.org",
        isSuperAdmin: true,
        companySubdomain: "company",
      }).ok,
      false,
    );
  });

  it("keeps local platform login available and rejects a missing origin", () => {
    assert.equal(
      evaluateLoginHostAccess({
        origin: "http://127.0.0.1:5180",
        isSuperAdmin: false,
        companySubdomain: "swftwyr",
      }).ok,
      true,
    );
    assert.equal(
      evaluateLoginHostAccess({
        origin: "",
        isSuperAdmin: false,
        companySubdomain: "swftwyr",
      }).ok,
      false,
    );
  });
});
