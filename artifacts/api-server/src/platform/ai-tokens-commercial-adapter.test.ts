import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AI_ASSISTANT_FEATURE_CODE,
  AI_TOKENS_USAGE_METRIC_CODE,
} from "@workspace/ai-execution-engine";
import {
  createAiTokensCommercialPort,
  resolvePlatformSuperAdminQuotaExemption,
} from "./ai-tokens-commercial-adapter.js";
import type { EffectiveQuotaPolicy } from "../lib/quota/effective-quota-policy.js";

type RpcCall = { fn: string; args: Record<string, unknown> };

function mockClient(handler: (call: RpcCall) => { data: unknown; error: unknown }) {
  const calls: RpcCall[] = [];
  return {
    calls,
    client: {
      rpc: async (fn: string, args: Record<string, unknown>) => {
        const call = { fn, args };
        calls.push(call);
        return handler(call);
      },
      from() {
        return {
          select() {
            return this;
          },
          eq() {
            return this;
          },
          then(resolve: (value: { data: unknown[]; error: null }) => unknown) {
            return Promise.resolve(resolve({ data: [], error: null }));
          },
        };
      },
    },
  };
}

function entitledClient() {
  return {
    rpc: async (fn: string) => {
      if (fn === "is_feature_enabled") return { data: true, error: null };
      return { data: null, error: null };
    },
    from: () => ({}) as never,
  } as never;
}

function planPolicy(
  included: number,
  source: EffectiveQuotaPolicy["source"] = "plan_limit",
  overage = false,
): EffectiveQuotaPolicy {
  return {
    configured: true,
    included_quantity: included,
    unlimited: false,
    overage_allowed: overage,
    overage_unit_size: overage ? 1000 : null,
    overage_unit_price: overage ? 1 : null,
    source,
  };
}

const noQuota: EffectiveQuotaPolicy = {
  configured: false,
  included_quantity: null,
  unlimited: false,
  overage_allowed: false,
  overage_unit_size: null,
  overage_unit_price: null,
  source: "none",
};

