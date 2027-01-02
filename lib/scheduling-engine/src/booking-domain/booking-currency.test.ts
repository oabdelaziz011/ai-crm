import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SlotGenerationEngine } from "../slot-generation-engine/slot-generation-engine.js";
import { BookingValidationService } from "./booking-validation-service.js";

function client(currency: string, ruleCurrency: string): SupabaseClient {
  return {
    rpc: async () => ({ data: currency, error: null }),
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            is: async () => ({
              data: [{ price_cents: 2500, currency: ruleCurrency, is_default: true, type: { code: "Consultation" } }],
              error: null,
            }),
          }),
        }),
      }),
    }),
  } as unknown as SupabaseClient;
}

describe("booking company currency snapshot", () => {
  it("snapshots company currency and keeps the stored price", async () => {
    const service = new BookingValidationService(client("EGP", "EGP"), {} as SlotGenerationEngine);
    const snapshot = await service.resolvePricingSnapshot("company-1", "service-1", "Consultation");
    assert.equal(snapshot.currency, "EGP");
    assert.equal(snapshot.priceCents, 2500);
  });

  it("rejects a pricing rule whose currency differs from company settings", async () => {
    const service = new BookingValidationService(client("EGP", "USD"), {} as SlotGenerationEngine);
    await assert.rejects(
      () => service.resolvePricingSnapshot("company-1", "service-1", "Consultation"),
      /currency_mismatch/,
    );
  });
});
