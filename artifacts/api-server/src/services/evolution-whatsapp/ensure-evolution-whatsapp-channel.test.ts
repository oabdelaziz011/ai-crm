import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ensureEvolutionWhatsAppChannel,
  findEnabledWhatsAppCompanyChannelId,
  isMetaOwnedWhatsAppChannelRow,
} from "./ensure-evolution-whatsapp-channel.js";

type ThenableQuery = {
  select: (...args: unknown[]) => ThenableQuery;
  eq: (...args: unknown[]) => ThenableQuery;
  is: (...args: unknown[]) => ThenableQuery;
  order: (...args: unknown[]) => ThenableQuery;
  limit: (...args: unknown[]) => ThenableQuery;
  maybeSingle: () => Promise<{ data: unknown; error: null }>;
  single: () => Promise<{ data: unknown; error: null }>;
  then: Promise<{ data: unknown; error: null }>["then"];
};

function queryResult(data: unknown): ThenableQuery {
  const result = Promise.resolve({ data, error: null });
  const api: ThenableQuery = {
    select: () => api,
    eq: () => api,
    is: () => api,
    order: () => api,
    limit: () => api,
    maybeSingle: async () => ({ data: Array.isArray(data) ? data[0] ?? null : data, error: null }),
    single: async () => ({ data: Array.isArray(data) ? data[0] : data, error: null }),
    then: result.then.bind(result),
  };
  return api;
}

describe("ensureEvolutionWhatsAppChannel Meta preservation", () => {
  it("detects Meta-owned WhatsApp channel rows", () => {
    assert.equal(
      isMetaOwnedWhatsAppChannelRow({
        provider: "meta_cloud",
        configuration: { credentialsSource: "company_whatsapp_settings" },
      }),
      true,
    );
    assert.equal(
      isMetaOwnedWhatsAppChannelRow({
        provider: "evolution_api",
        configuration: { credentialsSource: "company_evolution_whatsapp_settings" },
      }),
      false,
    );
    assert.equal(
      isMetaOwnedWhatsAppChannelRow({
        provider: null,
        configuration: { credentialsSource: "company_whatsapp_settings" },
      }),
      true,
    );
  });

  it("creates a dedicated Evolution channel instead of rewriting Meta", async () => {
    const updates: Array<{ id: string; patch: Record<string, unknown> }> = [];
    const inserts: Array<Record<string, unknown>> = [];
    let companyChannelSelectCount = 0;

    const client = {
      from(table: string) {
        if (table === "company_channels") {
          return {
            select() {
              companyChannelSelectCount += 1;
              if (companyChannelSelectCount === 1) {
                return queryResult([
                  {
                    id: "meta-channel",
                    provider: "meta_cloud",
                    configuration: {
                      credentialsSource: "company_whatsapp_settings",
                      phoneNumberId: "123",
                    },
                    communication_channel: { key: "whatsapp" },
                  },
                ]);
              }
              return queryResult({ id: "meta-channel" });
            },
            update(patch: Record<string, unknown>) {
              return {
                eq(_col: string, id: string) {
                  updates.push({ id, patch });
                  return Promise.resolve({ error: null });
                },
              };
            },
            insert(row: Record<string, unknown>) {
              inserts.push(row);
              return queryResult({ id: "evo-channel" });
            },
          };
        }
        if (table === "communication_channels") {
          return {
            select() {
              return queryResult({ id: "wa-catalog" });
            },
          };
        }
        throw new Error(`unexpected table ${table}`);
      },
    };

    const result = await ensureEvolutionWhatsAppChannel(client as never, {
      companyId: "2d27f7fb-c15e-4d60-84e9-1793f36f2172",
      phoneNumber: "201011404109",
    });
    assert.equal(result.created, true);
    assert.equal(result.companyChannelId, "evo-channel");
    assert.equal(updates.length, 0);
    assert.equal(inserts.length, 1);
    assert.equal(inserts[0]?.provider, "evolution_api");
    assert.equal(inserts[0]?.display_name, "WhatsApp (Evolution)");
  });

  it("does not return the Meta WhatsApp channel for Evolution status", async () => {
    const client = {
      from() {
        return queryResult([
          {
            id: "meta-channel",
            provider: "meta",
            configuration: { credentialsSource: "company_whatsapp_settings" },
            communication_channel: { key: "whatsapp" },
          },
        ]);
      },
    };
    const channelId = await findEnabledWhatsAppCompanyChannelId(client as never, "company-a");
    assert.equal(channelId, null);
  });
});