describe("createAiTokensCommercialPort", () => {
  it("A. entitlement denied → BLOCK", async () => {
    const { client } = mockClient(() => ({ data: false, error: null }));
    const port = createAiTokensCommercialPort(client as never);
    const result = await port.checkAccess({ companyId: "c1" });
    assert.deepEqual(result, { allowed: false, reason: "not_entitled" });
  });

  it("C. no quota → ALLOW", async () => {
    const port = createAiTokensCommercialPort(entitledClient(), {
      resolveQuotaPolicy: async () => noQuota,
    });
    const result = await port.checkAccess({ companyId: "c1" });
    assert.deepEqual(result, { allowed: true, reason: "entitled" });
  });

  it("B. quota exceeded → BLOCK", async () => {
    const port = createAiTokensCommercialPort(entitledClient(), {
      resolveQuotaPolicy: async () => planPolicy(100),
      resolveMonthlyUsage: async () => 100,
    });
    const result = await port.checkAccess({ companyId: "c1" });
    assert.deepEqual(result, { allowed: false, reason: "quota_exceeded" });
  });

  it("L. overage allowed → ALLOW without charge", async () => {
    const port = createAiTokensCommercialPort(entitledClient(), {
      resolveQuotaPolicy: async () => planPolicy(100, "company_override", true),
      resolveMonthlyUsage: async () => 500,
    });
    const result = await port.checkAccess({ companyId: "c1" });
    assert.deepEqual(result, { allowed: true, reason: "entitled" });
  });

  it("D. records quantity 100 with tenant-scoped idempotency", async () => {
    const { client, calls } = mockClient((call) => {
      if (call.fn === "ingest_usage_event") return { data: "usage-1", error: null };
      return { data: null, error: null };
    });
    const port = createAiTokensCommercialPort(client as never);
    const result = await port.recordUsage({
      companyId: "co-a",
      executionId: "exec-1",
      quantity: 100,
    });
    assert.equal(result.recorded, true);
    assert.equal(calls[0]?.fn, "ingest_usage_event");
    assert.equal(calls[0]?.args.p_metric_code, AI_TOKENS_USAGE_METRIC_CODE);
    assert.equal(calls[0]?.args.p_quantity, 100);
    assert.equal(calls[0]?.args.p_company_id, "co-a");
    assert.equal(calls[0]?.args.p_idempotency_key, "ai_tokens:co-a:exec-1");
    assert.equal(calls[0]?.args.p_reference_id, "exec-1");
  });

  it("J. duplicate execution is idempotent", async () => {
    let ingestCalls = 0;
    const { client } = mockClient((call) => {
      if (call.fn === "ingest_usage_event") {
        ingestCalls += 1;
        return { data: ingestCalls === 1 ? "usage-1" : null, error: null };
      }
      return { data: null, error: null };
    });
    const port = createAiTokensCommercialPort(client as never);
    const first = await port.recordUsage({
      companyId: "c1",
      executionId: "exec-dup",
      quantity: 40,
    });
    const second = await port.recordUsage({
      companyId: "c1",
      executionId: "exec-dup",
      quantity: 40,
    });
    assert.equal(first.recorded, true);
    assert.equal(second.recorded, false);
    assert.equal(second.reason, "duplicate_or_empty");
  });

  it("K. same execution id across companies does not collide", async () => {
    const keys: string[] = [];
    const { client } = mockClient((call) => {
      if (call.fn === "ingest_usage_event") {
        keys.push(String(call.args.p_idempotency_key));
        return { data: `usage-${keys.length}`, error: null };
      }
      return { data: null, error: null };
    });
    const port = createAiTokensCommercialPort(client as never);
    await port.recordUsage({ companyId: "co-a", executionId: "shared-exec", quantity: 10 });
    await port.recordUsage({ companyId: "co-b", executionId: "shared-exec", quantity: 10 });
    assert.deepEqual(keys, ["ai_tokens:co-a:shared-exec", "ai_tokens:co-b:shared-exec"]);
  });

  it("M. zero quantity is not ingested", async () => {
    const { client, calls } = mockClient(() => ({ data: null, error: null }));
    const port = createAiTokensCommercialPort(client as never);
    const result = await port.recordUsage({
      companyId: "c1",
      executionId: "exec-0",
      quantity: 0,
    });
    assert.equal(result.recorded, false);
    assert.equal(result.reason, "invalid_quantity");
    assert.equal(calls.length, 0);
  });

  it("uses is_feature_enabled with ai_assistant", async () => {
    const { client, calls } = mockClient((call) => {
      if (call.fn === "is_feature_enabled") return { data: true, error: null };
      return { data: null, error: null };
    });
    const port = createAiTokensCommercialPort(client as never, {
      resolveQuotaPolicy: async () => noQuota,
    });
    await port.checkAccess({ companyId: "c1" });
    assert.equal(calls[0]?.fn, "is_feature_enabled");
    assert.equal(calls[0]?.args.p_feature_code, AI_ASSISTANT_FEATURE_CODE);
    assert.equal(calls[0]?.args.p_company_id, "c1");
  });

  it("company A usage cannot affect company B quota decision", async () => {
    const usageByCompany: Record<string, number> = { "co-a": 10, "co-b": 200 };
    const port = createAiTokensCommercialPort(entitledClient(), {
      resolveQuotaPolicy: async () => planPolicy(50),
      resolveMonthlyUsage: async (companyId) => usageByCompany[companyId] ?? 0,
    });
    const a = await port.checkAccess({ companyId: "co-a" });
    const b = await port.checkAccess({ companyId: "co-b" });
    assert.equal(a.allowed, true);
    assert.equal(b.allowed, false);
    assert.equal(b.reason, "quota_exceeded");
  });

  it("Super Admin company remains allowed after exceeding the Basic 50,000-token quota", async () => {
    const port = createAiTokensCommercialPort(entitledClient(), {
      resolvePlatformSuperAdminExemption: async ({ companyId }) => companyId === "super-admin-co",
      resolveQuotaPolicy: async () => planPolicy(50_000),
      resolveMonthlyUsage: async () => 122_410,
    });
    const result = await port.checkAccess({ companyId: "super-admin-co" });
    assert.deepEqual(result, { allowed: true, reason: "entitled" });
  });

  it("Basic company remains blocked when usage exceeds 50,000 tokens", async () => {
    const port = createAiTokensCommercialPort(entitledClient(), {
      resolvePlatformSuperAdminExemption: async () => false,
      resolveQuotaPolicy: async () => planPolicy(50_000),
      resolveMonthlyUsage: async () => 50_000,
    });
    const result = await port.checkAccess({ companyId: "basic-co", actorUserId: "company-admin" });
    assert.equal(result.allowed, false);
    assert.equal(result.reason, "quota_exceeded");
  });

  it("higher-tier company keeps its configured limit", async () => {
    const port = createAiTokensCommercialPort(entitledClient(), {
      resolvePlatformSuperAdminExemption: async () => false,
      resolveQuotaPolicy: async () => planPolicy(250_000),
      resolveMonthlyUsage: async () => 122_410,
    });
    const allowed = await port.checkAccess({ companyId: "pro-co" });
    assert.equal(allowed.allowed, true);

    const blocked = createAiTokensCommercialPort(entitledClient(), {
      resolvePlatformSuperAdminExemption: async () => false,
      resolveQuotaPolicy: async () => planPolicy(250_000),
      resolveMonthlyUsage: async () => 250_000,
    });
    const denied = await blocked.checkAccess({ companyId: "pro-co" });
    assert.equal(denied.allowed, false);
    assert.equal(denied.reason, "quota_exceeded");
  });

  it("company admin actor cannot obtain the Super Admin exemption", async () => {
    const port = createAiTokensCommercialPort(entitledClient(), {
      resolvePlatformSuperAdminExemption: async ({ actorUserId }) => actorUserId === "platform-super-admin",
      resolveQuotaPolicy: async () => planPolicy(50_000),
      resolveMonthlyUsage: async () => 122_410,
    });
    const result = await port.checkAccess({
      companyId: "basic-co",
      actorUserId: "company-admin",
    });
    assert.equal(result.allowed, false);
    assert.equal(result.reason, "quota_exceeded");
  });

  it("changing company id does not bypass a regular company quota", async () => {
    const port = createAiTokensCommercialPort(entitledClient(), {
      resolvePlatformSuperAdminExemption: async ({ companyId }) => companyId === "super-admin-co",
      resolveQuotaPolicy: async () => planPolicy(50_000),
      resolveMonthlyUsage: async (companyId) => (companyId === "basic-co" ? 122_410 : 0),
    });
    const spoofed = await port.checkAccess({
      companyId: "basic-co",
      actorUserId: "ordinary-user",
    });
    assert.equal(spoofed.allowed, false);
    assert.equal(spoofed.reason, "quota_exceeded");
  });

  it("WhatsApp company context for the Super Admin company skips the monthly quota", async () => {
    const port = createAiTokensCommercialPort(entitledClient(), {
      resolvePlatformSuperAdminExemption: async ({ companyId, actorUserId }) =>
        companyId === "super-admin-co" && actorUserId === "company-admin",
      resolveQuotaPolicy: async () => planPolicy(50_000),
      resolveMonthlyUsage: async () => 122_410,
    });
    const result = await port.checkAccess({
      companyId: "super-admin-co",
      actorUserId: "company-admin",
    });
    assert.deepEqual(result, { allowed: true, reason: "entitled" });
  });

  it("exempt Super Admin requests still record usage", async () => {
    const { client, calls } = mockClient((call) => {
      if (call.fn === "ingest_usage_event") return { data: "usage-exempt", error: null };
      return { data: null, error: null };
    });
    const port = createAiTokensCommercialPort(client as never, {
      resolvePlatformSuperAdminExemption: async () => true,
    });
    const recorded = await port.recordUsage({
      companyId: "super-admin-co",
      executionId: "exec-exempt",
      quantity: 1735,
    });
    assert.equal(recorded.recorded, true);
    assert.equal(calls[0]?.fn, "ingest_usage_event");
    assert.equal(calls[0]?.args.p_company_id, "super-admin-co");
    assert.equal(calls[0]?.args.p_quantity, 1735);
  });
});

