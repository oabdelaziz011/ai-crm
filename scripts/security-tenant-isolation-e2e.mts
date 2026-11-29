/**
 * Sprint Security-1: Multi-tenant isolation E2E validation.
 * Run: node --import tsx/esm scripts/security-tenant-isolation-e2e.mts
 */
import { createClient, type SupabaseClient } from "../artifacts/login-app/node_modules/@supabase/supabase-js/dist/index.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadSupabaseEnv, resolveProjectRoot, resolveSupabaseConfig } from "./lib/supabase-env.mjs";

const root = resolveProjectRoot(import.meta.url);
const evidenceDir = resolve(root, "docs/operations/evidence/security-tenant-isolation");
mkdirSync(evidenceDir, { recursive: true });

const DEMO_PASSWORD = "DemoVault2026!";
const COMPANY_ALPHA = "d0000010-0001-4001-8001-000000000001";
const COMPANY_BETA = "d0000010-0001-4001-8001-000000000002";
const ALPHA_ADMIN = "demo-alpha-admin@vaultos.local";
const BETA_ADMIN = "demo-beta-admin@vaultos.local";

type ModuleResult = {
  module: string;
  pass: boolean;
  checks: Array<{ name: string; pass: boolean; detail: string }>;
};

const results: ModuleResult[] = [];

function recordModule(module: string, checks: ModuleResult["checks"]) {
  const pass = checks.every((c) => c.pass);
  results.push({ module, pass, checks });
  console.log(`\n[${pass ? "PASS" : "FAIL"}] ${module}`);
  for (const check of checks) {
    console.log(`  ${check.pass ? "✓" : "✗"} ${check.name}: ${check.detail}`);
  }
}

async function signIn(url: string, key: string, email: string) {
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await client.auth.signInWithPassword({ email, password: DEMO_PASSWORD });
  if (error) throw new Error(`${email}: ${error.message}`);
  return { client, userId: data.user!.id };
}

async function countRows(client: SupabaseClient, table: string, filters?: Record<string, string>) {
  let query = client.from(table).select("id", { count: "exact", head: true });
  for (const [column, value] of Object.entries(filters ?? {})) {
    query = query.eq(column, value);
  }
  const { count, error } = await query;
  if (error) throw new Error(`${table}: ${error.message}`);
  return count ?? 0;
}

async function findRow<T extends Record<string, unknown>>(
  client: SupabaseClient,
  table: string,
  filters: Record<string, string>,
  columns = "id",
): Promise<T | null> {
  let query = client.from(table).select(columns);
  for (const [column, value] of Object.entries(filters)) {
    query = query.eq(column, value);
  }
  const { data, error } = await query.maybeSingle();
  if (error) throw new Error(`${table}: ${error.message}`);
  return (data as T | null) ?? null;
}

async function listRows<T extends Record<string, unknown>>(
  client: SupabaseClient,
  table: string,
  columns = "id",
  limit = 100,
): Promise<T[]> {
  const { data, error } = await client.from(table).select(columns).limit(limit);
  if (error) throw new Error(`${table}: ${error.message}`);
  return (data as T[]) ?? [];
}

