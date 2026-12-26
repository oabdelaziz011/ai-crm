import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EvolutionApiClient } from "./evolution-api-client.js";
import {
  connectEvolutionWhatsApp,
  disconnectEvolutionWhatsApp,
  getEvolutionWhatsAppStatus,
  setActiveWhatsAppProvider,
  type EvolutionWhatsAppSettingsRow,
} from "./evolution-whatsapp-service.js";

/**
 * Mocked Evolution QR lifecycle — instance create ≠ Connected.
 * Real provider pairing requires a physical WhatsApp scan (documented separately).
 */

type Store = {
  settings: EvolutionWhatsAppSettingsRow | null;
  activeProvider: "meta_cloud" | "evolution_api" | "none";
  metaCredentialsIntact: boolean;
  channelId: string;
};

function createChainable(result: { data: unknown; error: null }) {
  const self: Record<string, unknown> = {};
  const ret = () => self;
  for (const m of [
    "select",
    "eq",
    "is",
    "order",
    "limit",
    "update",
    "insert",
    "upsert",
  ]) {
    self[m] = ret;
  }
  self.maybeSingle = async () => result;
  self.single = async () => result;
  self.then = undefined;
  // Thenable for await client.from(...).update(...)
  self.then = (resolve: (value: typeof result) => unknown) => Promise.resolve(result).then(resolve);
  return Object.assign(
    Promise.resolve(result),
    self,
  );
}

function createFakeClient(store: Store): SupabaseClient {
  return {
    from(table: string) {
      if (table === "company_evolution_whatsapp_settings") {
        return {
          select() {
            return {
              eq() {
                return {
                  async maybeSingle() {
                    if (!store.settings) return { data: null, error: null };
                    const s = store.settings;
                    return {
                      data: {
                        company_id: s.companyId,
                        enabled: s.enabled,
                        instance_name: s.instanceName,
                        instance_token: s.instanceToken,
                        connection_state: s.connectionState,
                        phone_number: s.phoneNumber,
                        last_error: s.lastError,
                      },
                      error: null,
                    };
                  },
                };
              },
            };
          },
          async upsert(row: Record<string, unknown>) {
            store.settings = {
              companyId: String(row.company_id),
              enabled: Boolean(row.enabled),
              instanceName: String(row.instance_name ?? ""),
              instanceToken: String(row.instance_token ?? ""),
              connectionState:
                row.connection_state === "open" || row.connection_state === "connecting"
                  ? row.connection_state
                  : "close",
              phoneNumber: typeof row.phone_number === "string" ? row.phone_number : null,
              lastError: typeof row.last_error === "string" ? row.last_error : null,
            };
            return { error: null };
          },
        };
      }
      if (table === "company_channels") {
        return {
          select() {
            return {
              eq() {
                return {
                  is() {
                    return {
                      order() {
                        return {
                          limit() {
                            return Promise.resolve({
                              data: [
                                {
                                  id: store.channelId,
                                  is_enabled: true,
                                  provider: "evolution_api",
                                  configuration: {},
                                  communication_channel: { key: "whatsapp" },
                                },
                              ],
                              error: null,
                            });
                          },
                          async maybeSingle() {
                            return { data: { id: store.channelId }, error: null };
                          },
                        };
                      },
                      limit() {
                        return {
                          async maybeSingle() {
                            return { data: { id: store.channelId }, error: null };
                          },
                        };
                      },
                    };
                  },
                };
              },
            };
          },
          update() {
            return {
              eq() {
                return Promise.resolve({ error: null });
              },
            };
          },
          insert() {
            return {
              select() {
                return {
                  async single() {
                    return { data: { id: store.channelId }, error: null };
                  },
                };
              },
            };
          },
        };
      }
      if (table === "communication_channels") {
        return createChainable({ data: { id: "catalog-wa" }, error: null });
      }
      if (table === "company_whatsapp_settings") {
        // Disconnect must not invent a connected Meta default from this fake.
        return createChainable({ data: null, error: null });
      }
      if (table === "company_whatsapp_connections" || table === "company_whatsapp_workflow_routes") {
        return createChainable({ data: [], error: null });
      }
      throw new Error(`unexpected table ${table}`);
    },
    async rpc(name: string, args: Record<string, unknown>) {
      if (name === "get_company_whatsapp_active_provider") {
        return { data: store.activeProvider, error: null };
      }
      if (name === "set_company_whatsapp_active_provider") {
        store.activeProvider =
          args.p_provider === "evolution_api"
            ? "evolution_api"
            : args.p_provider === "none"
              ? "none"
              : "meta_cloud";
        return { data: store.activeProvider, error: null };
      }
      return { data: null, error: { message: `unexpected rpc ${name}` } };
    },
  } as unknown as SupabaseClient;
}

