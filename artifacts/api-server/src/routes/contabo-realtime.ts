import { Router, type IRouter } from "express";
import { pool } from "@workspace/db";
import {
  CompanyRealtimeHub,
  REALTIME_CHANNEL,
  attachListenNotify,
  tenantContextSql,
} from "@workspace/contabo-runtime";
import { confineToPathPrefixes } from "../middleware/confine-router-paths.js";
import { resolveActiveFirstPartyClaims } from "../lib/first-party-session.js";
import {
  authorizeRealtimeEvent,
  minimizeRealtimeEvent,
  type RealtimePermissionChecker,
} from "../platform/realtime-event-authorization.js";

const router: IRouter = Router();

router.use(confineToPathPrefixes("/realtime"));

const hub = new CompanyRealtimeHub();
let listening = false;
let listenClient: {
  query: (sql: string) => Promise<unknown>;
  on: (event: string, listener: (message: { channel?: string; payload?: string }) => void) => void;
  release: (err?: Error) => void;
} | null = null;

export async function stopRealtimeListener(): Promise<void> {
  const client = listenClient;
  listenClient = null;
  listening = false;
  if (!client) return;
  try {
    await client.query(`unlisten ${REALTIME_CHANNEL}`);
  } catch {
    // The connection may already be closed.
  }
  client.release();
}

async function ensureListener(): Promise<void> {
  if (listening) return;
  listening = true;
  const client = await pool.connect() as unknown as {
    query: (sql: string) => Promise<unknown>;
    on: (event: string, listener: (message: { channel?: string; payload?: string }) => void) => void;
    release: (err?: Error) => void;
  };
  try {
    await client.query(`listen ${REALTIME_CHANNEL}`);
  } catch (error) {
    listening = false;
    client.release(error instanceof Error ? error : undefined);
    throw error;
  }
  listenClient = client;
  const handle = attachListenNotify(hub, () => undefined);
  client.on("notification", (message) => {
    if (message.channel === REALTIME_CHANNEL && message.payload) handle(message.payload);
  });
  client.on("error", (error) => {
    listening = false;
    listenClient = null;
    client.release(error instanceof Error ? error : undefined);
  });
}

const LOOKUP_SQL: Record<string, string> = {
  notifications: "select to_jsonb(t) as row from public.notifications t where id = $1::uuid",
  customers: "select to_jsonb(t) as row from public.customers t where id = $1::uuid",
  conversations: "select to_jsonb(t) as row from public.conversations t where id = $1::uuid",
  conversation_messages: "select to_jsonb(t) as row from public.conversation_messages t where id = $1::uuid",
  channel_sessions: "select to_jsonb(t) as row from public.channel_sessions t where id = $1::uuid",
  agent_presence: "select to_jsonb(t) as row from public.agent_presence t where id = $1::uuid",
  leads: "select to_jsonb(t) as row from public.leads t where id = $1::uuid",
  lead_stages: "select to_jsonb(t) as row from public.lead_stages t where id = $1::uuid",
  opportunities: "select to_jsonb(t) as row from public.opportunities t where id = $1::uuid",
  opportunity_history: "select to_jsonb(t) as row from public.opportunity_history t where id = $1::uuid",
  opportunity_stages: "select to_jsonb(t) as row from public.opportunity_stages t where id = $1::uuid",
  scheduling_bookings: "select to_jsonb(t) as row from public.scheduling_bookings t where id = $1::uuid",
  invoices: "select to_jsonb(t) as row from public.invoices t where id = $1::uuid",
  entity_activities: "select to_jsonb(t) as row from public.entity_activities t where id = $1::uuid",
};

