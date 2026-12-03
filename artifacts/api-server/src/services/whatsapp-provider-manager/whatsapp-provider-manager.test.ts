import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  evaluateEvolutionReadiness,
  evaluateMetaReadiness,
  normalizeActiveProvider,
} from "./whatsapp-provider-manager.js";

describe("WhatsApp provider manager readiness", () => {
  it("normalizes unknown active provider to none", () => {
    assert.equal(normalizeActiveProvider("meta_cloud"), "meta_cloud");
    assert.equal(normalizeActiveProvider("evolution_api"), "evolution_api");
    assert.equal(normalizeActiveProvider("none"), "none");
    assert.equal(normalizeActiveProvider(null), "none");
    assert.equal(normalizeActiveProvider("twilio"), "none");
  });

  it("Evolution open + enabled + instance + key is ready/connected", () => {
    const result = evaluateEvolutionReadiness({
      featureEnabled: true,
      enabled: true,
      connectionState: "open",
      instanceName: "inst",
      hasApiKey: true,
      lastError: null,
    });
    assert.equal(result.ready, true);
    assert.equal(result.status, "connected");
  });

  it("Evolution connecting is not ready", () => {
    const result = evaluateEvolutionReadiness({
      featureEnabled: true,
      enabled: true,
      connectionState: "connecting",
      instanceName: "inst",
      hasApiKey: true,
      lastError: null,
    });
    assert.equal(result.ready, false);
    assert.equal(result.status, "connecting");
  });

  it("rejects activating Evolution when closed", () => {
    const result = evaluateEvolutionReadiness({
      featureEnabled: true,
      enabled: false,
      connectionState: "close",
      instanceName: "inst",
      hasApiKey: true,
      lastError: null,
    });
    assert.equal(result.ready, false);
    assert.equal(result.status, "disconnected");
  });

  it("Meta expired token is expired not connected", () => {
    const result = evaluateMetaReadiness({
      enabled: true,
      phoneNumberId: "pn",
      hasAccessToken: true,
      tokenStatus: "expired",
      coexistence: false,
    });
    assert.equal(result.ready, false);
    assert.equal(result.status, "expired");
  });

  it("Meta complete credentials are ready", () => {
    const result = evaluateMetaReadiness({
      enabled: true,
      phoneNumberId: "pn",
      hasAccessToken: true,
      tokenStatus: "valid",
      coexistence: false,
    });
    assert.equal(result.ready, true);
    assert.equal(result.status, "connected");
  });

  it("incomplete Meta credentials are failed when partially present", () => {
    const result = evaluateMetaReadiness({
      enabled: true,
      phoneNumberId: "pn",
      hasAccessToken: false,
      tokenStatus: "missing",
      coexistence: true,
    });
    assert.equal(result.ready, false);
    assert.equal(result.status, "failed");
  });

  it("stale Evolution selection while unpaired is not ready — activation blocked", () => {
    // Mirrors DEMO after disconnect without clearing active (pre-reconcile).
    const evo = evaluateEvolutionReadiness({
      featureEnabled: true,
      enabled: false,
      connectionState: "close",
      instanceName: "valueor_demo",
      hasApiKey: true,
      lastError: null,
    });
    assert.equal(evo.ready, false);
    assert.equal(evo.status, "disconnected");
    // Messaging availability with active=evolution_api but unready must be false.
    const messagingAvailable = evo.ready; // active===evolution_api && ready
    assert.equal(messagingAvailable, false);
  });

  it("active=none with no ready providers keeps messaging unavailable", () => {
    const evo = evaluateEvolutionReadiness({
      featureEnabled: true,
      enabled: false,
      connectionState: "close",
      instanceName: "x",
      hasApiKey: true,
      lastError: null,
    });
    const meta = evaluateMetaReadiness({
      enabled: false,
      phoneNumberId: null,
      hasAccessToken: false,
      tokenStatus: null,
      coexistence: false,
    });
    const active = normalizeActiveProvider("none");
    const messagingAvailable =
      (active === "evolution_api" && evo.ready) || (active === "meta_cloud" && meta.ready);
    assert.equal(active, "none");
    assert.equal(messagingAvailable, false);
    assert.equal(evo.ready || meta.ready, false);
  });
});
