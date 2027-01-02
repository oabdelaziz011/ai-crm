import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { isAllowedCorsOrigin } from "../middleware/cors.js";
import { publicRestaurantWebsiteRateLimiter } from "../middleware/rate-limit.js";
import { CompanyPaymentError } from "../services/company-payments/company-payment-service.js";
import { getCompanyPaymentService } from "../services/company-payments/company-payment-service-instance.js";

export const COMPANY_PAYMENT_PUBLIC_PREFIX = "/api/public/company-payments";

const router: IRouter = Router();
router.use(publicRestaurantWebsiteRateLimiter);

router.use((req, res, next) => {
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : "";
  if (origin && isAllowedCorsOrigin(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "POST,OPTIONS");
  }
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  next();
});

function handle(work: (req: Request) => Promise<unknown>) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json(await work(req));
    } catch (error) {
      if (error instanceof CompanyPaymentError) {
        res.status(error.status).json({ error: error.code });
        return;
      }
      next(error);
    }
  };
}

function bodyOf(req: Request): { slug: string; targetId: string; phone: string } {
  const body = (req.body ?? {}) as Record<string, unknown>;
  return {
    slug: typeof body.slug === "string" ? body.slug.trim() : "",
    targetId: typeof body.targetId === "string" ? body.targetId.trim() : "",
    phone: typeof body.phone === "string" ? body.phone.trim() : "",
  };
}

router.post("/shop-checkout", handle(async (req) => {
  const body = bodyOf(req);
  if (!body.slug || !body.targetId || body.phone.length < 6) throw new CompanyPaymentError("order_not_found");
  return getCompanyPaymentService().createPublicCheckout({ ...body, module: "products" });
}));

router.post("/booking-checkout", handle(async (req) => {
  const body = bodyOf(req);
  if (!body.slug || !body.targetId || body.phone.length < 6) throw new CompanyPaymentError("booking_not_found");
  return getCompanyPaymentService().createPublicCheckout({ ...body, module: "reservations" });
}));

export default router;
