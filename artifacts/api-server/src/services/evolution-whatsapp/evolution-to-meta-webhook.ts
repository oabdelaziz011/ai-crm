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
  latitude?: number;
  longitude?: number;
  locationName?: string | null;
  locationAddress?: string | null;
  liveLocation?: boolean;
};

export type EvolutionLocationPoint = {
  latitude: number;
  longitude: number;
  name: string | null;
  address: string | null;
  live: boolean;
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

function unwrapEvolutionMessage(message: Record<string, unknown>): Record<string, unknown> {
  let current = message;
  for (const key of ["ephemeralMessage", "viewOnceMessage", "viewOnceMessageV2", "documentWithCaptionMessage"]) {
    const inner = asRecord(asRecord(current[key]).message);
    if (Object.keys(inner).length > 0) current = inner;
  }
  return current;
}

function validCoordinatePair(latitude: unknown, longitude: unknown): { latitude: number; longitude: number } | null {
  const lat = Number(latitude);
  const lng = Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { latitude: lat, longitude: lng };
}

function locationText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Reads a WhatsApp static or live location pin from an Evolution message object. */
export function extractEvolutionLocation(message: Record<string, unknown>): EvolutionLocationPoint | null {
  const content = unwrapEvolutionMessage(message);
  const staticLocation = asRecord(content.locationMessage);
  const liveLocation = asRecord(content.liveLocationMessage);
  const source = Object.keys(staticLocation).length > 0 ? staticLocation : liveLocation;
  if (Object.keys(source).length === 0) return null;
  const point = validCoordinatePair(
    source.degreesLatitude ?? source.latitude,
    source.degreesLongitude ?? source.longitude,
  );
  if (!point) return null;
  return {
    ...point,
    name: locationText(source.name),
    address: locationText(source.address) ?? locationText(source.caption),
    live: Object.keys(staticLocation).length === 0,
  };
}

function extractText(message: Record<string, unknown>): string {
  const content = unwrapEvolutionMessage(message);
  if (typeof content.conversation === "string" && content.conversation.trim()) {
    return content.conversation.trim();
  }
  const extended = asRecord(content.extendedTextMessage);
  if (typeof extended.text === "string" && extended.text.trim()) {
    return extended.text.trim();
  }
  const image = asRecord(content.imageMessage);
  if (typeof image.caption === "string" && image.caption.trim()) {
    return image.caption.trim();
  }
  const video = asRecord(content.videoMessage);
  if (typeof video.caption === "string" && video.caption.trim()) {
    return video.caption.trim();
  }
  const buttons = asRecord(content.buttonsResponseMessage);
  if (typeof buttons.selectedDisplayText === "string") {
    return buttons.selectedDisplayText.trim();
  }
  const list = asRecord(content.listResponseMessage);
  if (typeof list.title === "string") {
    return list.title.trim();
  }
  const location = extractEvolutionLocation(content);
  if (location) {
    return [location.name, location.address, `${location.latitude}, ${location.longitude}`]
      .filter((value): value is string => Boolean(value))
      .join("\n");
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
    const location = extractEvolutionLocation(message);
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
      ...(location
        ? {
            latitude: location.latitude,
            longitude: location.longitude,
            locationName: location.name,
            locationAddress: location.address,
            liveLocation: location.live,
          }
        : {}),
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
                input.message.latitude != null && input.message.longitude != null
                  ? {
                      from: input.message.from,
                      id: input.message.messageId,
                      timestamp: input.message.timestamp,
                      type: "location",
                      location: {
                        latitude: input.message.latitude,
                        longitude: input.message.longitude,
                        ...(input.message.locationName ? { name: input.message.locationName } : {}),
                        ...(input.message.locationAddress ? { address: input.message.locationAddress } : {}),
                      },
                    }
                  : {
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

export type EvolutionDeliveryStatus = "sent" | "delivered" | "read" | "failed";

export type EvolutionNormalizedStatus = {
  messageId: string;
  status: EvolutionDeliveryStatus;
  timestamp: string;
  recipientId: string | null;
};

function mapEvolutionDeliveryStatus(raw: unknown): EvolutionDeliveryStatus | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    if (raw === 0) return "failed";
    if (raw === 2 || raw === 1) return "sent";
    if (raw === 3) return "delivered";
    if (raw === 4 || raw === 5) return "read";
    return null;
  }
  const value = String(raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");
  if (!value) return null;
  if (value === "ERROR" || value === "FAILED") return "failed";
  if (value === "PENDING" || value === "SERVER_ACK" || value === "SENT") return "sent";
  if (value === "DELIVERY_ACK" || value === "DELIVERED") return "delivered";
  if (value === "READ" || value === "PLAYED") return "read";
  return null;
}

function readEvolutionStatusMessageId(item: Record<string, unknown>): string {
  const key = asRecord(item.key);
  return String(item.keyId ?? key.id ?? item.messageId ?? item.id ?? "").trim();
}

/** Extract outbound delivery/read receipts from an Evolution webhook body. */
export function parseEvolutionDeliveryStatuses(
  payload: Record<string, unknown>,
): EvolutionNormalizedStatus[] {
  const event = String(payload.event ?? payload.Event ?? "").toLowerCase();
  if (!event.includes("messages.update") && !event.includes("messages_update")) {
    return [];
  }

  const data = payload.data ?? payload;
  const candidates: Record<string, unknown>[] = [];
  if (Array.isArray(data)) {
    for (const item of data) {
      if (item && typeof item === "object") candidates.push(asRecord(item));
    }
  } else {
    const record = asRecord(data);
    if (Array.isArray(record.messages)) {
      for (const item of record.messages) {
        if (item && typeof item === "object") candidates.push(asRecord(item));
      }
    } else {
      candidates.push(record);
    }
  }

  const out: EvolutionNormalizedStatus[] = [];
  for (const item of candidates) {
    const key = asRecord(item.key);
    const fromMe = item.fromMe ?? key.fromMe;
    // Delivery receipts for our outbound WhatsApp messages are fromMe.
    if (fromMe === false) continue;
    const messageId = readEvolutionStatusMessageId(item);
    const status = mapEvolutionDeliveryStatus(item.status ?? asRecord(item.update).status);
    if (!messageId || !status) continue;
    const remoteJid = String(item.remoteJid ?? key.remoteJid ?? "");
    const tsRaw = item.messageTimestamp ?? item.timestamp ?? Math.floor(Date.now() / 1000);
    out.push({
      messageId,
      status,
      timestamp: String(typeof tsRaw === "number" ? Math.floor(tsRaw) : tsRaw),
      recipientId: remoteJid ? jidToPhone(remoteJid) || null : null,
    });
  }
  return out;
}

/** Build a Meta Cloud API–compatible status webhook for one delivery receipt. */
export function buildMetaShapedWhatsAppStatusWebhook(input: {
  status: EvolutionNormalizedStatus;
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
              statuses: [
                {
                  id: input.status.messageId,
                  status: input.status.status,
                  timestamp: input.status.timestamp,
                  recipient_id: input.status.recipientId ?? "",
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
