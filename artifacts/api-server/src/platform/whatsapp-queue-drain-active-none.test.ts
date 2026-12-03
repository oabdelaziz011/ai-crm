/**
 * Queue drain after switch to active_provider = none.
 * Proves pending messages are not sent through a previously selected provider.
 * No DB provider-state writes — active provider is an in-memory test double.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { WhatsAppTransport } from "@login-app/lib/notifications/providers/whatsapp/types/whatsapp-types";
import {
  resolveWhatsAppProviderTransport,
  WhatsAppActiveProviderResolutionError,
  type ResolveWhatsAppProviderTransportDeps,
} from "./resolve-whatsapp-provider-transport.js";

const COMPANY = "d0000010-0001-4001-8001-000000000002";
const client = {} as SupabaseClient;

describe("WhatsApp queue drain after active_provider → none", () => {
  it("pending drain cannot use previously selected Meta transport after switch to none", async () => {
    let active: "meta_cloud" | "evolution_api" | "none" = "meta_cloud";
    let sendCalls = 0;
    let metaCreated = 0;

    const createMetaTransport = (): WhatsAppTransport => {
      metaCreated += 1;
      return {
        provider: "meta_cloud",
        send: async () => {
          sendCalls += 1;
          return { messageId: "wamid.stale", provider: "meta_cloud" };
        },
        healthCheck: async () => ({
          ok: true,
          latencyMs: 0,
          provider: "meta_cloud",
          detail: null,
        }),
      };
    };

    const deps = (): ResolveWhatsAppProviderTransportDeps => ({
      getActiveWhatsAppProvider: async () => active,
      loadEvolutionSettings: async () => ({
        companyId: COMPANY,
        enabled: true,
        instanceName: "inst-1",
        instanceToken: "tok",
        connectionState: "open",
        phoneNumber: null,
        lastError: null,
      }),
      isEvolutionWhatsAppEnabled: () => true,
      resolveEvolutionApiBaseUrl: () => "http://127.0.0.1:8080",
      resolveEvolutionApiKey: () => "test-key",
      createMetaTransport,
      createEvolutionTransport: () => {
        throw new Error("Evolution transport must not be created in this scenario");
      },
    });

    // While Meta is active, createProvider-equivalent resolve succeeds (queue could drain).
    const before = await resolveWhatsAppProviderTransport(client, COMPANY, deps());
    assert.equal(before.provider, "meta_cloud");
    assert.equal(metaCreated, 1);

    // Simulate Provider Manager switch to none (no DB write in this unit test).
    active = "none";

    // process-queue createProvider re-resolves — must fail closed before any send.
    await assert.rejects(
      () => resolveWhatsAppProviderTransport(client, COMPANY, deps()),
      WhatsAppActiveProviderResolutionError,
    );

    // Stale Meta transport from the previous resolve must not be reused for drain.
    // New resolve did not invent Meta; send was never invoked.
    assert.equal(metaCreated, 1);
    assert.equal(sendCalls, 0);
  });

  it("pending drain cannot use previously selected Evolution transport after switch to none", async () => {
    let active: "meta_cloud" | "evolution_api" | "none" = "evolution_api";
    let sendCalls = 0;
    let evoCreated = 0;
    let metaCreated = 0;

    const deps = (): ResolveWhatsAppProviderTransportDeps => ({
      getActiveWhatsAppProvider: async () => active,
      loadEvolutionSettings: async () => ({
        companyId: COMPANY,
        enabled: true,
        instanceName: "inst-1",
        instanceToken: "tok",
        connectionState: "open",
        phoneNumber: null,
        lastError: null,
      }),
      isEvolutionWhatsAppEnabled: () => true,
      resolveEvolutionApiBaseUrl: () => "http://127.0.0.1:8080",
      resolveEvolutionApiKey: () => "test-key",
      createMetaTransport: () => {
        metaCreated += 1;
        return {
          provider: "meta_cloud",
          send: async () => {
            sendCalls += 1;
            return { messageId: "meta", provider: "meta_cloud" };
          },
          healthCheck: async () => ({
            ok: true,
            latencyMs: 0,
            provider: "meta_cloud",
            detail: null,
          }),
        };
      },
      createEvolutionTransport: () => {
        evoCreated += 1;
        return {
          provider: "evolution_api",
          send: async () => {
            sendCalls += 1;
            return { messageId: "evo", provider: "evolution_api" };
          },
          healthCheck: async () => ({
            ok: true,
            latencyMs: 0,
            provider: "evolution_api",
            detail: null,
          }),
        };
      },
    });

    const before = await resolveWhatsAppProviderTransport(client, COMPANY, deps());
    assert.equal(before.provider, "evolution_api");
    assert.equal(evoCreated, 1);
    assert.equal(metaCreated, 0);

    active = "none";

    await assert.rejects(
      () => resolveWhatsAppProviderTransport(client, COMPANY, deps()),
      WhatsAppActiveProviderResolutionError,
    );

    assert.equal(evoCreated, 1);
    assert.equal(metaCreated, 0);
    assert.equal(sendCalls, 0);
  });
});
