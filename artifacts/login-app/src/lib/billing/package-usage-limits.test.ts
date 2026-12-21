import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  estimateLimitCostUsd,
  formatUsageQuantity,
  packageUsageLimitRows,
  resolvePackageLimitCode,
} from "./package-usage-limits.ts";

describe("package usage limits", () => {
  it("uses trial limits while the company is on trial", () => {
    assert.equal(resolvePackageLimitCode({ commercialPath: "trial", planCode: "pro" }), "trial");
    const rows = packageUsageLimitRows("trial");
    assert.equal(rows.find((row) => row.metric_code === "ai_tokens")?.included_quantity, 25_000);
    assert.equal(rows.every((row) => row.is_unlimited === false && row.overage_allowed === false), true);
  });

  it("prices the AI token ceiling from the official output rate", () => {
    const cost = estimateLimitCostUsd({
      metricCode: "ai_tokens",
      includedQuantity: 50_000,
      model: "gpt-5.5",
    });
    assert.equal(cost.kind, "amount");
    if (cost.kind === "amount") assert.equal(cost.usd, 1.5);
  });

  it("does not invent a cost for storage or WhatsApp revenue", () => {
    assert.equal(estimateLimitCostUsd({ metricCode: "storage_bytes", includedQuantity: 5 }).kind, "unknown");
    assert.equal(estimateLimitCostUsd({ metricCode: "whatsapp_messages", includedQuantity: 1000 }).kind, "zero");
  });

  it("shows the Basic storage ceiling in gigabytes", () => {
    assert.equal(formatUsageQuantity("storage_bytes", 0), "0 GB");
    assert.equal(formatUsageQuantity("storage_bytes", 5 * 1024 * 1024 * 1024), "5 GB");
  });
});