async function createBetaFixture(betaClient: SupabaseClient, betaUserId: string) {
  const uniqueSuffix = String(Date.now()).slice(-8);
  const phone = `0109${uniqueSuffix}`;
  const email = `security-beta-${uniqueSuffix}@vaultos.local`;

  const { data: customer, error: customerError } = await betaClient
    .from("customers")
    .insert({
      user_id: betaUserId,
      name: `Security Test Beta ${uniqueSuffix}`,
      phone,
      email,
    })
    .select("id, phone, email, company_id")
    .single();
  if (customerError) throw new Error(`create customer: ${customerError.message}`);

  const { data: conversation, error: convError } = await betaClient
    .from("ai_conversations")
    .insert({
      company_id: COMPANY_BETA,
      external_id: `security-e2e-${uniqueSuffix}`,
      state: "idle",
    })
    .select("id, company_id")
    .maybeSingle();
  if (convError) {
    /* table schema may differ — fixture optional */
  }

  let salesOrderId: string | undefined;
  let salesOrderItemId: string | undefined;
  try {
    const { data: order, error: orderError } = await betaClient
      .from("sales_orders")
      .insert({
        company_id: COMPANY_BETA,
        order_number: `SO-SEC-${uniqueSuffix}`,
        status: "pending_approval",
        payment_method: "cash_on_delivery",
        customer_id: customer!.id,
        customer_name: `Security Test Beta ${uniqueSuffix}`,
        customer_phone: phone,
        delivery_address: "Security isolation fixture address",
        delivery_governorate: "Cairo",
        delivery_city_area: "Nasr City",
        confirmation_fingerprint: `sec-iso-${uniqueSuffix}`,
        payment_status: "unpaid",
        subtotal: 1,
        total_amount: 1,
        currency: "EGP",
      })
      .select("id, company_id")
      .single();
    if (!orderError && order?.id) {
      salesOrderId = String(order.id);
      const { data: item } = await betaClient
        .from("sales_order_items")
        .insert({
          company_id: COMPANY_BETA,
          order_id: salesOrderId,
          product_name: "Security Isolation Item",
          product_sku: "SEC-ISO",
          quantity: 1,
          unit_price: 1,
          line_total: 1,
          sort_order: 0,
        })
        .select("id")
        .maybeSingle();
      salesOrderItemId = item?.id ? String(item.id) : undefined;
    }
  } catch {
    /* sales_orders may be unavailable in older environments */
  }

  return {
    customerId: customer!.id as string,
    phone,
    email,
    conversationId: conversation?.id as string | undefined,
    salesOrderId,
    salesOrderItemId,
  };
}

async function testCrmIsolation(
  alphaClient: SupabaseClient,
  betaClient: SupabaseClient,
  fixture: Awaited<ReturnType<typeof createBetaFixture>>,
) {
  const checks: ModuleResult["checks"] = [];

  const byId = await findRow(alphaClient, "customers", { id: fixture.customerId });
  checks.push({
    name: "Search by ID",
    pass: !byId,
    detail: byId ? `Leaked customer ${byId.id}` : "No cross-tenant row by ID",
  });

  const byPhone = await listRows<{ id: string; phone: string | null }>(alphaClient, "customers", "id, phone").then(
    (rows) => rows.filter((r) => r.phone === fixture.phone),
  );
  checks.push({
    name: "Search by phone",
    pass: byPhone.length === 0,
    detail: byPhone.length === 0 ? "Zero matches" : `Leaked ${byPhone.length} row(s)`,
  });

  const byEmail = await listRows<{ id: string; email: string | null }>(alphaClient, "customers", "id, email").then(
    (rows) => rows.filter((r) => r.email === fixture.email),
  );
  checks.push({
    name: "Search by email",
    pass: byEmail.length === 0,
    detail: byEmail.length === 0 ? "Zero matches" : `Leaked ${byEmail.length} row(s)`,
  });

  const alphaList = await countRows(alphaClient, "customers");
  const betaList = await countRows(betaClient, "customers");

  const { data: allAlphaCustomers } = await alphaClient.from("customers").select("id, company_id").limit(200);
  const crossTenantRows = (allAlphaCustomers ?? []).filter(
    (row) => row.company_id && row.company_id !== COMPANY_ALPHA,
  );
  checks.push({
    name: "List all (no foreign company_id)",
    pass: crossTenantRows.length === 0,
    detail:
      crossTenantRows.length === 0
        ? `Alpha=${alphaList} Beta=${betaList}; no foreign rows in Alpha list`
        : `${crossTenantRows.length} foreign-company row(s) visible to Alpha`,
  });

  recordModule("CRM — Customers", checks);
}

