import { Router, type IRouter } from "express";
import { pool } from "@workspace/db";
import {
  CompanyRealtimeHub,
  REALTIME_CHANNEL,
  attachListenNotify,
  tenantContextSql,
  type RealtimeEvent,
} from "@workspace/contabo-runtime";
import { confineToPathPrefixes } from "../middleware/confine-router-paths.js";
import { resolveActiveFirstPartyClaims } from "../lib/first-party-session.js";

const router: IRouter = Router();

router.use(confineToPathPrefixes("/realtime"));

const hub = new CompanyRealtimeHub();
let listening = false;

const CONVERSATION_REALTIME_TABLES = new Set(["conversations", "conversation_messages"]);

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
  const handle = attachListenNotify(hub, () => undefined);
  client.on("notification", (message) => {
    if (message.channel === REALTIME_CHANNEL && message.payload) handle(message.payload);
  });
  client.on("error", (error) => {
    listening = false;
    client.release(error instanceof Error ? error : undefined);
  });
}

/**
 * Drop conversation / message bodies the subscriber cannot SELECT under
 * Phase 6D (`conversation_visible_to_caller` / `can_read_conversation`).
 * Company membership alone must not stream other agents' threads.
 */
async function mayDeliverConversationRealtime(input: {
  userId: string;
  companyId: string;
  isSuperAdmin: boolean;
  event: RealtimeEvent;
}): Promise<boolean> {
  if (!CONVERSATION_REALTIME_TABLES.has(input.event.table)) {
    return true;
  }
  if (input.isSuperAdmin) {
    return true;
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("set local role authenticated");
    const settings = tenantContextSql({
      userId: input.userId,
      role: "authenticated",
      companyId: input.companyId,
      isSuperAdmin: false,
    });
    await client.query(settings.sql, settings.values);

    let conversationId: string | null = null;
    if (input.event.table === "conversations") {
      conversationId = input.event.recordId;
    } else {
      const row = (input.event.new ?? input.event.old) as Record<string, unknown> | null | undefined;
      const fromPayload = row?.conversation_id;
      conversationId = typeof fromPayload === "string" ? fromPayload : null;
      if (!conversationId) {
        const lookup = await client.query(
          `select conversation_id::text as cid from public.conversation_messages where id = $1::uuid`,
          [input.event.recordId],
        );
        const cid = (lookup.rows[0] as { cid?: string | null } | undefined)?.cid;
        conversationId = typeof cid === "string" ? cid : null;
      }
    }

    if (!conversationId) {
      await client.query("rollback");
      return false;
    }

    const result = await client.query(
      `select public.can_read_conversation($1::uuid) as ok`,
      [conversationId],
    );
    await client.query("commit");
    return (result.rows[0] as { ok?: boolean } | undefined)?.ok === true;
  } catch {
    try {
      await client.query("rollback");
    } catch {
      // ignore rollback errors
    }
    return false;
  } finally {
    (client as { release?: () => void }).release?.();
  }
}

router.get("/realtime/stream", async (req, res): Promise<void> => {
  const header = req.header("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : String(req.query.access_token ?? "");
  const claims = token ? await resolveActiveFirstPartyClaims(token) : null;
  const companyId = String(req.query.companyId ?? claims?.companyId ?? "").trim();
  if (!claims || !companyId) {
    res.status(401).json({ error: "authentication_required" });
    return;
  }
  const profile = await pool.query(
    `select company_id, coalesce(is_super_admin, false) as is_super_admin from public.profiles where id = $1 limit 1`,
    [claims.sub],
  );
  const row = profile.rows[0] as { company_id?: string | null; is_super_admin?: boolean } | undefined;
  const isSuperAdmin = row?.is_super_admin === true;
  if (!isSuperAdmin && row?.company_id !== companyId) {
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
      const allowed = await mayDeliverConversationRealtime({
        userId: claims.sub,
        companyId,
        isSuperAdmin,
        event,
      });
      if (!allowed) return;
      if (res.writableEnded) return;
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    })();
  });
  const heartbeat = setInterval(() => {
    res.write(`event: ping\ndata: ${Date.now()}\n\n`);
  }, 15000);
  req.on("close", () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
});

export default router;
