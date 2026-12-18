/**
 * Local-only probe: conversation UPDATE/INSERT visibility after migration 517.
 */
import pg from "pg";

const DATABASE_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

async function withUser(client, userId, fn) {
  await client.query("begin");
  await client.query("set local role authenticated");
  await client.query(`select set_config('request.jwt.claim.sub', $1, true)`, [userId]);
  await client.query(`select set_config('request.jwt.claim.role', 'authenticated', true)`);
  const claims = JSON.stringify({ sub: userId, role: "authenticated" });
  await client.query(`select set_config('request.jwt.claims', $1, true)`, [claims]);
  try {
    const result = await fn();
    await client.query("rollback");
    return result;
  } catch (error) {
    try {
      await client.query("rollback");
    } catch {
      // ignore
    }
    throw error;
  }
}

async function main() {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  const out = { ok: true, checks: [] };

  try {
    const users = await client.query(`
      select p.id::text as user_id, p.email, p.company_id::text as company_id
      from public.profiles p
      where p.email in ('demo-gamma-admin@vaultos.local', 'demo-sales@vaultos.local')
    `);
    const byEmail = Object.fromEntries(users.rows.map((r) => [r.email, r]));
    const admin = byEmail["demo-gamma-admin@vaultos.local"];
    const sales = byEmail["demo-sales@vaultos.local"];
    out.users = { admin: !!admin, sales: !!sales };

    if (!admin) {
      out.ok = false;
      out.error = "missing_gamma_admin";
      console.log(JSON.stringify(out, null, 2));
      return;
    }

    const conv = await client.query(
      `
      select id::text, company_id::text, assigned_user_id::text, department_id::text
      from public.conversations
      where company_id = $1::uuid and deleted_at is null
      order by updated_at desc nulls last
      limit 1
      `,
      [admin.company_id],
    );
    const row = conv.rows[0];
    out.conversation = row ?? null;
    if (!row) {
      out.ok = false;
      out.error = "no_gamma_conversation";
      console.log(JSON.stringify(out, null, 2));
      return;
    }

    const pols = await client.query(`
      select policyname, cmd
      from pg_policies
      where schemaname = 'public'
        and tablename in ('conversations', 'conversation_messages')
        and policyname in ('conversations_update', 'conversation_messages_insert')
      order by tablename, policyname
    `);
    out.policies = pols.rows;

    const adminCanRead = await withUser(client, admin.user_id, async () => {
      const r = await client.query(`select public.can_read_conversation($1::uuid) as ok`, [row.id]);
      return r.rows[0]?.ok === true;
    });
    out.checks.push({ id: "admin_can_read", result: adminCanRead, status: adminCanRead ? "Passed" : "Failed" });

    if (sales) {
      const salesCanRead = await withUser(client, sales.user_id, async () => {
        const r = await client.query(`select public.can_read_conversation($1::uuid) as ok`, [row.id]);
        return r.rows[0]?.ok === true;
      });
      out.checks.push({
        id: "sales_can_read",
        result: salesCanRead,
        status: salesCanRead === false ? "Passed" : "Failed",
      });

      const salesUpdate = await withUser(client, sales.user_id, async () => {
        const r = await client.query(
          `update public.conversations set metadata = coalesce(metadata, '{}'::jsonb) || '{"probe":true}'::jsonb where id = $1::uuid returning id`,
          [row.id],
        );
        return r.rowCount ?? 0;
      });
      out.checks.push({
        id: "sales_update_blocked",
        result: salesUpdate,
        status: salesUpdate === 0 ? "Passed" : "Failed",
      });

      const salesInsert = await withUser(client, sales.user_id, async () => {
        try {
          await client.query(
            `
            insert into public.conversation_messages (
              conversation_id, message_type, content_type, content, status
            ) values ($1::uuid, 'text', 'text/plain', 'probe-blocked', 'pending')
            `,
            [row.id],
          );
          return { inserted: true };
        } catch (error) {
          return { inserted: false, code: error.code, message: String(error.message).slice(0, 120) };
        }
      });
      out.checks.push({
        id: "sales_message_insert_blocked",
        result: salesInsert,
        status: salesInsert.inserted === false ? "Passed" : "Failed",
      });
    } else {
      out.checks.push({ id: "sales_write_probes", status: "Blocked", note: "demo-sales missing" });
    }

    const fn = await client.query(`
      select pg_get_functiondef('public.confirm_conversation_message_outbound(uuid,text,text)'::regprocedure) as def
    `);
    const def = fn.rows[0]?.def ?? "";
    out.checks.push({
      id: "confirm_rpc_visibility_guard",
      status: def.includes("can_read_conversation") ? "Passed" : "Failed",
    });

    out.ok = out.checks.every((c) => c.status === "Passed" || c.status === "Blocked");
  } finally {
    await client.end();
  }

  console.log(JSON.stringify(out, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