function createFakeEvo(state: {
  createState: "connecting" | "open";
  qr: string | null;
  connectionState: "close" | "connecting" | "open";
}): EvolutionApiClient {
  return {
    async createInstance() {
      return {
        instanceName: "evo-company",
        instanceToken: "tok",
        state: state.createState,
        qrcodeBase64: state.qr,
      };
    },
    async connect() {
      return { state: state.connectionState, qrcodeBase64: state.qr };
    },
    async connectionState() {
      return state.connectionState;
    },
    async setWebhook() {
      return;
    },
    async logout() {
      state.connectionState = "close";
    },
  } as unknown as EvolutionApiClient;
}

const env = {
  EVOLUTION_WHATSAPP_ENABLED: "true",
  EVOLUTION_API_KEY: "k",
  EVOLUTION_API_BASE_URL: "http://evo.test",
} as NodeJS.ProcessEnv;

describe("Evolution WhatsApp QR lifecycle (mocked)", () => {
  it("instance creation with QR leaves connectionState connecting — not Connected", async () => {
    const store: Store = {
      settings: null,
      activeProvider: "meta_cloud",
      metaCredentialsIntact: true,
      channelId: "ch-evo-1",
    };
    const result = await connectEvolutionWhatsApp({
      client: createFakeClient(store),
      companyId: "company-a",
      env,
      evo: createFakeEvo({
        createState: "connecting",
        qr: "data:image/png;base64,AAA",
        connectionState: "connecting",
      }),
    });

    assert.equal(result.connectionState, "connecting");
    assert.ok(result.qrcodeBase64);
    assert.notEqual(result.connectionState, "open");
    // Connect/QR must not auto-activate Evolution.
    assert.equal(result.activeProvider, "meta_cloud");
    assert.equal(store.activeProvider, "meta_cloud");
    assert.equal(store.metaCredentialsIntact, true);
  });

  it("status reflects open only after Evolution reports open (pairing confirmed)", async () => {
    const store: Store = {
      settings: {
        companyId: "company-a",
        enabled: true,
        instanceName: "evo-company",
        instanceToken: "tok",
        connectionState: "connecting",
        phoneNumber: null,
        lastError: null,
      },
      activeProvider: "evolution_api",
      metaCredentialsIntact: true,
      channelId: "ch-evo-1",
    };
    const status = await getEvolutionWhatsAppStatus({
      client: createFakeClient(store),
      companyId: "company-a",
      env,
      evo: createFakeEvo({
        createState: "connecting",
        qr: null,
        connectionState: "open",
      }),
    });
    assert.equal(status.connectionState, "open");
    assert.equal(status.qrcodeBase64, null);
    assert.equal(status.activeProvider, "evolution_api");
  });

  it("disconnect closes Evolution session without wiping Meta credential flag", async () => {
    const store: Store = {
      settings: {
        companyId: "company-a",
        enabled: true,
        instanceName: "evo-company",
        instanceToken: "tok",
        connectionState: "open",
        phoneNumber: "+201000000000",
        lastError: null,
      },
      activeProvider: "evolution_api",
      metaCredentialsIntact: true,
      channelId: "ch-evo-1",
    };
    await disconnectEvolutionWhatsApp({
      client: createFakeClient(store),
      companyId: "company-a",
      env,
      evo: createFakeEvo({
        createState: "open",
        qr: null,
        connectionState: "open",
      }),
    });
    assert.equal(store.settings?.connectionState, "close");
    assert.equal(store.settings?.enabled, false);
    assert.equal(store.settings?.instanceName, "evo-company");
    assert.equal(store.metaCredentialsIntact, true);
    // Disconnecting the active Evolution provider clears the routing selector.
    assert.equal(store.activeProvider, "none");
  });

  it("switching active provider Meta↔Evolution does not clear Evolution instance name", async () => {
    const store: Store = {
      settings: {
        companyId: "company-a",
        enabled: true,
        instanceName: "evo-company",
        instanceToken: "tok",
        connectionState: "open",
        phoneNumber: null,
        lastError: null,
      },
      activeProvider: "evolution_api",
      metaCredentialsIntact: true,
      channelId: "ch-evo-1",
    };
    const client = createFakeClient(store);
    await setActiveWhatsAppProvider(client, "company-a", "meta_cloud");
    assert.equal(store.activeProvider, "meta_cloud");
    assert.equal(store.settings?.instanceName, "evo-company");
    assert.equal(store.metaCredentialsIntact, true);
    await setActiveWhatsAppProvider(client, "company-a", "evolution_api");
    assert.equal(store.activeProvider, "evolution_api");
    assert.equal(store.settings?.instanceName, "evo-company");
  });
});
