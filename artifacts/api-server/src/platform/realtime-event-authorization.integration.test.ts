import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { tenantContextSql } from "@workspace/contabo-runtime";
import { authorizeRealtimeEvent, type RealtimePermissionChecker } from "./realtime-event-authorization.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../..");
const require = createRequire(resolve(root, "lib/db/package.json"));
const pg = require("pg") as typeof import("pg");
const databaseUrl = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

describe("realtime authorization local database", () => {
  it("checks live permissions under tenant context and rejects a foreign company event", async () => {
    assert.equal(new URL(databaseUrl).hostname, "127.0.0.1");
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const client = await pool.connect();
    try {
      const ready = await client.query(`
        select
          to_regprocedure('public.company_has_permission(uuid,text)') is not null as has_permission,
          to_regprocedure('public.can_read_conversation(uuid)') is not null as has_conversation
      `);
      if (!ready.rows[0]?.has_permission || !ready.rows[0]?.has_conversation) {
        assert.fail("local permission functions are missing");
      }

      const profile = await client.query(`
        select id::text as user_id, company_id::text as company_id
          from public.profiles
         where company_id is not null
           and coalesce(is_super_admin, false) = false
         order by id
         limit 1
      `);
      const userId = String(profile.rows[0]?.user_id ?? "");
      const companyId = String(profile.rows[0]?.company_id ?? "");
      if (!userId || !companyId) {
        assert.fail("local company profile fixture is missing");
      }

      await client.query("begin");
      await client.query("set local role authenticated");
      const settings = tenantContextSql({
        userId,
        role: "authenticated",
        companyId,
        isSuperAdmin: false,
      });
      await client.query(settings.sql, settings.values);

      const checker: RealtimePermissionChecker = {
        async hasCompanyPermission(targetCompanyId, permission) {
          const result = await client.query(
            "select public.company_has_permission($1::uuid, $2) as ok",
            [targetCompanyId, permission],
          );
          return result.rows[0]?.ok === true;
        },
        async canReadConversation(conversationId) {
          const result = await client.query(
            "select public.can_read_conversation($1::uuid) as ok",
            [conversationId],
          );
          return result.rows[0]?.ok === true;
        },
        async loadRow() {
          return null;
        },
      };

      const foreignDenied = await authorizeRealtimeEvent(
        { userId, companyId, isSuperAdmin: false },
        companyId,
        {
          companyId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          table: "customers",
          type: "UPDATE",
          recordId: "33333333-3333-4333-8333-333333333333",
          new: { id: "33333333-3333-4333-8333-333333333333" },
          old: null,
        },
        checker,
      );
      assert.equal(foreignDenied, false);

      const missingConversation = await checker.canReadConversation("33333333-3333-4333-8333-333333333333");
      assert.equal(missingConversation, false);

      const customerPermission = await checker.hasCompanyPermission(companyId, "customers.view");
      const customerEvent = await authorizeRealtimeEvent(
        { userId, companyId, isSuperAdmin: false },
        companyId,
        {
          companyId,
          table: "customers",
          type: "UPDATE",
          recordId: "33333333-3333-4333-8333-333333333333",
          new: { id: "33333333-3333-4333-8333-333333333333", company_id: companyId },
          old: null,
        },
        checker,
      );
      assert.equal(customerEvent, customerPermission);

      const notificationRead = await checker.hasCompanyPermission(companyId, "notification.read");
      const ownNotification = await authorizeRealtimeEvent(
        { userId, companyId, isSuperAdmin: false },
        companyId,
        {
          companyId,
          table: "notifications",
          type: "INSERT",
          recordId: "33333333-3333-4333-8333-333333333333",
          new: { id: "33333333-3333-4333-8333-333333333333", company_id: companyId, user_id: userId },
          old: null,
        },
        checker,
      );
      const otherNotification = await authorizeRealtimeEvent(
        { userId, companyId, isSuperAdmin: true },
        companyId,
        {
          companyId,
          table: "notifications",
          type: "INSERT",
          recordId: "33333333-3333-4333-8333-333333333333",
          new: {
            id: "33333333-3333-4333-8333-333333333333",
            company_id: companyId,
            user_id: "22222222-2222-4222-8222-222222222222",
          },
          old: null,
        },
        checker,
      );
      const sharedNotification = await authorizeRealtimeEvent(
        { userId, companyId, isSuperAdmin: false },
        companyId,
        {
          companyId,
          table: "notifications",
          type: "INSERT",
          recordId: "33333333-3333-4333-8333-333333333333",
          new: { id: "33333333-3333-4333-8333-333333333333", company_id: companyId, user_id: null },
          old: null,
        },
        checker,
      );
      assert.equal(ownNotification, true);
      assert.equal(otherNotification, false);
      assert.equal(sharedNotification, notificationRead);

      await client.query("rollback");
    } finally {
      (client as { release?: () => void }).release?.();
      await pool.end();
    }
  });
});
