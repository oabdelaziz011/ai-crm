import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  deriveEvolutionConnectionStatus,
  evolutionPairingConfirmed,
  selectOutboundWhatsAppConnection,
  type WhatsAppConnectionRecord,
} from "./whatsapp-connection-routing.js";

const COMPANY = "2d27f7fb-c15e-4d60-84e9-1793f36f2172";
const OTHER = "d0000010-0001-4001-8001-000000000002";

function connection(overrides: Partial<WhatsAppConnectionRecord>): WhatsAppConnectionRecord {
  return {
    id: "conn-meta",
    companyId: COMPANY,
    providerType: "meta_cloud",
    phoneNumber: "+201012345989",
    providerAccountId: "1214681355059951",
    connectionStatus: "connected",
    enabled: true,
    isDefault: true,
    webhookConfigured: true,
    lastVerifiedAt: null,
    lastError: null,
    createdAt: null,
    updatedAt: null,
    ...overrides,
  };
}

describe("WhatsApp independent connection routing", () => {
  it("does not treat Evolution as connected until open state and a phone number exist", () => {
    assert.equal(evolutionPairingConfirmed({ connectionState: "open", phoneNumber: null }), false);
    assert.equal(evolutionPairingConfirmed({ connectionState: "connecting", phoneNumber: "201000000000" }), false);
    assert.equal(
      deriveEvolutionConnectionStatus({ enabled: true, connectionState: "close", phoneNumber: null }),
      "disconnected",
    );
    assert.equal(
      deriveEvolutionConnectionStatus({
        enabled: true,
        connectionState: "open",
        phoneNumber: "201111111111",
      }),
      "connected",
    );
  });

  it("keeps Meta as default while Evolution stays independently enabled", () => {
    const selected = selectOutboundWhatsAppConnection({
      companyId: COMPANY,
      connections: [
        connection({}),
        connection({
          id: "conn-evo",
          providerType: "evolution",
          providerAccountId: "valueor_instance",
          phoneNumber: "201111111111",
          isDefault: false,
        }),
      ],
      workflowRoutes: [],
    });
    assert.equal(selected.providerType, "meta_cloud");
    assert.equal(selected.isDefault, true);
  });

  it("routes a workflow to its configured connection without switching providers", () => {
    const selected = selectOutboundWhatsAppConnection({
      companyId: COMPANY,
      connections: [
        connection({}),
        connection({
          id: "conn-evo",
          providerType: "evolution",
          providerAccountId: "valueor_instance",
          isDefault: false,
        }),
      ],
      workflowRoutes: [{ workflowKey: "appointment_reminder", connectionId: "conn-evo" }],
      workflowKey: "appointment_reminder",
    });
    assert.equal(selected.id, "conn-evo");
    assert.equal(selected.providerType, "evolution");
  });

  it("refuses another company's connection and does not fall back", () => {
    assert.throws(
      () =>
        selectOutboundWhatsAppConnection({
          companyId: COMPANY,
          connections: [
            connection({}),
            connection({
              id: "other-meta",
              companyId: OTHER,
              providerAccountId: "999",
            }),
          ],
          workflowRoutes: [],
          connectionId: "other-meta",
        }),
      /not found for this company/,
    );
  });

  it("fails closed when the selected connection is disconnected", () => {
    assert.throws(
      () =>
        selectOutboundWhatsAppConnection({
          companyId: COMPANY,
          connections: [
            connection({}),
            connection({
              id: "conn-evo",
              providerType: "evolution",
              connectionStatus: "disconnected",
              isDefault: false,
            }),
          ],
          workflowRoutes: [],
          connectionId: "conn-evo",
        }),
      /not connected/,
    );
  });

  it("fails closed when the workflow connection is disconnected", () => {
    assert.throws(
      () =>
        selectOutboundWhatsAppConnection({
          companyId: COMPANY,
          connections: [
            connection({}),
            connection({
              id: "conn-evo",
              providerType: "evolution",
              connectionStatus: "disconnected",
              isDefault: false,
            }),
          ],
          workflowRoutes: [{ workflowKey: "appointment_reminder", connectionId: "conn-evo" }],
          workflowKey: "appointment_reminder",
        }),
      /unavailable/,
    );
  });

  it("fails closed when the workflow connection is disabled", () => {
    assert.throws(
      () =>
        selectOutboundWhatsAppConnection({
          companyId: COMPANY,
          connections: [
            connection({}),
            connection({
              id: "conn-evo",
              providerType: "evolution",
              enabled: false,
              isDefault: false,
            }),
          ],
          workflowRoutes: [{ workflowKey: "notification", connectionId: "conn-evo" }],
          workflowKey: "notification",
        }),
      /unavailable/,
    );
  });
});
