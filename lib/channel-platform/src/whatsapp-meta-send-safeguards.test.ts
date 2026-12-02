import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  allowAiFreeformBurst,
  allowCompanyOutboundPace,
  decideMetaWhatsAppSendMode,
  isInsideMetaCustomerCareWindow,
} from "./whatsapp-meta-send-safeguards.js";

describe("whatsapp meta send safeguards", () => {
  it("allows freeform inside the 24h window and templates outside", () => {
    const now = new Date("2026-12-01T12:00:00.000Z");
    const recent = new Date("2026-12-01T10:00:00.000Z");
    assert.equal(isInsideMetaCustomerCareWindow({ lastCustomerMessageAt: recent, now }), true);
    assert.equal(
      decideMetaWhatsAppSendMode({
        lastCustomerMessageAt: recent,
        hasApprovedPurposeTemplate: false,
        now,
      }).mode,
      "freeform_session",
    );

    const stale = new Date("2026-11-28T10:00:00.000Z");
    assert.equal(
      decideMetaWhatsAppSendMode({
        lastCustomerMessageAt: stale,
        hasApprovedPurposeTemplate: true,
        now,
      }).mode,
      "approved_template",
    );
    assert.equal(
      decideMetaWhatsAppSendMode({
        lastCustomerMessageAt: stale,
        hasApprovedPurposeTemplate: false,
        now,
      }).mode,
      "blocked",
    );
  });

  it("soft-caps AI freeform bursts", () => {
    let state = { timestampsMs: [] as number[] };
    const t0 = 1_000_000;
    for (let i = 0; i < 8; i += 1) {
      const result = allowAiFreeformBurst({
        state,
        nowMs: t0 + i * 1500,
      });
      assert.equal(result.allowed, true, `burst ${i}`);
      state = result.nextState;
    }
    const blocked = allowAiFreeformBurst({
      state,
      nowMs: t0 + 8 * 1500,
    });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.reason, "per_minute_cap");
  });

  it("paces company outbound sends with a min gap", () => {
    const first = allowCompanyOutboundPace({
      state: { lastSentAtMs: 0 },
      nowMs: 1_000_000,
      minGapMs: 60_000,
    });
    assert.equal(first.allowed, true);
    const blocked = allowCompanyOutboundPace({
      state: first.nextState,
      nowMs: 1_000_000 + 10_000,
      minGapMs: 60_000,
    });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.reason, "company_min_gap");
    assert.ok(blocked.waitMs > 0);
    const allowed = allowCompanyOutboundPace({
      state: first.nextState,
      nowMs: 1_000_000 + 60_000,
      minGapMs: 60_000,
    });
    assert.equal(allowed.allowed, true);
  });
});
