import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { WhatsAppTransport } from "@/lib/notifications/providers/whatsapp/types/whatsapp-types";
import {
  CompanyWhatsAppProviderResolutionError,
  resolveCompanyWhatsAppTransport,
} from "./resolve-company-whatsapp-transport";

const COMPANY = "d0000010-0001-4001-8001-000000000002";

function meta(): WhatsAppTransport {
  return {
    provider: "meta_cloud",
    send: async () => ({ messageId: null, provider: "meta_cloud" }),
    healthCheck: async () => ({ ok: true, latencyMs: 0, provider: "meta_cloud", detail: null }),
  };
}

function evo(): WhatsAppTransport {
  return {
    provider: "evolution_api",
    send: async () => ({ messageId: "e1", provider: "evolution_api" }),
    healthCheck: async () => ({ ok: true, latencyMs: 0, provider: "evolution_api", detail: null }),
  };
}

function clientWith(active: string | null, queryError: string | null, instanceName = "inst"): SupabaseClient {
  const connection =
    active === "evolution_api"
      ? { provider_type: "evolution", enabled: true, is_default: true, connection_status: "connected" }
      : active === "meta_cloud"
        ? { provider_type: "meta_cloud", enabled: true, is_default: true, connection_status: "connected" }
        : null;
  return {
    from(table: string) {
      return {
        select() {
          const query = {
            eq() {
              return query;
            },
            async maybeSingle() {
              if (queryError) return { data: null, error: { message: queryError } };
              if (table === "company_whatsapp_connections") return { data: connection, error: null };
              return { data: { instance_name: instanceName }, error: null };
            },
          };
          return query;
        },
      };
    },
  } as unknown as SupabaseClient;
}

describe("resolveCompanyWhatsAppTransport — login-app fail closed", () => {
  it("uses Evolution when active and healthy", async () => {
    const transport = await resolveCompanyWhatsAppTransport(clientWith("evolution_api", null), COMPANY, {
      env: { EVOLUTION_WHATSAPP_ENABLED: "true", EVOLUTION_API_KEY: "k" } as NodeJS.ProcessEnv,
      createMetaTransport: meta,
      createEvolutionTransport: () => evo(),
    });
    assert.equal(transport.provider, "evolution_api");
  });

  it("uses Meta when explicitly selected", async () => {
    let evoCreated = 0;
    const transport = await resolveCompanyWhatsAppTransport(clientWith("meta_cloud", null), COMPANY, {
      env: { EVOLUTION_WHATSAPP_ENABLED: "true", EVOLUTION_API_KEY: "k" } as NodeJS.ProcessEnv,
      createMetaTransport: meta,
      createEvolutionTransport: () => {
        evoCreated += 1;
        return evo();
      },
    });
    assert.equal(transport.provider, "meta_cloud");
    assert.equal(evoCreated, 0);
  });

  it("connection lookup failure does not create Meta transport", async () => {
    let metaCreated = 0;
    await assert.rejects(
      () =>
        resolveCompanyWhatsAppTransport(clientWith(null, "boom"), COMPANY, {
          createMetaTransport: () => {
            metaCreated += 1;
            return meta();
          },
        }),
      CompanyWhatsAppProviderResolutionError,
    );
    assert.equal(metaCreated, 0);
  });

  it("Evolution incomplete config does not create Meta transport", async () => {
    let metaCreated = 0;
    await assert.rejects(
      () =>
        resolveCompanyWhatsAppTransport(clientWith("evolution_api", null, ""), COMPANY, {
          env: { EVOLUTION_WHATSAPP_ENABLED: "true", EVOLUTION_API_KEY: "k" } as NodeJS.ProcessEnv,
          createMetaTransport: () => {
            metaCreated += 1;
            return meta();
          },
          createEvolutionTransport: () => evo(),
        }),
      /not sent via Meta/i,
    );
    assert.equal(metaCreated, 0);
  });

  it("active_provider = none blocks createProvider — no Meta invent / no Evolution", async () => {
    let metaCreated = 0;
    let evoCreated = 0;
    await assert.rejects(
      () =>
        resolveCompanyWhatsAppTransport(clientWith("none", null), COMPANY, {
          env: { EVOLUTION_WHATSAPP_ENABLED: "true", EVOLUTION_API_KEY: "k" } as NodeJS.ProcessEnv,
          createMetaTransport: () => {
            metaCreated += 1;
            return meta();
          },
          createEvolutionTransport: () => {
            evoCreated += 1;
            return evo();
          },
        }),
      (error: unknown) =>
        error instanceof CompanyWhatsAppProviderResolutionError &&
        /No connected default WhatsApp connection/i.test(error.message),
    );
    assert.equal(metaCreated, 0);
    assert.equal(evoCreated, 0);
  });

  it("null RPC active provider is treated as none — createProvider fail-closed", async () => {
    let metaCreated = 0;
    await assert.rejects(
      () =>
        resolveCompanyWhatsAppTransport(clientWith(null, null), COMPANY, {
          createMetaTransport: () => {
            metaCreated += 1;
            return meta();
          },
        }),
      CompanyWhatsAppProviderResolutionError,
    );
    assert.equal(metaCreated, 0);
  });
});
