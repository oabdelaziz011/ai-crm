/**
 * Normalize Evolution API webhook payloads into Meta Cloud–shaped envelopes
 * so the existing WhatsApp inbound pipeline can process them without Meta code changes.
 */

export type EvolutionNormalizedInbound = {
  from: string;
  messageId: string;
  timestamp: string;
  text: string;
  pushName: string | null;
  fromMe: boolean;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function jidToPhone(remoteJid: string): string {
  const base = remoteJid.split("@")[0] ?? "";
  return base.replace(/\D/g, "");
}

function extractText(message: Record<string, unknown>): string {
  if (typeof message.conversation === "string" && message.conversation.trim()) {
    return message.conversation.trim();
  }
  const extended = asRecord(message.extendedTextMessage);
  if (typeof extended.text === "string" && extended.text.trim()) {
    return extended.text.trim();
  }
  const image = asRecord(message.imageMessage);
  if (typeof image.caption === "string" && image.caption.trim()) {
    return image.caption.trim();
  }
  const video = asRecord(message.videoMessage);
  if (typeof video.caption === "string" && video.caption.trim()) {
    return video.caption.trim();
  }
  const buttons = asRecord(message.buttonsResponseMessage);
  if (typeof buttons.selectedDisplayText === "string") {
    return buttons.selectedDisplayText.trim();
  }
  const list = asRecord(message.listResponseMessage);
  if (typeof list.title === "string") {
    return list.title.trim();
  }
  return "";
}

export type ParseEvolutionInboundOptions = {
  /**
   * Linked WhatsApp owner phone digits. When set, fromMe self-chats
   * (remoteJid === owner) are ingested so single-phone local tests appear in inbox.
   * fromMe messages to other contacts stay skipped to avoid faking customer inbound.
   */
  ownerPhoneDigits?: string | null;
};

/** Extract inbound user messages from an Evolution webhook body. */
export function parseEvolutionInboundMessages(
  payload: Record<string, unknown>,
  options: ParseEvolutionInboundOptions = {},
): EvolutionNormalizedInbound[] {
  const event = String(payload.event ?? payload.Event ?? "").toLowerCase();
  const data = asRecord(payload.data ?? payload);
  const ownerPhone = String(options.ownerPhoneDigits ?? "").replace(/\D/g, "");

  // Outbound send echoes must never enter the inbound pipeline (loop protection).
  if (event.includes("send_message") || event.includes("send.message")) {
    return [];
  }

  // CONNECTION_UPDATE and similar — no inbound message.
  if (event.includes("connection") && !event.includes("message")) {
    return [];
  }

  const candidates: Record<string, unknown>[] = [];
  if (Array.isArray(data)) {
    for (const item of data) {
      if (item && typeof item === "object") candidates.push(asRecord(item));
    }
  } else if (Array.isArray(data.messages)) {
    for (const item of data.messages) {
      if (item && typeof item === "object") candidates.push(asRecord(item));
    }
  } else if (data.key || data.message) {
    candidates.push(data);
  }

  const out: EvolutionNormalizedInbound[] = [];
  for (const item of candidates) {
    const key = asRecord(item.key);
    const remoteJid = String(key.remoteJid ?? "");
    if (!remoteJid || remoteJid.endsWith("@g.us")) continue;
    const fromMe = Boolean(key.fromMe);
    const from = jidToPhone(remoteJid);
    if (!from) continue;
    // Skip WhatsApp-app outbound to other contacts (would look like fake customer inbound).
    // Keep self-chats when owner phone is known so "message myself" local tests reach inbox.
    if (fromMe && !(ownerPhone && from === ownerPhone)) continue;
    const message = asRecord(item.message);
    const text = extractText(message);
    if (!text) continue;
    const messageId = String(key.id ?? item.id ?? `${from}-${item.messageTimestamp ?? Date.now()}`);
    const tsRaw = item.messageTimestamp ?? item.timestamp ?? Math.floor(Date.now() / 1000);
    const timestamp = String(typeof tsRaw === "number" ? Math.floor(tsRaw) : tsRaw);
    out.push({
      from,
      messageId,
      timestamp,
      text,
      pushName: typeof item.pushName === "string" ? item.pushName : null,
      fromMe,
    });
  }
  return out;
}

/** Build a Meta Cloud API–compatible webhook payload for one inbound message. */
export function buildMetaShapedWhatsAppWebhook(input: {
  message: EvolutionNormalizedInbound;
  phoneNumberId: string;
  displayPhoneNumber?: string | null;
}): Record<string, unknown> {
  const display = (input.displayPhoneNumber ?? input.phoneNumberId).replace(/\D/g, "") || input.phoneNumberId;
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "evolution_bridge",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: display,
                phone_number_id: input.phoneNumberId,
              },
              contacts: [
                {
                  profile: { name: input.message.pushName ?? input.message.from },
                  wa_id: input.message.from,
                },
              ],
              messages: [
                {
                  from: input.message.from,
                  id: input.message.messageId,
                  timestamp: input.message.timestamp,
                  type: "text",
                  text: { body: input.message.text },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

export function isEvolutionConnectionUpdate(payload: Record<string, unknown>): {
  state: "open" | "close" | "connecting" | null;
} {
  const event = String(payload.event ?? "").toLowerCase();
  if (!event.includes("connection")) return { state: null };
  const data = asRecord(payload.data ?? payload);
  const raw = String(data.state ?? data.status ?? "").toLowerCase();
  if (raw === "open") return { state: "open" };
  if (raw === "connecting") return { state: "connecting" };
  if (raw === "close" || raw === "closed") return { state: "close" };
  return { state: null };
}