async function withSubscriberContext<T>(
  identity: { userId: string; companyId: string; isSuperAdmin: boolean },
  run: (checker: RealtimePermissionChecker) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("set local role authenticated");
    const settings = tenantContextSql({
      userId: identity.userId,
      role: "authenticated",
      companyId: identity.companyId,
      isSuperAdmin: identity.isSuperAdmin,
    });
    await client.query(settings.sql, settings.values);
    const checker: RealtimePermissionChecker = {
      async hasCompanyPermission(companyId, permission) {
        const result = await client.query(
          "select public.company_has_permission($1::uuid, $2) as ok",
          [companyId, permission],
        );
        return (result.rows[0] as { ok?: boolean } | undefined)?.ok === true;
      },
      async canReadConversation(conversationId) {
        const result = await client.query(
          "select public.can_read_conversation($1::uuid) as ok",
          [conversationId],
        );
        return (result.rows[0] as { ok?: boolean } | undefined)?.ok === true;
      },
      async loadRow(table, recordId) {
        const sql = LOOKUP_SQL[table];
        if (!sql) return null;
        const result = await client.query(sql, [recordId]);
        const row = (result.rows[0] as { row?: Record<string, unknown> } | undefined)?.row;
        return row && typeof row === "object" ? row : null;
      },
    };
    const value = await run(checker);
    await client.query("commit");
    return value;
  } catch {
    try {
      await client.query("rollback");
    } catch {
      // ignore rollback errors
    }
    throw new Error("realtime_authorization_failed");
  } finally {
    (client as { release?: () => void }).release?.();
  }
}

router.get("/realtime/stream", async (req, res): Promise<void> => {
  const header = req.header("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : String(req.query.access_token ?? "");
  const claims = token ? await resolveActiveFirstPartyClaims(token) : null;
  const requestedCompanyId = String(req.query.companyId ?? "").trim();
  if (!claims) {
    res.status(401).json({ error: "authentication_required" });
    return;
  }
  const profile = await pool.query(
    `select company_id, coalesce(is_super_admin, false) as is_super_admin from public.profiles where id = $1 limit 1`,
    [claims.sub],
  );
  const row = profile.rows[0] as { company_id?: string | null; is_super_admin?: boolean } | undefined;
  const isSuperAdmin = row?.is_super_admin === true;
  const profileCompanyId = typeof row?.company_id === "string" ? row.company_id : "";
  const companyId = isSuperAdmin
    ? (requestedCompanyId || profileCompanyId || String(claims.companyId ?? "")).trim()
    : profileCompanyId;
  if (!companyId) {
    res.status(403).json({ error: "forbidden" });
    return;
  }
  if (!isSuperAdmin && requestedCompanyId && requestedCompanyId !== companyId) {
    res.status(403).json({ error: "forbidden" });
    return;
  }
  if (!isSuperAdmin && claims.companyId && claims.companyId !== companyId) {
    res.status(403).json({ error: "forbidden" });
    return;
  }
  await ensureListener();
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();
  const unsubscribe = hub.subscribe(companyId, (event) => {
    void (async () => {
      const identity = { userId: claims.sub, companyId: profileCompanyId || companyId, isSuperAdmin };
      let allowed = false;
      try {
        allowed = await withSubscriberContext(identity, (checker) =>
          authorizeRealtimeEvent(identity, companyId, event, checker),
        );
      } catch {
        allowed = false;
      }
      if (!allowed) return;
      if (res.writableEnded) return;
      res.write(`data: ${JSON.stringify(minimizeRealtimeEvent(event))}\n\n`);
    })();
  });
  const heartbeat = setInterval(() => {
    void (async () => {
      const active = token ? await resolveActiveFirstPartyClaims(token) : null;
      if (!active || res.writableEnded) {
        clearInterval(heartbeat);
        clearInterval(authWatch);
        unsubscribe();
        if (!res.writableEnded) res.end();
        return;
      }
      res.write(`event: ping\ndata: ${Date.now()}\n\n`);
    })();
  }, 15000);
  const authWatch = setInterval(() => {
    void (async () => {
      const active = token ? await resolveActiveFirstPartyClaims(token) : null;
      if (active || res.writableEnded) return;
      clearInterval(heartbeat);
      clearInterval(authWatch);
      unsubscribe();
      res.end();
    })();
  }, 5000);
  req.on("close", () => {
    clearInterval(heartbeat);
    clearInterval(authWatch);
    unsubscribe();
  });
});

export default router;
