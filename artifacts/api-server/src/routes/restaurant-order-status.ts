/**
 * Returns the latest restaurant customer notification state for staff.
 * This route never sends a customer message and never reads a guest phone.
 */
import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { requireSupabaseAuth } from "../middleware/supabase-auth.js";
import { confineToPathPrefixes } from "../middleware/confine-router-paths.js";
import { HttpError } from "../middleware/error-handler.js";
import {
  createUserScopedSupabaseClient,
  requireRequestAnyCompanyPermission,
} from "../lib/request-company-permission.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const router: IRouter = Router();
router.use(confineToPathPrefixes("/restaurant-orders"));
router.use(requireSupabaseAuth);

function companyOf(req: Request): string {
  const companyId = req.supabaseCompanyId;
  if (!companyId) throw new HttpError(401, "Authenticated company context required", "unauthorized");
  return companyId;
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
      "restaurant.orders.view",
    ]);
    const userClient = createUserScopedSupabaseClient(req);
    const latest = await userClient.rpc("restaurant_order_customer_notification_latest", { p_order_id: orderId });
    if (latest.error) throw new Error(latest.error.message);
    const notification = latest.data as { state?: string; lastError?: string | null; eventKey?: string } | null;
    return {
      delivery_state: notification?.state ?? null,
      event_key: notification?.eventKey ?? null,
      last_error: notification?.lastError ?? null,
    };
  }),
);

export default router;