describe("resolvePlatformSuperAdminQuotaExemption", () => {
  function profileClient(rows: {
    byId?: Record<string, unknown> | null;
    byUserId?: Record<string, unknown> | null;
    companyRows?: Array<Record<string, unknown>>;
  }) {
    return {
      from(table: string) {
        assert.equal(table, "profiles");
        const filters: Record<string, unknown> = {};
        const builder = {
          select() {
            return builder;
          },
          eq(column: string, value: unknown) {
            filters[column] = value;
            return builder;
          },
          limit() {
            return Promise.resolve({ data: rows.companyRows ?? [], error: null });
          },
          async maybeSingle() {
            if (filters.id) return { data: rows.byId ?? null, error: null };
            if (filters.user_id) return { data: rows.byUserId ?? null, error: null };
            return { data: null, error: null };
          },
        };
        return builder;
      },
    };
  }

  it("grants exemption only for an active platform Super Admin profile", async () => {
    const client = profileClient({
      byId: { id: "sa-1", is_super_admin: true, is_active: true },
    });
    assert.equal(
      await resolvePlatformSuperAdminQuotaExemption(client as never, {
        companyId: "basic-co",
        actorUserId: "sa-1",
      }),
      true,
    );
  });

  it("does not grant exemption to a company admin", async () => {
    const client = profileClient({
      byId: { id: "admin-1", is_super_admin: false, is_active: true, company_id: "basic-co" },
      companyRows: [],
    });
    assert.equal(
      await resolvePlatformSuperAdminQuotaExemption(client as never, {
        companyId: "basic-co",
        actorUserId: "admin-1",
      }),
      false,
    );
  });

  it("does not grant exemption to an inactive Super Admin", async () => {
    const client = profileClient({
      byId: { id: "sa-1", is_super_admin: true, is_active: false },
      companyRows: [],
    });
    assert.equal(
      await resolvePlatformSuperAdminQuotaExemption(client as never, {
        companyId: "other-co",
        actorUserId: "sa-1",
      }),
      false,
    );
  });

  it("grants company exemption for WhatsApp when the company has an active Super Admin profile", async () => {
    const client = profileClient({
      byId: { id: "admin-1", is_super_admin: false, is_active: true },
      companyRows: [{ id: "sa-1" }],
    });
    assert.equal(
      await resolvePlatformSuperAdminQuotaExemption(client as never, {
        companyId: "super-admin-co",
        actorUserId: "admin-1",
      }),
      true,
    );
  });
});
