import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LEAD_PERMISSIONS } from "../constants.js";
import {
  createNoopLeadAssigneeResolverPort,
  createNoopLeadAuditPort,
  createNoopLeadConversionPort,
  createNoopLeadNotificationPort,
} from "../ports/noop-ports.js";
import type { LeadRepository } from "../repositories/lead-repository-port.js";
import { LeadCommandService } from "../services/lead-command-service.js";
import type { LeadLifecycleStatus, LeadRecord, LeadServiceContext, LeadStageRecord } from "../types/lead-types.js";
import { extractSalesEvidenceFromConversation } from "./conversation-sales-evidence.js";
import { resolveConversationContact } from "./conversation-contact-identity.js";
import { shouldApplyAutomaticSalesQualification } from "./automatic-sales-qualification.js";

const PIPELINE_ID = "pipe-1";

function stage(id: string, lifecycleStatus: LeadLifecycleStatus): LeadStageRecord {
  return {
    id,
    companyId: "company-1",
    pipelineId: PIPELINE_ID,
    name: lifecycleStatus,
    slug: lifecycleStatus,
    lifecycleStatus,
    sortOrder: 0,
    probabilityPercent: 10,
    isTerminal: false,
  };
}

const STAGES = [stage("stage-new", "new"), stage("stage-qualified", "qualified"), stage("stage-contacted", "contacted")];

