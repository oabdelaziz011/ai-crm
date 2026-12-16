import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertStorageAccess } from "./storage-access.js";

describe("storage access", () => {
  it("allows a user to read only their avatar prefix", () => {
    assert.doesNotThrow(() => assertStorageAccess({
      bucket: "avatars",
      objectPath: "user-a/avatar.png",
      userId: "user-a",
      companyId: "company-a",
      isSuperAdmin: false,
    }));
    assert.throws(() => assertStorageAccess({
      bucket: "avatars",
      objectPath: "user-b/avatar.png",
      userId: "user-a",
      companyId: "company-a",
      isSuperAdmin: false,
    }), /storage_forbidden/);
  });

  it("denies cross-company private object access", () => {
    assert.doesNotThrow(() => assertStorageAccess({
      bucket: "entity-files",
      objectPath: "company-a/customer/file.jpg",
      userId: "user-a",
      companyId: "company-a",
      isSuperAdmin: false,
    }));
    assert.throws(() => assertStorageAccess({
      bucket: "entity-files",
      objectPath: "company-b/customer/file.jpg",
      userId: "user-a",
      companyId: "company-a",
      isSuperAdmin: false,
    }), /storage_forbidden/);
  });

  it("keeps internal probe buckets super-admin only", () => {
    assert.throws(() => assertStorageAccess({
      bucket: "valueor-cutover-smoke",
      objectPath: "smoke/report.txt",
      userId: "user-a",
      companyId: "company-a",
      isSuperAdmin: false,
    }), /storage_forbidden/);
    assert.doesNotThrow(() => assertStorageAccess({
      bucket: "valueor-cutover-smoke",
      objectPath: "smoke/report.txt",
      userId: "admin",
      companyId: null,
      isSuperAdmin: true,
    }));
  });
});
