import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isPortalSlugTakenError } from "./website-studio.js";

describe("isPortalSlugTakenError", () => {
  it("treats slug unique violations as taken", () => {
    assert.equal(
      isPortalSlugTakenError({
        code: "23505",
        message: 'duplicate key value violates unique constraint "customer_portal_settings_slug_key"',
      }),
      true,
    );
  });

  it("does not treat one-portal-per-company conflicts as slug taken", () => {
    assert.equal(
      isPortalSlugTakenError({
        code: "23505",
        message: 'duplicate key value violates unique constraint "customer_portal_settings_company_id_key"',
      }),
      false,
    );
  });

  it("ignores non-unique errors", () => {
    assert.equal(isPortalSlugTakenError({ code: "42501", message: "permission denied" }), false);
    assert.equal(isPortalSlugTakenError(null), false);
  });
});
