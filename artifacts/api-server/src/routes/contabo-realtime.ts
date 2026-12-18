import { Router, type IRouter } from "express";
import { pool } from "@workspace/db";
import {
  CompanyRealtimeHub,
  REALTIME_CHANNEL,
  attachListenNotify,
} from "@workspace/contabo-runtime";
import { confineToPathPrefixes } from "../middleware/confine-router-paths.js";
import { resolveActiveFirstPartyClaims } from "../lib/first-party-session.js";
const router: IRouter = Router();

router.use(confineToPathPrefixes("/realtime"));

const hub = new CompanyRealtimeHub();
let listening = false;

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
  if (row?.is_super_admin !== true && row?.company_id !== companyId) {
    res.status(403).json({ error: "forbidden" });
    return;
  }
  await ensureListener();
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();
  const unsubscribe = hub.subscribe(companyId, (event) => {
    res.write(`data: ${JSON.stringify(event)}\n\n`);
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