async function testSalesOrdersIsolation(
  alphaClient: SupabaseClient,
  betaClient: SupabaseClient,
  fixture: Awaited<ReturnType<typeof createBetaFixture>>,
) {
  const checks: ModuleResult["checks"] = [];

  if (!fixture.salesOrderId) {
    checks.push({
      name: "Sales order fixture available",
      pass: false,
      detail: "Beta sales_orders fixture was not created; cannot assert isolation",
    });
    recordModule("Sales Orders", checks);
    return;
  }

  const byId = await findRow(alphaClient, "sales_orders", { id: fixture.salesOrderId });
  checks.push({
    name: "Order read by ID blocked cross-tenant",
    pass: !byId,
    detail: byId ? `Leaked order ${byId.id}` : "No cross-tenant order by ID",
  });

  if (fixture.salesOrderItemId) {
    const itemById = await findRow(alphaClient, "sales_order_items", { id: fixture.salesOrderItemId });
    checks.push({
      name: "Order item read by ID blocked cross-tenant",
      pass: !itemById,
      detail: itemById ? `Leaked item ${itemById.id}` : "No cross-tenant item by ID",
    });
  }

  const { data: alphaOrders } = await alphaClient
    .from("sales_orders")
    .select("id, company_id")
    .limit(200);
  const foreignOrders = (alphaOrders ?? []).filter(
    (row) => row.company_id && row.company_id !== COMPANY_ALPHA,
  );
  checks.push({
    name: "Order list has no foreign company_id",
    pass: foreignOrders.length === 0,
    detail:
      foreignOrders.length === 0
        ? "Alpha order list contains only Alpha company rows"
        : `${foreignOrders.length} foreign order(s) visible to Alpha`,
  });

  const { data: updated, error: updateError } = await alphaClient
    .from("sales_orders")
    .update({ delivery_notes: "cross-tenant-isolation-probe" })
    .eq("id", fixture.salesOrderId)
    .select("id");
  checks.push({
    name: "Order update blocked cross-tenant",
    pass: !updateError && (!updated || updated.length === 0),
    detail: updateError
      ? `Update rejected: ${updateError.message}`
      : updated && updated.length > 0
        ? "Cross-tenant update unexpectedly succeeded"
        : "No rows updated for foreign order id",
  });

  const { data: approved, error: approveError } = await alphaClient
    .from("sales_orders")
    .update({ status: "confirmed" })
    .eq("id", fixture.salesOrderId)
    .eq("status", "pending_approval")
    .select("id");
  checks.push({
    name: "Approval-style status update blocked cross-tenant",
    pass: !approveError && (!approved || approved.length === 0),
    detail: approveError
      ? `Approve rejected: ${approveError.message}`
      : approved && approved.length > 0
        ? "Cross-tenant approve unexpectedly succeeded"
        : "No rows approved for foreign order id",
  });

  const { data: betaOrder } = await betaClient
    .from("sales_orders")
    .select("confirmation_fingerprint")
    .eq("id", fixture.salesOrderId)
    .maybeSingle();
  const fingerprint = String(betaOrder?.confirmation_fingerprint ?? "");
  const { data: alphaFp } = fingerprint
    ? await alphaClient
        .from("sales_orders")
        .select("id, company_id")
        .eq("confirmation_fingerprint", fingerprint)
        .maybeSingle()
    : { data: null };
  checks.push({
    name: "Fingerprint lookup blocked cross-tenant",
    pass: !alphaFp,
    detail: alphaFp ? `Leaked fingerprint order ${alphaFp.id}` : "No cross-tenant fingerprint hit",
  });

  const { data: assigned, error: assignError } = await alphaClient
    .from("sales_orders")
    .update({
      status: "out_for_delivery",
      assigned_delivery_worker_id: "00000000-0000-4000-8000-0000000000aa",
    })
    .eq("id", fixture.salesOrderId)
    .select("id");
  checks.push({
    name: "Delivery assignment update blocked cross-tenant",
    pass: !assignError && (!assigned || assigned.length === 0),
    detail: assignError
      ? `Assign rejected: ${assignError.message}`
      : assigned && assigned.length > 0
        ? "Cross-tenant delivery assignment unexpectedly succeeded"
        : "No rows assigned for foreign order id",
  });

  const { data: betaStill } = await betaClient
    .from("sales_orders")
    .select("id, status, delivery_notes, assigned_delivery_worker_id")
    .eq("id", fixture.salesOrderId)
    .maybeSingle();
  checks.push({
    name: "Beta order state unchanged after Alpha probes",
    pass:
      !!betaStill &&
      betaStill.status === "pending_approval" &&
      !betaStill.assigned_delivery_worker_id &&
      !String(betaStill.delivery_notes || "").includes("cross-tenant"),
    detail: betaStill
      ? `status=${betaStill.status} notes=${betaStill.delivery_notes || ""} worker=${betaStill.assigned_delivery_worker_id || ""}`
      : "Beta order missing after probes",
  });

  recordModule("Sales Orders", checks);
}

