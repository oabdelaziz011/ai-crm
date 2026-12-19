import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveEmployeePhoneForSave } from "./employee-phone.ts";

describe("employee phone save", () => {
  it("allows an empty phone", () => {
    assert.deepEqual(resolveEmployeePhoneForSave("", "EG"), { ok: true, phone: null });
  });

  it("stores a local Egyptian number with the selected country as E.164", () => {
    const result = resolveEmployeePhoneForSave("01012345678", "EG");
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.phone, "+201012345678");
  });

  it("rejects a local number when the country code is missing", () => {
    assert.deepEqual(resolveEmployeePhoneForSave("01012345678", ""), {
      ok: false,
      code: "phone_region_required",
    });
  });
});
