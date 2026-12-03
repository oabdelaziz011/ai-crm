import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  getActiveWhatsAppProvider,
  WhatsAppActiveProviderResolutionError,
} from "./evolution-whatsapp-service.js";

describe("getActiveWhatsAppProvider — no Meta soft-default on RPC failure", () => {
  it("returns meta_cloud when RPC succeeds with meta_cloud", async () => {
    const client = {
      async rpc() {
        return { data: "meta_cloud", error: null };
      },
    } as unknown as SupabaseClient;
    assert.equal(await getActiveWhatsAppProvider(client, "company-a"), "meta_cloud");
  });

  it("returns evolution_api when RPC succeeds with evolution value", async () => {
    const client = {
      async rpc() {
        return { data: "evolution_api", error: null };
      },
    } as unknown as SupabaseClient;
    assert.equal(await getActiveWhatsAppProvider(client, "company-a"), "evolution_api");
  });

  it("returns none when RPC succeeds with none or null (no Meta invent)", async () => {
    const noneClient = {
      async rpc() {
        return { data: "none", error: null };
      },
    } as unknown as SupabaseClient;
    assert.equal(await getActiveWhatsAppProvider(noneClient, "company-a"), "none");

    const nullClient = {
      async rpc() {
        return { data: null, error: null };
      },
    } as unknown as SupabaseClient;
    assert.equal(await getActiveWhatsAppProvider(nullClient, "company-a"), "none");
  });

  it("throws WhatsAppActiveProviderResolutionError on RPC error — does not return meta_cloud", async () => {
    const client = {
      async rpc() {
        return { data: null, error: { message: "function does not exist" } };
      },
    } as unknown as SupabaseClient;
    await assert.rejects(
      () => getActiveWhatsAppProvider(client, "company-a"),
      (error: unknown) => {
        assert.ok(error instanceof WhatsAppActiveProviderResolutionError);
        assert.match(error.message, /not dispatched|retry/i);
        assert.equal(error.code, "WHATSAPP_ACTIVE_PROVIDER_RESOLUTION_FAILED");
        return true;
      },
    );
  });
});