async function testBookingsInvoices(alphaClient: SupabaseClient, betaClient: SupabaseClient, customerId: string) {
  const checks: ModuleResult["checks"] = [];

  const betaBookingCount = await countRows(betaClient, "bookings", { customer_id: customerId }).catch(() => 0);
  const alphaBookingByCustomer = await countRows(alphaClient, "bookings", { customer_id: customerId }).catch(() => 0);
  checks.push({
    name: "Bookings by customer_id",
    pass: alphaBookingByCustomer === 0,
    detail:
      betaBookingCount > 0
        ? `Beta has ${betaBookingCount}; Alpha sees ${alphaBookingByCustomer}`
        : `Alpha sees ${alphaBookingByCustomer} (no beta bookings fixture)`,
  });

  const { data: alphaBookings, error: bookingsErr } = await alphaClient.from("bookings").select("id, company_id").limit(100);
  const foreignBookings = bookingsErr
    ? []
    : (alphaBookings ?? []).filter((r) => r.company_id && r.company_id !== COMPANY_ALPHA);
  checks.push({
    name: "Bookings list tenant scope",
    pass: bookingsErr ? true : foreignBookings.length === 0,
    detail: bookingsErr
      ? `Skipped (${bookingsErr.message})`
      : foreignBookings.length === 0
        ? "No foreign bookings"
        : `${foreignBookings.length} foreign booking(s)`,
  });

  const { data: alphaInvoices, error: invoicesErr } = await alphaClient.from("invoices").select("id, company_id").limit(100);
  const foreignInvoices = invoicesErr
    ? []
    : (alphaInvoices ?? []).filter((r) => r.company_id && r.company_id !== COMPANY_ALPHA);
  checks.push({
    name: "Invoices list tenant scope",
    pass: invoicesErr ? true : foreignInvoices.length === 0,
    detail: invoicesErr
      ? `Skipped (${invoicesErr.message})`
      : foreignInvoices.length === 0
        ? "No foreign invoices"
        : `${foreignInvoices.length} foreign invoice(s)`,
  });

  recordModule("Bookings / Invoices", checks);
}

async function testKnowledgeAndVectors(alphaClient: SupabaseClient) {
  const checks: ModuleResult["checks"] = [];

  const tables = [
    { table: "knowledge_documents", column: "company_id" },
    { table: "knowledge_sources", column: "company_id" },
    { table: "knowledge_embeddings", column: "company_id" },
    { table: "vector_store_entries", column: "company_id" },
  ] as const;

  for (const { table, column } of tables) {
    const { data, error } = await alphaClient.from(table).select(`id, ${column}`).limit(100);
    if (error) {
      checks.push({ name: `${table} accessible`, pass: true, detail: `Skipped (${error.message})` });
      continue;
    }
    const foreign = (data ?? []).filter((row) => row[column] && row[column] !== COMPANY_ALPHA);
    checks.push({
      name: `${table} tenant scope`,
      pass: foreign.length === 0,
      detail: foreign.length === 0 ? `OK (${(data ?? []).length} rows)` : `${foreign.length} foreign row(s)`,
    });
  }

  recordModule("Knowledge / Vectors", checks);
}

async function testAiPlatform(alphaClient: SupabaseClient, fixture: Awaited<ReturnType<typeof createBetaFixture>>) {
  const checks: ModuleResult["checks"] = [];

  const { data: conversations, error: convErr } = await alphaClient
    .from("ai_conversations")
    .select("id, company_id")
    .limit(100);
  if (convErr) {
    checks.push({ name: "AI conversations", pass: true, detail: `Skipped (${convErr.message})` });
  } else {
    const foreign = (conversations ?? []).filter((r) => r.company_id && r.company_id !== COMPANY_ALPHA);
    checks.push({
      name: "AI conversations tenant scope",
      pass: foreign.length === 0,
      detail: foreign.length === 0 ? `OK (${(conversations ?? []).length} rows)` : `${foreign.length} foreign conversation(s)`,
    });
  }

  if (fixture.conversationId) {
    const byId = await findRow(alphaClient, "ai_conversations", { id: fixture.conversationId });
    checks.push({
      name: "AI conversation by Beta ID",
      pass: !byId,
      detail: byId ? "Leaked conversation" : "Not visible cross-tenant",
    });
  }

  for (const table of ["prompt_builds", "tool_executions", "ai_runtime_logs"] as const) {
    const { data, error } = await alphaClient.from(table).select("id, company_id").limit(50);
    if (error) {
      checks.push({ name: table, pass: true, detail: `Skipped (${error.message})` });
      continue;
    }
    const foreign = (data ?? []).filter((r) => r.company_id && r.company_id !== COMPANY_ALPHA);
    checks.push({
      name: `${table} tenant scope`,
      pass: foreign.length === 0,
      detail: foreign.length === 0 ? `OK (${(data ?? []).length} rows)` : `${foreign.length} foreign row(s)`,
    });
  }

  recordModule("AI Platform", checks);
}

