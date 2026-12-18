/**
 * Recreate local Omar ValueOR company if wipe removed it, and reattach oabdelaziz011.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { Client } = require(resolve(root, "lib/db/node_modules/pg"));

const OMAR_EMAIL = "oabdelaziz011@gmail.com";
const VALUEOR_COMPANY_ID = "2d27f7fb-c15e-4d60-84e9-1793f36f2172";

function loadDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  for (const file of [".env.localstack", ".env"]) {
    try {
      for (const line of readFileSync(resolve(root, file), "utf8").split(/\r?\n/)) {
        const m = line.match(/^DATABASE_URL=(.*)$/);
        if (m) return m[1].replace(/^["']|["']$/g, "");
      }
    } catch {
      /* optional */
    }
  }
  return "";
}

const client = new Client({ connectionString: loadDatabaseUrl() });
await client.connect();

try {
  await client.query("BEGIN");
  await client.query("SET LOCAL session_replication_role = replica");

  const existing = await client.query(`select id::text, name from public.companies where id = $1`, [
    VALUEOR_COMPANY_ID,
  ]);
  if (existing.rowCount === 0) {
    await client.query(
      `
      insert into public.companies (
        id, name, status, subscription_plan, subscription_status, billing_cycle, company_type,
        industry, business_type, contact_person, contact_email, contact_phone,
        tenant_provisioning_status, approval_status, approval_requested_at, subdomain
      ) values (
        $1, 'ValueOR', 'Active', 'Basic', 'active', 'monthly', 'tenant',
        'technology', 'company', 'Omar Abdelaziz', $2, '+201000000000',
        'pending', 'approved', now(), 'valueor'
      )
      on conflict (id) do nothing
      `,
      [VALUEOR_COMPANY_ID, OMAR_EMAIL],
    );
    console.log("inserted_company=ValueOR");
    await client.query("SAVEPOINT provision_attempt");
    try {
      // Bypass auth.uid() gate used by the public wrapper.
      await client.query(`select set_config('request.jwt.claim.role', 'service_role', true)`);
      const provisioning = await client.query(`select public.execute_tenant_provisioning($1::uuid) as result`, [
        VALUEOR_COMPANY_ID,
      ]);
      console.log("provisioning=" + JSON.stringify(provisioning.rows[0]?.result ?? null));
      await client.query("RELEASE SAVEPOINT provision_attempt");
    } catch (error) {
      await client.query("ROLLBACK TO SAVEPOINT provision_attempt");
      console.log("provisioning_skipped=" + (error instanceof Error ? error.message : String(error)));
    }
  } else {
    console.log("company_already_present=" + existing.rows[0].name);
  }

  const profile = await client.query(
    `select id::text from public.profiles where lower(coalesce(email, '')) = lower($1) or id in (select id from auth.users where lower(email)=lower($1))`,
    [OMAR_EMAIL],
  );
  if (!profile.rowCount) throw new Error("omar_profile_missing");

  await client.query(
    `update public.profiles set company_id = $1::uuid, updated_at = now() where id = $2::uuid`,
    [VALUEOR_COMPANY_ID, profile.rows[0].id],
  );
  console.log("reattached_omar_profile=" + profile.rows[0].id);

  // Ensure admin role membership if roles exist
  const role = await client.query(
    `
    select r.id::text
    from public.roles r
    where r.company_id = $1::uuid
      and r.role_type = 'DEFAULT'
      and r.template_key = 'admin'
    limit 1
    `,
    [VALUEOR_COMPANY_ID],
  );
  if (role.rowCount) {
    await client.query(`delete from public.user_roles where user_id = $1::uuid`, [profile.rows[0].id]);
    await client.query(`insert into public.user_roles (user_id, role_id) values ($1::uuid, $2::uuid)`, [
      profile.rows[0].id,
      role.rows[0].id,
    ]);
    console.log("admin_role_assigned=" + role.rows[0].id);
  } else {
    console.log("admin_role_missing");
  }

  await client.query("SET LOCAL session_replication_role = DEFAULT");
  await client.query("COMMIT");
  console.log("restore_done=ok");
} catch (error) {
  try {
    await client.query("ROLLBACK");
  } catch {
    /* ignore */
  }
  console.error("restore_failed=" + (error instanceof Error ? error.message : String(error)));
  process.exit(1);
} finally {
  await client.end();
}
