import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isCommunicationEventOrTemplateKey,
  localizeCommunicationChannel,
  localizeCommunicationRecipient,
  localizeCommunicationStatus,
  localizeCommunicationTemplate,
  resolveDisplayTemplateKey,
} from "@/lib/communication/utilities/communication-localize";

const catalog: Record<string, string> = {
  "communication.channels.whatsapp": "WhatsApp",
  "communication.channels.inApp": "In-app notification",
  "communication.channels.unknown": "Unknown channel",
  "communication.statuses.queued": "Queued",
  "communication.statuses.failed": "Failed",
  "communication.history.recipientInternal": "Internal / system",
  "notifications.platform.events.customer_created": "Customer created",
  "communication.templates.bookingCreated.title": "Booking Created",
};

const t = (key: string) => catalog[key] ?? key;

describe("communication-localize", () => {
  it("localizes channels including in_app", () => {
    assert.equal(localizeCommunicationChannel(t, "in_app"), "In-app notification");
    assert.equal(localizeCommunicationChannel(t, "whatsapp"), "WhatsApp");
  });

  it("localizes statuses", () => {
    assert.equal(localizeCommunicationStatus(t, "queued"), "Queued");
    assert.equal(localizeCommunicationStatus(t, "failed"), "Failed");
  });

  it("localizes template and notification event keys", () => {
    assert.equal(localizeCommunicationTemplate(t, "customer_created"), "Customer created");
    assert.equal(localizeCommunicationTemplate(t, "booking_created"), "Booking Created");
  });

  it("treats event keys as internal recipients", () => {
    assert.equal(isCommunicationEventOrTemplateKey("customer_created"), true);
    assert.equal(localizeCommunicationRecipient(t, "customer_created", ""), "Internal / system");
    assert.equal(resolveDisplayTemplateKey("", "customer_created"), "customer_created");
  });
});
