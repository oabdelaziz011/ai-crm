/**
 * Authenticated staff actions on the company's own restaurant merchant account.
 * Company identity comes from the session only; bodies never name a company.
 */
import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { requireSupabaseAuth } from "../middleware/supabase-auth.js";
import { confineToPathPrefixes } from "../middleware/confine-router-paths.js";
import { HttpError } from "../middleware/error-handler.js";
import {
  createUserScopedSupabaseClient,
  requireRequestAnyCompanyPermission,
  requireRequestCompanyPermission,
} from "../lib/request-company-permission.js";
import { RestaurantPaymentError } from "../services/restaurant-payments/restaurant-payment-service.js";
import { getRestaurantPaymentService } from "../services/restaurant-payments/restaurant-payment-service-instance.js";

const MANAGE = "restaurant.payments.manage";
const ORDERS_MANAGE = "restaurant.orders.manage";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const router: IRouter = Router();
router.use(confineToPathPrefixes("/restaurant-payments"));
router.use(requireSupabaseAuth);

function companyOf(req: Request): string {
  const companyId = req.supabaseCompanyId;
  if (!companyId) throw new HttpError(401, "Authenticated company context required", "unauthorized");
  return companyId;
}

function orderIdOf(req: Request): string {
  const orderId = String(req.params.orderId ?? "");
  if (!UUID_PATTERN.test(orderId)) throw new HttpError(404, "Order not found.", "order_not_found");
  return orderId;
}

function handle(work: (req: Request) => Promise<unknown>) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json(await work(req));
    } catch (error) {
      if (error instanceof RestaurantPaymentError) {
        next(new HttpError(error.status, "The restaurant payment request was rejected.", error.code));
        return;
      }
      next(error);
    }
  };
}

router.post(
  "/restaurant-payments/account/verify",
  handle(async (req) => {
    const companyId = companyOf(req);
    await requireRequestCompanyPermission(req, companyId, MANAGE);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const accountId = typeof body.accountId === "string" ? body.accountId : null;
    if (accountId && !UUID_PATTERN.test(accountId)) throw new HttpError(404, "Payment account not found.", "merchant_account_not_found");
    return getRestaurantPaymentService().verifyAccount({ companyId, accountId });
  }),
);

router.post(
  "/restaurant-payments/orders/:orderId/payment-link",
  handle(async (req) => {
    const companyId = companyOf(req);
    const orderId = orderIdOf(req);
    await requireRequestAnyCompanyPermission(req, companyId, [MANAGE, ORDERS_MANAGE, "restaurant.pos.manage"]);
    // Row level security decides whether this staff member may see the order's branch.
    const { data, error } = await createUserScopedSupabaseClient(req)
      .from("restaurant_orders")
      .select("id")
      .eq("company_id", companyId)
      .eq("id", orderId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new HttpError(404, "Order not found.", "order_not_found");
    const body = (req.body ?? {}) as Record<string, unknown>;
    return getRestaurantPaymentService().createPaymentLink({ companyId, orderId, replace: body.replace === true });
  }),
);

router.post(
  "/restaurant-payments/orders/:orderId/refunds",
  handle(async (req) => {
    const companyId = companyOf(req);
    const orderId = orderIdOf(req);
    await requireRequestCompanyPermission(req, companyId, MANAGE);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { amount, idempotencyKey } = body;
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0 || amount > 9_999_999_999) {
      throw new HttpError(400, "A positive refund amount is required.", "invalid_refund_amount");
    }
    if (typeof idempotencyKey !== "string" || !/^[\x21-\x7E]{8,200}$/.test(idempotencyKey)) {
      throw new HttpError(400, "idempotencyKey is required.", "invalid_idempotency_key");
    }
    const reason = typeof body.reason === "string" && body.reason.trim() ? body.reason.trim().slice(0, 500) : null;
    return getRestaurantPaymentService().refundOrder({
      companyId,
      orderId,
      amount,
      reason,
      idempotencyKey,
      staffDb: createUserScopedSupabaseClient(req),
    });
  }),
);

export default router;
