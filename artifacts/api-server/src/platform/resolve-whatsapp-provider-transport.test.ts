import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { WhatsAppTransport } from "@login-app/lib/notifications/providers/whatsapp/types/whatsapp-types";
import {
  EvolutionWhatsAppActiveProviderError,
  resolveWhatsAppProviderTransport,
  WhatsAppActiveProviderResolutionError,
  type ResolveWhatsAppProviderTransportDeps,
} from "./resolve-whatsapp-provider-transport.js";

const COMPANY = "d0000010-0001-4001-8001-000000000002";
const client = {} as SupabaseClient;

function metaTransport(): WhatsAppTransport {
  return { provider: "meta_cloud", send: async () => ({ messageId: null, provider: "meta_cloud" }), healthCheck: async () => ({ ok: true, latencyMs: 0, provider: "meta_cloud", detail: null }) };
}

function evoTransport(): WhatsAppTransport {
  return { provider: "evolution_api", send: async () => ({ messageId: "e1", provider: "evolution_api" }), healthCheck: async () => ({ ok: true, latencyMs: 0, provider: "evolution_api", detail: null }) };
}

function baseDeps(overrides: Partial<ResolveWhatsAppProviderTransportDeps> = {}): ResolveWhatsAppProviderTransportDeps {
  return {
    getActiveWhatsAppProvider: async () => "meta_cloud",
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
    createMetaTransport: metaTransport,
    createEvolutionTransport: () => evoTransport(),
    ...overrides,
  };
}

describe("resolveWhatsAppProviderTransport — fail closed on Evolution", () => {
  it("returns Meta when active provider is meta_cloud", async () => {
    const transport = await resolveWhatsAppProviderTransport(client, COMPANY, baseDeps());
    assert.equal(transport.provider, "meta_cloud");
  });

  it("does NOT invent Meta when active provider is none", async () => {
    let metaCreated = 0;
    await assert.rejects(
      () =>
        resolveWhatsAppProviderTransport(
          client,
          COMPANY,
          baseDeps({
            getActiveWhatsAppProvider: async () => "none",
            createMetaTransport: () => {
              metaCreated += 1;
              return metaTransport();
            },
          }),
        ),
      WhatsAppActiveProviderResolutionError,
    );
    assert.equal(metaCreated, 0);
  });

  it("returns Evolution when active provider is evolution_api and credentials exist", async () => {
    const transport = await resolveWhatsAppProviderTransport(
      client,
      COMPANY,
      baseDeps({ getActiveWhatsAppProvider: async () => "evolution_api" }),
    );
    assert.equal(transport.provider, "evolution_api");
  });

  it("does NOT silent-fall-back to Meta when Evolution is active but instance is missing", async () => {
    await assert.rejects(
      () =>
        resolveWhatsAppProviderTransport(
          client,
          COMPANY,
          baseDeps({
            getActiveWhatsAppProvider: async () => "evolution_api",
            loadEvolutionSettings: async () => ({
              companyId: COMPANY,
              enabled: true,
              instanceName: "",
              instanceToken: "",
              connectionState: "close",
              phoneNumber: null,
              lastError: null,
            }),
          }),
        ),
      (error: unknown) => {
        assert.ok(error instanceof EvolutionWhatsAppActiveProviderError);
        assert.match(error.message, /not sent via Meta/i);
        assert.equal(error.activeProvider, "evolution_api");
        return true;
      },
    );
  });

  it("does NOT silent-fall-back to Meta when Evolution is active but API key is missing", async () => {
    await assert.rejects(
      () =>
        resolveWhatsAppProviderTransport(
          client,
          COMPANY,
          baseDeps({
            getActiveWhatsAppProvider: async () => "evolution_api",
            resolveEvolutionApiKey: () => "",
          }),
        ),
      EvolutionWhatsAppActiveProviderError,
    );
  });

  it("does NOT silent-fall-back to Meta when Evolution is active but feature flag is off", async () => {
    await assert.rejects(
      () =>
        resolveWhatsAppProviderTransport(
          client,
          COMPANY,
          baseDeps({
            getActiveWhatsAppProvider: async () => "evolution_api",
            isEvolutionWhatsAppEnabled: () => false,
          }),
        ),
      (error: unknown) => {
        assert.ok(error instanceof EvolutionWhatsAppActiveProviderError);
        assert.match(error.message, /EVOLUTION_WHATSAPP_ENABLED is off/i);
        return true;
      },
    );
  });

  it("does NOT silent-fall-back to Meta when Evolution settings load throws", async () => {
    await assert.rejects(
      () =>
        resolveWhatsAppProviderTransport(
          client,
          COMPANY,
          baseDeps({
            getActiveWhatsAppProvider: async () => "evolution_api",
            loadEvolutionSettings: async () => {
              throw new Error("db unavailable");
            },
          }),
        ),
      (error: unknown) => {
        assert.ok(error instanceof EvolutionWhatsAppActiveProviderError);
        assert.match(error.message, /safe to retry/i);
        return true;
      },
    );
  });

  it("EvolutionWhatsAppActiveProviderError is not WhatsAppProviderRejectedError (queue remains retryable)", async () => {
    const { WhatsAppProviderRejectedError } = await import(
      "@login-app/lib/notifications/providers/whatsapp/adapter/meta-whatsapp-transport"
    );
    const err = new EvolutionWhatsAppActiveProviderError("test");
    assert.equal(err instanceof WhatsAppProviderRejectedError, false);
    assert.equal(err.name, "EvolutionWhatsAppActiveProviderError");
  });

  it("provider RPC failure does not dispatch Meta or Evolution", async () => {
    let metaCreated = 0;
    let evoCreated = 0;
    await assert.rejects(
      () =>
        resolveWhatsAppProviderTransport(
          client,
          COMPANY,
          baseDeps({
            getActiveWhatsAppProvider: async () => {
              throw new WhatsAppActiveProviderResolutionError("rpc failed");
            },
            createMetaTransport: () => {
              metaCreated += 1;
              return metaTransport();
            },
            createEvolutionTransport: () => {
              evoCreated += 1;
              return evoTransport();
            },
          }),
        ),
      WhatsAppActiveProviderResolutionError,
    );
    assert.equal(metaCreated, 0);
    assert.equal(evoCreated, 0);
  });

  it("missing companyId does not dispatch", async () => {
    let metaCreated = 0;
    await assert.rejects(
      () =>
        resolveWhatsAppProviderTransport(
          client,
          "",
          baseDeps({
            createMetaTransport: () => {
              metaCreated += 1;
              return metaTransport();
            },
          }),
        ),
      WhatsAppActiveProviderResolutionError,
    );
    assert.equal(metaCreated, 0);
  });

  it("explicit Meta selection uses Meta only", async () => {
    let evoCreated = 0;
    const transport = await resolveWhatsAppProviderTransport(
      client,
      COMPANY,
      baseDeps({
        getActiveWhatsAppProvider: async () => "meta_cloud",
        createEvolutionTransport: () => {
          evoCreated += 1;
          return evoTransport();
        },
      }),
    );
    assert.equal(transport.provider, "meta_cloud");
    assert.equal(evoCreated, 0);
  });
});

