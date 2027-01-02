import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { requireSupabaseAuth } from "../middleware/supabase-auth.js";
import { confineToPathPrefixes } from "../middleware/confine-router-paths.js";
import { HttpError } from "../middleware/error-handler.js";
import { requireRequestAnyCompanyPermission, requireRequestCompanyPermission } from "../lib/request-company-permission.js";
import { CompanyPaymentError } from "../services/company-payments/company-payment-service.js";
import { getCompanyPaymentService } from "../services/company-payments/company-payment-service-instance.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const router: IRouter = Router();
router.use(confineToPathPrefixes("/company-payments"));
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
      if (error instanceof CompanyPaymentError) {
        next(new HttpError(error.status, "The company payment request was rejected.", error.code));
        return;
      }
      next(error);
    }
  };
}

router.post("/company-payments/account/verify", handle(async (req) => {
  const companyId = companyOf(req);
  await requireRequestAnyCompanyPermission(req, companyId, ["settings.edit", "restaurant.payments.manage"]);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const accountId = typeof body.accountId === "string" ? body.accountId : null;
  if (accountId && !UUID_PATTERN.test(accountId)) throw new HttpError(404, "Payment account not found.", "merchant_account_not_found");
  return getCompanyPaymentService().verifyAccount({ companyId, accountId });
}));

router.post("/company-payments/orders/:targetId/payment-link", handle(async (req) => {
  const companyId = companyOf(req);
  await requireRequestCompanyPermission(req, companyId, "settings.edit");
  const targetId = String(req.params.targetId ?? "");
  if (!UUID_PATTERN.test(targetId)) throw new HttpError(404, "Order not found.", "order_not_found");
  const body = (req.body ?? {}) as Record<string, unknown>;
  const module = body.module === "reservations" ? "reservations" : body.module === "products" ? "products" : null;
  if (!module) throw new HttpError(400, "A payment module is required.", "order_not_found");
  return getCompanyPaymentService().createStaffCheckout({ companyId, module, targetId, replace: body.replace === true });
}));

router.post("/company-payments/attempts/:attemptId/refunds", handle(async (req) => {
  const companyId = companyOf(req);
  await requireRequestCompanyPermission(req, companyId, "settings.edit");
  const attemptId = String(req.params.attemptId ?? "");
  if (!UUID_PATTERN.test(attemptId)) throw new HttpError(404, "Payment not found.", "order_not_found");
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (typeof body.amount !== "number" || !Number.isFinite(body.amount) || body.amount <= 0) {
    throw new HttpError(400, "A positive refund amount is required.", "invalid_refund_amount");
  }
  if (typeof body.idempotencyKey !== "string" || !/^[\x21-\x7E]{8,200}$/.test(body.idempotencyKey)) {
    throw new HttpError(400, "idempotencyKey is required.", "invalid_idempotency_key");
  }
  const reason = typeof body.reason === "string" && body.reason.trim() ? body.reason.trim().slice(0, 500) : null;
  return getCompanyPaymentService().refundAttempt({
    companyId,
    attemptId,
    amount: body.amount,
    reason,
    idempotencyKey: body.idempotencyKey,
  });
}));

export default router;
