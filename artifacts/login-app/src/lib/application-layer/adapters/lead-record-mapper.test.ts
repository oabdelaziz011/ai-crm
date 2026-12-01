import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LeadSummary } from "@workspace/lead-platform";
import { mapLeadRecordToReadModel } from "./lead-record-mapper.ts";

const labels = { owner: "Owner", stage: "Qualified", source: null };

describe("mapLeadRecordToReadModel", () => {
  it("preserves customerId from LeadSummary", () => {
    const summary = {
      id: "lead-1",
      title: "Deal",
      contactName: "Jane",
      email: "jane@example.com",
      phone: null,
      companyName: "Acme",
      lifecycleStatus: "qualified",
      priority: "normal",
      score: 10,
      estimatedValue: 1000,
      currency: "EGP",
      assignedUserId: "user-1",
      pipelineId: "pipe-1",
      stageId: "stage-1",
      sourceId: null,
      isQualified: true,
      customerId: "cust-99",
      expectedCloseDate: null,
      temperature: null,
      notes: "",
      tags: [],
      lastActivityAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    } satisfies LeadSummary;

    const mapped = mapLeadRecordToReadModel(summary, "tenant-1", labels);
    assert.equal(mapped.customerId, "cust-99");
  });

  it("maps null customerId for unconverted LeadSummary rows", () => {
    const summary = {
      id: "lead-2",
      title: "Deal",
      contactName: "Jane",
      email: null,
      phone: null,
      companyName: null,
      lifecycleStatus: "qualified",
      priority: "normal",
      score: 0,
      estimatedValue: null,
      currency: "EGP",
      assignedUserId: null,
      pipelineId: "pipe-1",
      stageId: "stage-1",
      sourceId: null,
      isQualified: true,
      customerId: null,
      expectedCloseDate: null,
      temperature: null,
      notes: "",
      tags: [],
      lastActivityAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    } satisfies LeadSummary;

    const mapped = mapLeadRecordToReadModel(summary, "tenant-1", labels);
    assert.equal(mapped.customerId, null);
  });

  it("maps productInterestName from LeadSummary when metadata is stripped", () => {
    const summary = {
      id: "lead-3",
      title: "Nessma Hossam",
      contactName: "Nessma Hossam",
      email: null,
      phone: null,
      companyName: null,
      lifecycleStatus: "proposal_sent",
      priority: "normal",
      score: 60,
      estimatedValue: null,
      currency: "EGP",
      assignedUserId: null,
      pipelineId: "pipe-1",
      stageId: "stage-proposal",
      sourceId: null,
      isQualified: true,
      customerId: null,
      expectedCloseDate: null,
      temperature: null,
      notes: "",
      tags: [],
      lastActivityAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      productInterestName: "LOCAL-E2E Demo Chair",
    } satisfies LeadSummary;

    const mapped = mapLeadRecordToReadModel(summary, "tenant-1", labels);
    assert.equal(mapped.productInterestName, "LOCAL-E2E Demo Chair");
  });
});
