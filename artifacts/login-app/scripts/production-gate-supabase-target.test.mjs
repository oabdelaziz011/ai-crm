import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertCiProductionGateSupabaseTarget,
  classifySupabaseGateTarget,
} from "./production-gate-supabase-target.mjs";

describe("production-gate supabase target", () => {
  it("accepts local disposable Supabase", () => {
    assert.equal(classifySupabaseGateTarget("http://127.0.0.1:54321").ok, true);
    assert.equal(classifySupabaseGateTarget("http://localhost:54321").ok, true);
  });

  it("rejects hosted and Contabo Production targets", () => {
    assert.equal(classifySupabaseGateTarget("https://abc.supabase.co").code, "hosted_supabase");
    assert.equal(
      classifySupabaseGateTarget("https://supabase.valueor.org").code,
      "production_supabase",
    );
  });

  it("enforces the guard only when CI=true", () => {
    assert.equal(assertCiProductionGateSupabaseTarget({ CI: "" }).skipped, true);
    assert.throws(
      () =>
        assertCiProductionGateSupabaseTarget({
          CI: "true",
          VITE_SUPABASE_URL: "https://example.supabase.co",
        }),
      /Hosted \*\.supabase\.co is forbidden/,
    );
    assert.doesNotThrow(() =>
      assertCiProductionGateSupabaseTarget({
        CI: "true",
        VITE_SUPABASE_URL: "http://127.0.0.1:54321",
      }),
    );
  });
});
