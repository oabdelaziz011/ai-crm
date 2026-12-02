/**
 * Professional Meta WhatsApp Cloud API send safeguards.
 *
 * Meta restricts / bans numbers primarily for:
 * - Messaging outside the 24h customer-care window without an approved template
 * - Low quality rating (blocks, reports, spammy bursts)
 * - Exceeding phone-number messaging tier limits (business-initiated conversations)
 * - Unsolicited marketing without opt-in / wrong category templates
 *
 * This module centralizes policy helpers used by outbound AI/sales sends.
 * It does not invent template content — callers must use approved purpose templates.
 */

/** Meta customer-care freeform window after the last customer message. */
export const META_CUSTOMER_CARE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Soft pacing between consecutive AI freeform replies on the same thread (ms). */
export const AI_FREEFORM_MIN_GAP_MS = 1200;

/** Max AI freeform replies in a rolling minute on one conversation (burst control). */
export const AI_FREEFORM_MAX_PER_MINUTE = 8;

export type MetaSendMode = "freeform_session" | "approved_template" | "blocked";

export type MetaSendDecision = {
  mode: MetaSendMode;
  reason: string;
  /** When blocked, operator-facing guidance (never shown raw to end customers). */
  operatorHint?: string;
};

export function isInsideMetaCustomerCareWindow(input: {
  lastCustomerMessageAt: Date | string | null | undefined;
  now?: Date;
}): boolean {
  if (!input.lastCustomerMessageAt) return false;
  const at = new Date(input.lastCustomerMessageAt);
  if (Number.isNaN(at.getTime())) return false;
  const now = input.now ?? new Date();
  return now.getTime() - at.getTime() <= META_CUSTOMER_CARE_WINDOW_MS;
}

/**
 * Decide send mode for an outbound WhatsApp message.
 * - Inside 24h window → freeform session text allowed
 * - Outside window → only approved utility/auth templates for that purpose
 */
export function decideMetaWhatsAppSendMode(input: {
  lastCustomerMessageAt: Date | string | null | undefined;
  hasApprovedPurposeTemplate: boolean;
  purposeRequiresTemplateOutsideWindow?: boolean;
  now?: Date;
}): MetaSendDecision {
  const inside = isInsideMetaCustomerCareWindow({
    lastCustomerMessageAt: input.lastCustomerMessageAt,
    now: input.now,
  });
  if (inside) {
    return {
      mode: "freeform_session",
      reason: "inside_customer_care_window",
    };
  }
  if (input.hasApprovedPurposeTemplate) {
    return {
      mode: "approved_template",
      reason: "outside_window_use_approved_template",
      operatorHint:
        "Session window closed. Send only the approved Meta template for this purpose — never hello_world or freeform.",
    };
  }
  return {
    mode: "blocked",
    reason: "outside_window_no_approved_template",
    operatorHint:
      "Cannot message this customer until they write again, or until an APPROVED Meta template is bound for this purpose. Spamming freeform outside the 24h window risks quality-rating drops and phone restriction.",
  };
}

export type FreeformBurstState = {
  timestampsMs: number[];
};

/**
 * Returns whether another freeform AI reply is allowed under soft burst limits.
 * Callers should persist timestamps per conversation.
 */
export function allowAiFreeformBurst(input: {
  state: FreeformBurstState;
  nowMs?: number;
  minGapMs?: number;
  maxPerMinute?: number;
}): { allowed: boolean; reason: string; nextState: FreeformBurstState } {
  const now = input.nowMs ?? Date.now();
  const minGap = input.minGapMs ?? AI_FREEFORM_MIN_GAP_MS;
  const maxPerMinute = input.maxPerMinute ?? AI_FREEFORM_MAX_PER_MINUTE;
  const recent = input.state.timestampsMs.filter((ts) => now - ts < 60_000);
  const last = recent[recent.length - 1] ?? 0;
  if (last && now - last < minGap) {
    return {
      allowed: false,
      reason: "min_gap",
      nextState: { timestampsMs: recent },
    };
  }
  if (recent.length >= maxPerMinute) {
    return {
      allowed: false,
      reason: "per_minute_cap",
      nextState: { timestampsMs: recent },
    };
  }
  return {
    allowed: true,
    reason: "ok",
    nextState: { timestampsMs: [...recent, now] },
  };
}

/** Default min gap between company-level transactional WhatsApp sends (follow-up / bulk delivery). */
export const COMPANY_OUTBOUND_MIN_GAP_MS = 60_000;

export type CompanyOutboundPaceState = {
  lastSentAtMs: number;
};

/**
 * Soft per-company pacing so bulk follow-ups / delivery notifies do not burst Meta.
 * Callers should persist lastSentAtMs per company (or WABA phone) across workers when possible.
 */
export function allowCompanyOutboundPace(input: {
  state: CompanyOutboundPaceState;
  nowMs?: number;
  minGapMs?: number;
}): {
  allowed: boolean;
  reason: string;
  waitMs: number;
  nextState: CompanyOutboundPaceState;
} {
  const now = input.nowMs ?? Date.now();
  const minGap = Math.max(0, input.minGapMs ?? COMPANY_OUTBOUND_MIN_GAP_MS);
  const last = input.state.lastSentAtMs || 0;
  const elapsed = last ? now - last : minGap;
  if (last && elapsed < minGap) {
    return {
      allowed: false,
      reason: "company_min_gap",
      waitMs: minGap - elapsed,
      nextState: input.state,
    };
  }
  return {
    allowed: true,
    reason: "ok",
    waitMs: 0,
    nextState: { lastSentAtMs: now },
  };
}

/** Operator checklist mirrored in admin docs / runbooks. */
export const META_ANTI_BAN_CHECKLIST = [
  "Keep freeform replies only inside the 24h customer-care window after the last inbound message.",
  "Bind APPROVED utility templates for order status, delivery worker dispatch, and re-engagement — never use hello_world for transactional traffic.",
  "Avoid message bursts: soft-cap AI freeform replies per conversation minute.",
  "Space company transactional sends (~60s default) between follow-ups and bulk delivery notifies.",
  "Obtain explicit opt-in before marketing; use marketing-category templates only with consent.",
  "Monitor phone quality_rating in Meta Business Manager; pause campaigns if rating drops to Yellow/Red.",
  "Respect messaging tier limits for business-initiated conversations; upgrade tier gradually with quality.",
  "Do not scrape, spoof, or rotate numbers to evade limits — Meta links WABA quality to the business.",
] as const;
