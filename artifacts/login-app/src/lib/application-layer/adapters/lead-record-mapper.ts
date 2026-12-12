import type { LeadReadModel } from "@workspace/application-layer";
import { readAiCapture, toAiStatusDto } from "@workspace/application-layer";
import type { LeadRecord, LeadSummary } from "@workspace/lead-platform";

export type LeadEnrichmentLabels = {
  owner: string | null;
  stage: string;
  source: string | null;
};

/**
 * Maps persistence LeadRecord/LeadSummary → canonical CRM LeadReadModel.
 * Persistence names (title, contactName, assignedUserId, estimatedValue) end here.
 * Display labels must be resolved by the read adapter before calling this.
 */
export function mapLeadRecordToReadModel(
  record: LeadRecord | LeadSummary,
  tenantId: string,
  labels: LeadEnrichmentLabels,
): LeadReadModel {
  const full = record as LeadRecord;
  const rawTitle = record.title?.trim();
  const name =
    rawTitle && rawTitle !== "undefined"
      ? rawTitle
      : record.contactName?.trim() ||
        record.companyName?.trim() ||
        "Untitled lead";
  const contactPerson = record.contactName;
  const expectedValue = record.estimatedValue;
  const ownerId = record.assignedUserId;
  const sourceId = "sourceId" in full ? (full.sourceId ?? null) : null;
  const tags = "tags" in full && Array.isArray(full.tags) ? [...full.tags] : [];
  const notes = "notes" in full ? String(full.notes ?? "") : "";
  const temperature =
    "temperature" in full &&
    (full.temperature === "hot" || full.temperature === "warm" || full.temperature === "cold")
      ? full.temperature
      : null;
  const expectedCloseDate =
    "expectedCloseDate" in full ? (full.expectedCloseDate ?? null) : null;
  const lastActivityAt =
    "lastActivityAt" in full ? (full.lastActivityAt ?? record.updatedAt) : record.updatedAt;
  const metadata =
    "metadata" in full && full.metadata && typeof full.metadata === "object"
      ? (full.metadata as Record<string, unknown>)
      : undefined;
  const aiStatus = metadata ? toAiStatusDto(readAiCapture(metadata)) : undefined;
  const productInterest =
    metadata?.productInterest && typeof metadata.productInterest === "object"
      ? (metadata.productInterest as Record<string, unknown>)
      : null;
  const productInterestNameFromMeta = productInterest?.productName
    ? String(productInterest.productName).trim()
    : "";
  // List endpoints return LeadSummary (metadata stripped) — use the projected field.
  const productInterestNameFromSummary =
    "productInterestName" in record && typeof record.productInterestName === "string"
      ? record.productInterestName.trim()
      : "";
  const productInterestName =
    productInterestNameFromMeta || productInterestNameFromSummary || null;

  return Object.freeze({
    id: record.id,
    tenantId,
    name,
    contactPerson,
    email: "email" in full ? (full.email ?? null) : null,
    phone: "phone" in full ? (full.phone ?? null) : null,
    companyName: "companyName" in full ? (full.companyName ?? null) : null,
    productInterestName,
    qualificationAudit: (() => {
      const raw = metadata?.salesQualificationAudit;
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        const audit = raw as Record<string, unknown>;
        const text = (key: string) =>
          typeof audit[key] === "string" && String(audit[key]).trim() ? String(audit[key]).trim() : null;
        return {
          reason: text("reason"),
          productName: text("productName"),
          intentKind: text("intentKind"),
          intentEvidence: text("intentEvidence"),
          contactSource: text("contactSource"),
          qualifiedAt: text("qualifiedAt"),
          source: text("source"),
        };
      }
      return "qualificationAudit" in record && record.qualificationAudit ? record.qualificationAudit : null;
    })(),
    ownerId,
    owner: ownerId ? labels.owner : null,
    stageId: record.stageId,
    stage: labels.stage,
    sourceId,
    // Label may come from sourceId OR Smart Capture channel when source_id was never set.
    source: labels.source,
    expectedValue,
    expectedCloseDate,
    priority: record.priority,
    temperature,
    tags,
    notes,
    lastActivityAt,
    lifecycleStatus: record.lifecycleStatus,
    pipelineId: record.pipelineId,
    currency: "currency" in full && full.currency ? full.currency : "USD",
    score: record.score,
    isQualified: record.isQualified,
    customerId: record.customerId ?? null,
    conversationId: "conversationId" in full ? (full.conversationId ?? null) : null,
    ...(aiStatus ? { aiStatus } : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  });
}