function baseLead(overrides?: Partial<LeadRecord>): LeadRecord {
  return {
    id: "lead-1",
    companyId: "company-1",
    pipelineId: PIPELINE_ID,
    stageId: "stage-new",
    sourceId: null,
    lifecycleStatus: "new",
    title: "Synthetic lead",
    contactName: "Sam",
    email: null,
    phone: null,
    companyName: null,
    priority: "normal",
    estimatedValue: 0,
    currency: "EGP",
    score: 0,
    isQualified: false,
    isVip: false,
    language: null,
    territory: null,
    department: null,
    assignedUserId: null,
    customerId: null,
    conversationId: "conv-1",
    qualifiedAt: null,
    convertedAt: null,
    archivedAt: null,
    expectedCloseDate: null,
    temperature: null,
    notes: "",
    tags: [],
    lastActivityAt: new Date().toISOString(),
    aiSummary: "",
    metadata: { productInterest: { productId: "prod-1", productName: "Aurora Studio" } },
    createdBy: "user-1",
    updatedBy: "user-1",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

function harness(initial?: Partial<LeadRecord>) {
  const leads = new Map<string, LeadRecord>([["lead-1", baseLead(initial)]]);
  const events: string[] = [];
  const activities: Array<{ activityType: string; payload?: Record<string, unknown> }> = [];
  const repo = {
    async getLead(companyId: string, id: string) {
      const lead = leads.get(id);
      if (!lead || lead.companyId !== companyId) return null;
      return lead;
    },
    async updateLead(input: { leadId: string; companyId: string } & Partial<LeadRecord>) {
      const existing = leads.get(input.leadId);
      if (!existing || existing.companyId !== input.companyId) throw new Error("missing lead");
      const updated = { ...existing, ...input, updatedAt: new Date().toISOString() };
      leads.set(input.leadId, updated);
      return updated;
    },
    async getStage(_companyId: string, id: string) {
      return STAGES.find((item) => item.id === id) ?? null;
    },
    async getPipeline() {
      return {
        id: PIPELINE_ID,
        companyId: "company-1",
        name: "Default",
        slug: "default",
        description: "",
        isDefault: true,
        isActive: true,
        allowBackwardStageMovement: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    },
    async listStages() {
      return STAGES;
    },
    async appendHistory() {
      return { id: "history" };
    },
    async appendActivity(input: { activityType: string; payload?: Record<string, unknown> }) {
      activities.push({ activityType: input.activityType, payload: input.payload });
      return { id: "activity", ...input };
    },
  } as unknown as LeadRepository;

  const service = new LeadCommandService({
    leads: repo,
    assignees: createNoopLeadAssigneeResolverPort(),
    conversion: createNoopLeadConversionPort(),
    events: {
      async publish(event: { type: string }) {
        events.push(event.type);
      },
    },
    notifications: createNoopLeadNotificationPort(),
    audit: createNoopLeadAuditPort(),
  });
  const ctx: LeadServiceContext = {
    userId: "user-1",
    companyId: "company-1",
    isSuperAdmin: false,
    hasPermission: (code) => code === LEAD_PERMISSIONS.qualify || code === LEAD_PERMISSIONS.edit || code === LEAD_PERMISSIONS.view,
  };
  return { service, ctx, leads, events, activities };
}

async function qualify(texts: string[], lead?: Partial<LeadRecord>, contactIdentity?: { channelType: string; externalUserId: string }) {
  const { service, ctx, leads, events, activities } = harness(lead);
  const result = await service.applyConversationQualification(ctx, {
    companyId: "company-1",
    leadId: "lead-1",
    messageId: `msg-${texts.join("|").slice(0, 24)}`,
    texts,
    conversationId: "conv-1",
    contactIdentity,
  });
  return { result, lead: leads.get("lead-1")!, events, activities };
}

describe("commercial qualification", () => {
  it("keeps a product price question interested", async () => {
    const { result, lead } = await qualify(["What is the price of Aurora Studio?"], { phone: "+201000000001" });
    assert.equal(result.qualificationApplied, false);
    assert.equal(result.outcome, "interested_not_qualified");
    assert.equal(lead.lifecycleStatus, "new");
  });

  it("keeps an availability question interested", async () => {
    const { result } = await qualify(["Is Aurora Studio available?"], { phone: "+201000000001" });
    assert.equal(result.qualificationApplied, false);
    assert.equal(result.outcome, "interested_not_qualified");
  });

  it("does not qualify purchase intent without a contact method", async () => {
    const { result } = await qualify(["I want to buy Aurora Studio."]);
    assert.equal(result.qualificationApplied, false);
    assert.notEqual(result.outcome, "qualified");
  });

  it("qualifies product purchase intent when the lead has a phone", async () => {
    const { result, lead, activities } = await qualify(["I want to buy Aurora Studio."], { phone: "+201000000001" });
    assert.equal(result.qualificationApplied, true);
    assert.equal(lead.lifecycleStatus, "qualified");
    assert.equal(activities[0]?.payload?.contactSource, "lead_phone");
    assert.equal(activities[0]?.payload?.productName, "Aurora Studio");
    assert.equal(JSON.stringify(activities[0]?.payload).includes("+201000000001"), false);
  });

  it("qualifies a quote request when the lead has an email", async () => {
    const { result } = await qualify(["Please send me a quotation for Aurora Studio."], { email: "buyer@example.com" });
    assert.equal(result.qualificationApplied, true);
  });

  it("qualifies a demo request from a verified WhatsApp sender", async () => {
    const { result, lead } = await qualify(
      ["Can I schedule a demo of Aurora Studio?"],
      {},
      { channelType: "whatsapp", externalUserId: "201000000009" },
    );
    assert.equal(result.qualificationApplied, true);
    assert.equal(lead.phone, "+201000000009");
  });

  it("qualifies a booking request when contact exists", async () => {
    const { result } = await qualify(["I want to book Aurora Studio."], { phone: "+201000000001" });
    assert.equal(result.qualificationApplied, true);
  });

  it("qualifies a sales callback request when contact exists", async () => {
    const { result } = await qualify(["Please have your sales team contact me about Aurora Studio."], {
      email: "buyer@example.com",
    });
    assert.equal(result.qualificationApplied, true);
  });

  it("qualifies commercial negotiation when contact exists", async () => {
    const { result } = await qualify(["What volume discount and payment terms can you offer for Aurora Studio?"], {
      phone: "+201000000001",
    });
    assert.equal(result.qualificationApplied, true);
  });

  it("does not qualify budget alone", async () => {
    const { result } = await qualify(["My budget is 2000 EGP."], { phone: "+201000000001" });
    assert.equal(result.qualificationApplied, false);
  });

  it("does not qualify a general services question", async () => {
    const { result } = await qualify(["What services do you offer?"], { phone: "+201000000001" });
    assert.equal(result.qualificationApplied, false);
  });

  it("qualifies purchase intent collected across messages", async () => {
    const { result } = await qualify(["I am looking at Aurora Studio.", "I want to buy it."], { phone: "+201000000001" });
    assert.equal(result.qualificationApplied, true);
  });

  it("does not treat an unverified messenger id as contact", async () => {
    const contact = resolveConversationContact(
      { phone: null, email: null },
      { channelType: "messenger", externalUserId: "psid-123" },
    );
    assert.equal(contact.available, false);
    const instagram = resolveConversationContact(
      { phone: null, email: null },
      { channelType: "instagram", externalUserId: "17841400000000001" },
      true,
    );
    assert.equal(instagram.available, false);
  });

  it("qualifies natural purchase language and ignores a social id copied into the message", async () => {
    const natural = await qualify(["I am interested in purchasing Aurora Studio."], { phone: "+201000000001" });
    assert.equal(natural.result.qualificationApplied, true);
    const socialOnly = await qualify(
      ["I want to buy Aurora Studio. My Instagram id is 17841400000000001"],
      {},
      { channelType: "instagram", externalUserId: "17841400000000001" },
    );
    assert.equal(socialOnly.result.qualificationApplied, false);
    const suppliedPhone = await qualify(
      ["I want to buy Aurora Studio. Call me on +201000000077"],
      {},
      { channelType: "instagram", externalUserId: "17841400000000001" },
    );
    assert.equal(suppliedPhone.result.qualificationApplied, true);
  });

  it("does not emit a second qualification event for a repeated message", async () => {
    const { service, ctx, events } = harness({ phone: "+201000000001" });
    const input = {
      companyId: "company-1",
      leadId: "lead-1",
      messageId: "same-message",
      texts: ["I want to buy Aurora Studio."],
    };
    const first = await service.applyConversationQualification(ctx, input);
    const second = await service.applyConversationQualification(ctx, input);
    assert.equal(first.qualificationApplied, true);
    assert.equal(second.duplicate, true);
    assert.equal(events.filter((event) => event === "lead_qualified").length, 1);
  });

  it("supports Arabic, Egyptian Arabic, English, and German commercial intent", () => {
    const samples = [
      "عايز أشتري Aurora Studio",
      "عايز أحجز Aurora Studio",
      "I want to buy Aurora Studio",
      "Ich möchte Aurora Studio kaufen",
      "Bitte ein Angebot für Aurora Studio",
    ];
    for (const text of samples) {
      assert.equal(extractSalesEvidenceFromConversation([text]).explicitBuyingIntent, true, text);
    }
    assert.equal(extractSalesEvidenceFromConversation(["Ich möchte noch nicht kaufen."]).explicitBuyingIntent, undefined);
    assert.equal(extractSalesEvidenceFromConversation(["مش هشتري Aurora Studio"]).explicitBuyingIntent, undefined);
  });

  it("does not let AI qualification move a contacted lead backward", async () => {
    const { result, lead } = await qualify(["I want to buy Aurora Studio."], {
      phone: "+201000000001",
      lifecycleStatus: "contacted",
      stageId: "stage-contacted",
    });
    assert.equal(result.qualificationApplied, false);
    assert.equal(result.outcome, "stage_transition_blocked");
    assert.equal(lead.lifecycleStatus, "contacted");
  });

  it("skips automatic qualification for human-owned and public website chat", () => {
    assert.equal(
      shouldApplyAutomaticSalesQualification({ gateAllowsAutomatedReply: false }).apply,
      false,
    );
    assert.equal(
      shouldApplyAutomaticSalesQualification({ publicWebChatConversation: true, gateAllowsAutomatedReply: true }).apply,
      false,
    );
  });
});
