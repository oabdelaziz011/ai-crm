import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  deriveHomeAiSuggestions,
  deriveHomeGrowthSuggestions,
  type HomeAiSuggestionCounts,
  type HomeGrowthSuggestionCounts,
} from "./derive-home-ai-suggestions";
import type { HomeWidgetId } from "./widget-registry";

function counts(partial: Partial<HomeAiSuggestionCounts> = {}): HomeAiSuggestionCounts {
  return {
    conversationsWaitingOnMe: null,
    conversationsUnread: null,
    invoicesOverdueCount: null,
    bookingsPending: null,
    leadsOpen: null,
    bookingsToday: null,
    customersTotal: null,
    ...partial,
  };
}

function growthCounts(
  partial: Partial<HomeGrowthSuggestionCounts> = {},
): HomeGrowthSuggestionCounts {
  return {
    invoicesOverdueCount: null,
    invoicesOutstandingAmount: null,
    leadsOpen: null,
    pipelineOpenCount: null,
    pipelineValue: null,
    customersNew: null,
    bookingsPending: null,
    collectedRevenue: null,
    ...partial,
  };
}

describe("deriveHomeAiSuggestions", () => {
  it("emits waiting-inbox only when inbox widget is visible", () => {
    const withInbox = deriveHomeAiSuggestions(
      counts({ conversationsWaitingOnMe: 2 }),
      new Set<HomeWidgetId>(["inbox.summary"]),
    );
    assert.equal(withInbox[0]?.id, "waiting-inbox");

    const without = deriveHomeAiSuggestions(
      counts({ conversationsWaitingOnMe: 2 }),
      new Set<HomeWidgetId>(["kpi.customers_total"]),
    );
    assert.equal(without.some((s) => s.id === "waiting-inbox"), false);
  });

  it("hides booking suggestion without booking widgets", () => {
    const rows = deriveHomeAiSuggestions(
      counts({ bookingsPending: 5 }),
      new Set<HomeWidgetId>(["inbox.summary"]),
    );
    assert.equal(rows.some((s) => s.id === "pending-bookings"), false);
  });

  it("falls back to steady ops when nothing actionable", () => {
    const rows = deriveHomeAiSuggestions(
      counts({ bookingsToday: 1, customersTotal: 3 }),
      new Set<HomeWidgetId>(["kpi.customers_total"]),
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.id, "steady");
  });

  it("caps at three suggestions", () => {
    const rows = deriveHomeAiSuggestions(
      counts({
        conversationsWaitingOnMe: 1,
        invoicesOverdueCount: 2,
        bookingsPending: 3,
        leadsOpen: 4,
      }),
      new Set<HomeWidgetId>([
        "inbox.summary",
        "attention.overdue_invoices",
        "attention.pending_bookings",
        "attention.leads_follow_up",
      ]),
    );
    assert.equal(rows.length, 3);
  });
});

describe("deriveHomeGrowthSuggestions", () => {
  it("prioritizes overdue collection when invoices are visible", () => {
    const rows = deriveHomeGrowthSuggestions(
      growthCounts({ invoicesOverdueCount: 4, pipelineOpenCount: 2 }),
      new Set<HomeWidgetId>(["attention.overdue_invoices", "chart.pipeline_stages"]),
    );
    assert.equal(rows[0]?.id, "collect-overdue");
    assert.ok(rows.some((s) => s.id === "advance-pipeline"));
  });

  it("falls back to steady growth tip when nothing actionable", () => {
    const rows = deriveHomeGrowthSuggestions(
      growthCounts(),
      new Set<HomeWidgetId>(["overview.products"]),
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.id, "grow-steady");
    assert.equal(rows[0]?.href, "/products");
  });
});
