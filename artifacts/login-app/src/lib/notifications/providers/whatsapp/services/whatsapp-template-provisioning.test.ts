import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { provisionCompanyWhatsAppTemplates } from "./whatsapp-template-provisioning";
import type { MetaListedWhatsAppTemplate } from "./whatsapp-template-meta-client";

type Row = Record<string, unknown>;

function createFakeClient() {
  const rowsByCompany = new Map<string, Row[]>();
  const client = {
    from(_table: string) {
      return {
        insert() {
          return Promise.resolve({ error: null });
        },
        upsert(payload: Row) {
          const companyId = String(payload.company_id);
          const list = rowsByCompany.get(companyId) ?? [];
          const key = `${payload.purpose_key}|${payload.language_code}`;
          const idx = list.findIndex((r) => `${r.purpose_key}|${r.language_code}` === key);
          const row = {
            id: idx >= 0 ? list[idx]!.id : `id-${companyId}-${list.length + 1}`,
            created_at: "2026-01-01T00:00:00.000Z",
            updated_at: payload.updated_at,
            ...payload,
          };
          if (idx >= 0) list[idx] = row;
          else list.push(row);
          rowsByCompany.set(companyId, list);
          return Promise.resolve({ error: null });
        },
        select() {
          return {
            eq(column: string, value: string) {
              if (column !== "company_id") return this;
              const companyId = value;
              return {
                order() {
                  return Promise.resolve({
                    data: rowsByCompany.get(companyId) ?? [],
                    error: null,
                  });
                },
                eq() {
                  return {
                    then(resolve: (v: unknown) => unknown) {
                      return resolve({ data: rowsByCompany.get(companyId) ?? [], error: null });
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
              return {
                eq() {
                  return {
                    select() {
                      return Promise.resolve({ data: [], error: null });
                    },
                  };
                },
                select() {
                  return Promise.resolve({ data: [], error: null });
                },
              };
            },
          };
        },
      };
    },
  };
  return { client: client as never, rowsByCompany };
}

describe("whatsapp-template-provisioning", () => {
  it("isolates company A and B and reuses existing Meta templates without duplicates", async () => {
    const companyA = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    const companyB = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
    const { client, rowsByCompany } = createFakeClient();

    const listedA: MetaListedWhatsAppTemplate[] = [
      {
        id: "a1",
        name: "valueor_delivery_worker_dispatch",
        language: "en_US",
        status: "APPROVED",
        category: "UTILITY",
      },
    ];

    const fetchCalls: Array<{ method: string; url: string; body?: string }> = [];
    const fetchFn = async (url: string, init?: RequestInit) => {
      const method = String(init?.method ?? "GET");
      fetchCalls.push({
        method,
        url,
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      if (method === "GET") {
        return new Response(JSON.stringify({ data: listedA }), { status: 200 });
      }
      // create
      const body = JSON.parse(String(init?.body ?? "{}")) as { name?: string };
      listedA.push({
        id: `new-${listedA.length}`,
        name: String(body.name),
        language: "en_US",
        status: "PENDING",
        category: "UTILITY",
      });
      return new Response(
        JSON.stringify({ id: `new-${listedA.length}`, status: "PENDING", category: "UTILITY" }),
        { status: 200 },
      );
    };

    const resultA = await provisionCompanyWhatsAppTemplates(client, {
      companyId: companyA,
      accessToken: "token-a",
      businessAccountId: "waba-a",
      listedTemplates: listedA,
      fetchFn: fetchFn as typeof fetch,
    });

    assert.ok(resultA.reused >= 1);
    assert.ok(resultA.created >= 1);
    assert.ok((rowsByCompany.get(companyA) ?? []).every((r) => r.company_id === companyA));

    const beforeSecond = (rowsByCompany.get(companyA) ?? []).length;
    const again = await provisionCompanyWhatsAppTemplates(client, {
      companyId: companyA,
      accessToken: "token-a",
      businessAccountId: "waba-a",
      listedTemplates: listedA,
      fetchFn: fetchFn as typeof fetch,
    });
    assert.equal(again.created, 0);
    assert.ok(again.reused >= 1);
    assert.equal((rowsByCompany.get(companyA) ?? []).length, beforeSecond);

    const listedB: MetaListedWhatsAppTemplate[] = [];
    await provisionCompanyWhatsAppTemplates(client, {
      companyId: companyB,
      accessToken: "token-b",
      businessAccountId: "waba-b",
      listedTemplates: listedB,
      fetchFn: async (url, init) => {
        const method = String(init?.method ?? "GET");
        if (method === "GET") {
          return new Response(JSON.stringify({ data: listedB }), { status: 200 });
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as { name?: string };
        listedB.push({
          id: `b-${listedB.length}`,
          name: String(body.name),
          language: "en_US",
          status: "PENDING",
          category: "UTILITY",
        });
        return new Response(
          JSON.stringify({ id: `b-${listedB.length}`, status: "PENDING", category: "UTILITY" }),
          { status: 200 },
        );
      },
    });

    assert.ok((rowsByCompany.get(companyB) ?? []).every((r) => r.company_id === companyB));
    assert.ok(!(rowsByCompany.get(companyA) ?? []).some((r) => r.company_id === companyB));
  });

  it("never provisions connection_test / hello_world as transactional", async () => {
    const companyId = "cccccccc-cccc-cccc-cccc-cccccccccccc";
    const { client } = createFakeClient();
    const result = await provisionCompanyWhatsAppTemplates(client, {
      companyId,
      accessToken: "token",
      businessAccountId: "waba",
      listedTemplates: [],
      fetchFn: async (_url, init) => {
        if (String(init?.method ?? "GET") === "GET") {
          return new Response(JSON.stringify({ data: [] }), { status: 200 });
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as { name?: string };
        assert.notEqual(body.name, "hello_world");
        return new Response(
          JSON.stringify({ id: "x", status: "PENDING", category: "UTILITY" }),
          { status: 200 },
        );
      },
    });
    assert.equal(
      result.purposes.some((p) => p.purpose === "connection_test"),
      false,
    );
  });

  it("preserves sanitized Meta error on dispatch create failure and reports partial accurately", async () => {
    const companyId = "dddddddd-dddd-dddd-dddd-dddddddddddd";
    const { client, rowsByCompany } = createFakeClient();
    const listed: MetaListedWhatsAppTemplate[] = [
      {
        id: "approved-1",
        name: "valueor_order_confirmed",
        language: "en_US",
        status: "APPROVED",
        category: "UTILITY",
      },
    ];

    const result = await provisionCompanyWhatsAppTemplates(client, {
      companyId,
      accessToken: "token-with-secret-EAAabc123TOKEN",
      businessAccountId: "waba",
      purposes: ["delivery_worker_dispatch", "customer_order_status_confirmed"],
      listedTemplates: listed,
      fetchFn: async (_url, init) => {
        if (String(init?.method ?? "GET") === "GET") {
          return new Response(JSON.stringify({ data: listed }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            error: {
              message: "Invalid parameter: example phone (Bearer EAAabc123TOKEN leaked)",
              code: 100,
            },
          }),
          { status: 400 },
        );
      },
    });

    assert.equal(result.ok, false);
    assert.equal(result.partial, true);
    assert.equal(result.failed, 1);
    assert.equal(result.reused, 1);
    assert.equal(result.failures.length, 1);
    assert.equal(result.failures[0]?.purpose, "delivery_worker_dispatch");
    assert.ok(result.failures[0]?.error);
    assert.doesNotMatch(result.failures[0]!.error!, /EAAabc123TOKEN/);
    assert.ok(result.failures[0]?.at);
    assert.equal(result.failures[0]?.companyId, companyId);

    const dispatchRow = (rowsByCompany.get(companyId) ?? []).find(
      (r) => r.purpose_key === "delivery_worker_dispatch",
    );
    assert.equal(dispatchRow?.meta_status, "NOT_CREATED");
    assert.ok(dispatchRow?.last_error);
    assert.doesNotMatch(String(dispatchRow?.last_error), /EAAabc123TOKEN/);

    const confirmedRow = (rowsByCompany.get(companyId) ?? []).find(
      (r) => r.purpose_key === "customer_order_status_confirmed",
    );
    assert.equal(confirmedRow?.meta_status, "APPROVED");
    assert.equal(confirmedRow?.last_error, null);
  });

  it("clears obsolete last_error after successful dispatch create", async () => {
    const companyId = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee";
    const { client, rowsByCompany } = createFakeClient();
    rowsByCompany.set(companyId, [
      {
        id: "row-1",
        company_id: companyId,
        purpose_key: "delivery_worker_dispatch",
        language_code: "en_US",
        meta_template_name: "valueor_delivery_worker_dispatch",
        meta_template_id: null,
        meta_status: "NOT_CREATED",
        category: "UTILITY",
        recipient: "worker",
        last_synced_at: "2026-01-01T00:00:00.000Z",
        last_error: "prior Meta failure",
        last_error_code: "meta_invalid_parameter",
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
      },
    ]);

    const listed: MetaListedWhatsAppTemplate[] = [];
    const result = await provisionCompanyWhatsAppTemplates(client, {
      companyId,
      accessToken: "token",
      businessAccountId: "waba",
      purposes: ["delivery_worker_dispatch"],
      listedTemplates: listed,
      fetchFn: async (_url, init) => {
        if (String(init?.method ?? "GET") === "GET") {
          return new Response(JSON.stringify({ data: listed }), { status: 200 });
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          name?: string;
          components?: Array<{ example?: { body_text?: string[][] } }>;
        };
        assert.equal(body.name, "valueor_delivery_worker_dispatch");
        const phone = body.components?.[0]?.example?.body_text?.[0]?.[3];
        assert.match(String(phone), /^\+[1-9]\d{7,14}$/);
        listed.push({
          id: "new-dispatch",
          name: "valueor_delivery_worker_dispatch",
          language: "en_US",
          status: "PENDING",
          category: "UTILITY",
        });
        return new Response(
          JSON.stringify({ id: "new-dispatch", status: "PENDING", category: "UTILITY" }),
          { status: 200 },
        );
      },
    });

    assert.equal(result.ok, true);
    assert.equal(result.partial, false);
    assert.equal(result.created, 1);
    assert.equal(result.failed, 0);
    const row = (rowsByCompany.get(companyId) ?? []).find(
      (r) => r.purpose_key === "delivery_worker_dispatch",
    );
    assert.ok(row?.meta_status === "PENDING" || row?.meta_status === "APPROVED");
    assert.equal(row?.last_error, null);
    assert.equal(row?.last_error_code, null);
  });

  it("does not modify other purpose DB rows when provisioning dispatch only", async () => {
    const companyId = "ffffffff-ffff-ffff-ffff-ffffffffffff";
    const { client, rowsByCompany } = createFakeClient();
    const approvedSnapshot = {
      id: "row-approved",
      company_id: companyId,
      purpose_key: "customer_order_status_confirmed",
      language_code: "en_US",
      meta_template_name: "valueor_order_confirmed",
      meta_template_id: "meta-approved",
      meta_status: "APPROVED",
      category: "UTILITY",
      recipient: "customer",
      last_synced_at: "2026-01-01T00:00:00.000Z",
      last_error: null,
      last_error_code: null,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    };
    const pendingSnapshot = {
      id: "row-pending",
      company_id: companyId,
      purpose_key: "customer_order_status_cancelled",
      language_code: "en_US",
      meta_template_name: "valueor_order_cancelled",
      meta_template_id: "meta-pending",
      meta_status: "PENDING",
      category: "UTILITY",
      recipient: "customer",
      last_synced_at: "2026-01-01T00:00:00.000Z",
      last_error: null,
      last_error_code: null,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    };
    rowsByCompany.set(companyId, [
      { ...approvedSnapshot },
      { ...pendingSnapshot },
    ]);

    const listed: MetaListedWhatsAppTemplate[] = [];
    await provisionCompanyWhatsAppTemplates(client, {
      companyId,
      accessToken: "token",
      businessAccountId: "waba",
      purposes: ["delivery_worker_dispatch"],
      listedTemplates: listed,
      fetchFn: async (_url, init) => {
        if (String(init?.method ?? "GET") === "GET") {
          return new Response(JSON.stringify({ data: listed }), { status: 200 });
        }
        listed.push({
          id: "new-d",
          name: "valueor_delivery_worker_dispatch",
          language: "en_US",
          status: "PENDING",
          category: "UTILITY",
        });
        return new Response(
          JSON.stringify({ id: "new-d", status: "PENDING", category: "UTILITY" }),
          { status: 200 },
        );
      },
    });

    const approved = (rowsByCompany.get(companyId) ?? []).find(
      (r) => r.purpose_key === "customer_order_status_confirmed",
    );
    const pending = (rowsByCompany.get(companyId) ?? []).find(
      (r) => r.purpose_key === "customer_order_status_cancelled",
    );
    assert.deepEqual(
      {
        meta_status: approved?.meta_status,
        meta_template_id: approved?.meta_template_id,
        last_error: approved?.last_error,
      },
      {
        meta_status: "APPROVED",
        meta_template_id: "meta-approved",
        last_error: null,
      },
    );
    assert.deepEqual(
      {
        meta_status: pending?.meta_status,
        meta_template_id: pending?.meta_template_id,
        last_error: pending?.last_error,
      },
      {
        meta_status: "PENDING",
        meta_template_id: "meta-pending",
        last_error: null,
      },
    );
  });
});
