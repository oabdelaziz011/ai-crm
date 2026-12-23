/**
 * Sends the latest queued restaurant order status message to the customer.
 * Local outbound stays blocked unless the local integration flags allow it.
 */
import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import i18next from "i18next";
import en from "@login-app/locales/en/common.json" with { type: "json" };
import { WhatsAppRenderer } from "@login-app/lib/notifications/providers/whatsapp/renderer/whatsapp-renderer";
import { createWhatsAppProvider } from "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-provider";
import { createWhatsAppMessagesCommercialPort } from "../platform/whatsapp-messages-commercial-adapter.js";
import { resolveWhatsAppProviderTransport } from "../platform/resolve-whatsapp-provider-transport.js";
import { requireSupabaseAuth } from "../middleware/supabase-auth.js";
import { confineToPathPrefixes } from "../middleware/confine-router-paths.js";
import { HttpError } from "../middleware/error-handler.js";
import {
  createUserScopedSupabaseClient,
  requireRequestAnyCompanyPermission,
} from "../lib/request-company-permission.js";
import { isLocalExternalOutboundPermitted } from "../lib/local-outbound-guard.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const router: IRouter = Router();
router.use(confineToPathPrefixes("/restaurant-orders"));
router.use(requireSupabaseAuth);

void i18next.init({
  lng: "en",
  resources: { en: { common: en } },
});

function companyOf(req: Request): string {
  const companyId = req.supabaseCompanyId;
  if (!companyId) throw new HttpError(401, "Authenticated company context required", "unauthorized");
  return companyId;
}

function getServiceClient() {
  const url = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase service credentials missing");
  return createClient(url, key);
}

async function createProvider(client: SupabaseClient, companyId: string) {
  const t = i18next.getFixedT("en", "common");
  const renderer = WhatsAppRenderer.fromI18n(t);
  const providerClient = client as unknown as Parameters<typeof createWhatsAppProvider>[0];
  const transport = await resolveWhatsAppProviderTransport(client, companyId);
  return createWhatsAppProvider(providerClient, transport, renderer, {
    whatsappMessagesCommercial: createWhatsAppMessagesCommercialPort(
      client as unknown as Parameters<typeof createWhatsAppMessagesCommercialPort>[0],
    ),
  });
}

function handle(work: (req: Request) => Promise<unknown>) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json(await work(req));
    } catch (error) {
      next(error);
    }
  };
}

router.post(
  "/restaurant-orders/:orderId/status-message",
  handle(async (req) => {
    const companyId = companyOf(req);
    const orderId = String(req.params.orderId ?? "");
    if (!UUID_PATTERN.test(orderId)) throw new HttpError(404, "Order not found.", "order_not_found");
    await requireRequestAnyCompanyPermission(req, companyId, [
      "restaurant.pos.manage",
      "restaurant.orders.manage",
      "restaurant.kitchen.manage",
    ]);
    const userClient = createUserScopedSupabaseClient(req);
    let latest = await userClient.rpc("restaurant_order_status_message_latest", { p_order_id: orderId });
    if (latest.error) throw new Error(latest.error.message);
    if (!latest.data) {
      const queued = await userClient.rpc("restaurant_order_queue_status_message", { p_order_id: orderId });
      if (queued.error) throw new Error(queued.error.message);
      latest = await userClient.rpc("restaurant_order_status_message_latest", { p_order_id: orderId });
      if (latest.error) throw new Error(latest.error.message);
    }
    const message = latest.data as { id?: string; phone?: string | null; body?: string; delivery_state?: string } | null;
    if (!message?.id) return { delivery_state: "skipped" };
    if (!message.phone) {
      await userClient.rpc("restaurant_order_status_message_mark", { p_message_id: message.id, p_state: "skipped" });
      return { delivery_state: "skipped" };
    }
    if (!isLocalExternalOutboundPermitted()) {
      await userClient.rpc("restaurant_order_status_message_mark", { p_message_id: message.id, p_state: "blocked" });
      return { delivery_state: "blocked", body: message.body };
    }
    try {
      const provider = await createProvider(getServiceClient(), companyId);
      await provider.sendFreeformText(companyId, message.phone, message.body ?? "");
      await userClient.rpc("restaurant_order_status_message_mark", { p_message_id: message.id, p_state: "sent" });
      return { delivery_state: "sent" };
    } catch {
      return { delivery_state: message.delivery_state ?? "queued" };
    }
  }),
);

export default router;