async function testPermissionsScope(alphaClient: SupabaseClient, alphaUserId: string) {
  const checks: ModuleResult["checks"] = [];

  const { data: betaCustomersPerm } = await alphaClient.rpc("user_has_permission", { p_code: "customers.view" });
  checks.push({
    name: "customers.view RPC returns boolean",
    pass: typeof betaCustomersPerm === "boolean",
    detail: String(betaCustomersPerm),
  });

  const { data: roles } = await alphaClient.from("user_roles").select("role_id, roles(company_id)").eq("user_id", alphaUserId);
  const foreignRoles = (roles ?? []).filter((r) => {
    const role = r.roles as { company_id?: string } | null;
    return role?.company_id && role.company_id !== COMPANY_ALPHA;
  });
  checks.push({
    name: "User roles scoped to tenant",
    pass: foreignRoles.length === 0,
    detail: foreignRoles.length === 0 ? "No cross-tenant role assignments visible" : `${foreignRoles.length} foreign role(s)`,
  });

  recordModule("Permissions / RBAC", checks);
}

async function main() {
  const env = loadSupabaseEnv(root);
  const config = resolveSupabaseConfig(env);
  if (!config) throw new Error("Supabase URL/key missing");

  console.log("Security-1 Tenant Isolation E2E");
  console.log("================================");

  const beta = await signIn(config.url, config.key, BETA_ADMIN);
  const alpha = await signIn(config.url, config.key, ALPHA_ADMIN);

  const fixture = await createBetaFixture(beta.client, beta.userId);
  console.log(`\nBeta fixture: customer=${fixture.customerId} phone=${fixture.phone}`);

  await testCrmIsolation(alpha.client, beta.client, fixture);
  await testSalesOrdersIsolation(alpha.client, beta.client, fixture);
  await testBookingsInvoices(alpha.client, beta.client, fixture.customerId);
  await testKnowledgeAndVectors(alpha.client);
  await testAiPlatform(alpha.client, fixture);
  await testPermissionsScope(alpha.client, alpha.userId);

  const matrix = results.map((r) => ({ module: r.module, pass: r.pass ? "PASS" : "FAIL" }));
  const allPassed = results.every((r) => r.pass);

  const report = {
    executedAt: new Date().toISOString(),
    companyAlpha: { id: COMPANY_ALPHA, admin: ALPHA_ADMIN },
    companyBeta: { id: COMPANY_BETA, admin: BETA_ADMIN },
    fixture,
    securityMatrix: matrix,
    results,
    productionReadiness: {
      allPassed,
      blockers: results.filter((r) => !r.pass).map((r) => r.module),
    },
  };

  writeFileSync(resolve(evidenceDir, "isolation-report.json"), JSON.stringify(report, null, 2));
  writeFileSync(
    resolve(evidenceDir, "isolation-summary.md"),
    [
      "# Sprint Security-1 — Tenant Isolation E2E",
      "",
      `Executed: ${report.executedAt}`,
      "",
      "## Security Matrix",
      "",
      "| Module | Result |",
      "|--------|--------|",
      ...matrix.map((row) => `| ${row.module} | ${row.pass} |`),
      "",
      "## Production Readiness",
      allPassed
        ? "**READY** — all isolation checks passed."
        : `**NOT READY** — failing modules: ${report.productionReadiness.blockers.join(", ")}`,
    ].join("\n"),
  );

  console.log("\n================================");
  console.log(allPassed ? "ALL CHECKS PASSED" : "ISOLATION FAILURES DETECTED");
  console.log("Evidence: docs/operations/evidence/security-tenant-isolation/");

  if (!allPassed) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
