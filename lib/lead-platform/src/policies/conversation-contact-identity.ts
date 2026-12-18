/**
 * Contact methods accepted for automatic qualification.
 * Only a lead phone/email or a verified channel identity counts. Nothing is invented.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { LeadRecord } from "../types/lead-types.js";

export type ConversationContactIdentity = {
  channelType?: string | null;
  externalUserId?: string | null;
  phone?: string | null;
  email?: string | null;
};

export type ResolvedConversationContact = {
  available: boolean;
  source:
    | "lead_phone"
    | "lead_email"
    | "customer_phone"
    | "customer_email"
    | "verified_whatsapp_sender"
    | "channel_phone"
    | "channel_email"
    | "conversation_contact"
    | null;
  backfillPhone: string | null;
  backfillEmail: string | null;
};

const EMAIL = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;

export function normalizeContactPhone(value: string | null | undefined): string | null {
  const raw = (value ?? "").trim();
  if (!raw) return null;
  const digits = raw.replace(/[^\d+]/g, "");
  const normalized = digits.startsWith("+") ? `+${digits.slice(1).replace(/\D/g, "")}` : digits.replace(/\D/g, "");
  const digitCount = normalized.replace(/\D/g, "").length;
  if (digitCount < 8 || digitCount > 15) return null;
  return normalized.startsWith("+") ? normalized : `+${normalized}`;
}

export function normalizeContactEmail(value: string | null | undefined): string | null {
  const email = (value ?? "").trim().toLowerCase();
  return EMAIL.test(email) ? email : null;
}

function channelKey(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

export function resolveConversationContact(
  lead: Pick<LeadRecord, "phone" | "email">,
  identity?: ConversationContactIdentity | null,
  conversationContactAvailable = false,
  conversationTexts: readonly string[] = [],
): ResolvedConversationContact {
  const leadPhone = normalizeContactPhone(lead.phone);
  if (leadPhone) {
    return { available: true, source: "lead_phone", backfillPhone: null, backfillEmail: null };
  }
  const leadEmail = normalizeContactEmail(lead.email);
  if (leadEmail) {
    return { available: true, source: "lead_email", backfillPhone: null, backfillEmail: null };
  }

  const customerPhone = normalizeContactPhone(identity?.phone);
  if (customerPhone) {
    return {
      available: true,
      source: "customer_phone",
      backfillPhone: lead.phone?.trim() ? null : customerPhone,
      backfillEmail: null,
    };
  }
  const customerEmail = normalizeContactEmail(identity?.email);
  if (customerEmail) {
    return {
      available: true,
      source: "customer_email",
      backfillPhone: null,
      backfillEmail: lead.email?.trim() ? null : customerEmail,
    };
  }

  const channel = channelKey(identity?.channelType);
  const senderPhone =
    normalizeContactPhone(identity?.phone) ??
    (channel === "whatsapp" || channel === "sms" || channel === "phone"
      ? normalizeContactPhone(identity?.externalUserId)
      : null);
  if (senderPhone && (channel === "whatsapp" || channel === "sms" || channel === "phone")) {
    return {
      available: true,
      source: channel === "whatsapp" ? "verified_whatsapp_sender" : "channel_phone",
      backfillPhone: lead.phone?.trim() ? null : senderPhone,
      backfillEmail: null,
    };
  }

  const senderEmail = normalizeContactEmail(identity?.email) ?? (channel === "email" ? normalizeContactEmail(identity?.externalUserId) : null);
  if (senderEmail && channel === "email") {
    return {
      available: true,
      source: "channel_email",
      backfillPhone: null,
      backfillEmail: lead.email?.trim() ? null : senderEmail,
    };
  }

  if (
    conversationContactAvailable &&
    conversationContactIsVerified(identity, conversationTexts.length ? conversationTexts : socialContactTexts(identity))
  ) {
    return { available: true, source: "conversation_contact", backfillPhone: null, backfillEmail: null };
  }
  return { available: false, source: null, backfillPhone: null, backfillEmail: null };
}

const SOCIAL_CHANNELS = new Set(["instagram", "messenger", "facebook", "ig", "fb"]);

/** Social ids in conversation text are not a verified phone or email. */
export function conversationContactIsVerified(
  identity: ConversationContactIdentity | null | undefined,
  texts: readonly string[] = [],
): boolean {
  const channel = channelKey(identity?.channelType);
  if (!SOCIAL_CHANNELS.has(channel)) return true;
  const corpus = texts.join("\n");
  if (!corpus.trim()) return false;
  if (/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(corpus)) return true;
  const socialId = String(identity?.externalUserId ?? "").replace(/\D/g, "");
  const phones: string[] = corpus.match(/(?:\+|00)?\d[\d\s\-()]{7,}\d/g) ?? [];
  return phones.some((phone) => {
    const digits = phone.replace(/\D/g, "");
    return digits.length >= 8 && digits !== socialId;
  });
}

function socialContactTexts(identity: ConversationContactIdentity | null | undefined): readonly string[] {
  const channel = channelKey(identity?.channelType);
  if (!SOCIAL_CHANNELS.has(channel)) return ["verified"];
  return [];
}

/** Load channel identity for one company conversation. Missing rows stay unverified. */
export async function loadConversationContactIdentity(
  client: SupabaseClient,
  companyId: string,
  conversationId: string,
): Promise<ConversationContactIdentity | null> {
  const { data, error } = await client
    .from("conversations")
    .select("channel_type, external_thread_id, customer_id")
    .eq("id", conversationId)
    .eq("company_id", companyId)
    .maybeSingle();
  if (error || !data) return null;
  const message = await client
    .from("conversation_messages")
    .select("sender_external_id")
    .eq("conversation_id", conversationId)
    .not("sender_external_id", "is", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  let phone: string | null = null;
  let email: string | null = null;
  if (data.customer_id) {
    const customer = await client
      .from("customers")
      .select("phone, email")
      .eq("id", String(data.customer_id))
      .eq("company_id", companyId)
      .maybeSingle();
    if (!customer.error && customer.data) {
      phone = customer.data.phone ? String(customer.data.phone) : null;
      email = customer.data.email ? String(customer.data.email) : null;
    }
  }
  const sender = message.data?.sender_external_id
    ? String(message.data.sender_external_id)
    : data.external_thread_id
      ? String(data.external_thread_id)
      : null;
  return {
    channelType: data.channel_type ? String(data.channel_type) : null,
    externalUserId: sender,
    phone,
    email,
  };
}
