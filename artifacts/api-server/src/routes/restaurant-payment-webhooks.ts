/**
 * Restaurant merchant payment webhooks and the sandbox checkout landing page.
 * Separate from /api/webhooks (channels) and from SaaS billing webhooks.
 *
 * The webhook router expects the raw request body (express.raw in app.ts).
 */
import { Router, type IRouter } from "express";
import { logger } from "../lib/logger.js";
import { RestaurantPaymentError, type RestaurantPaymentService } from "../services/restaurant-payments/restaurant-payment-service.js";
import { getRestaurantPaymentService } from "../services/restaurant-payments/restaurant-payment-service-instance.js";

export function createRestaurantPaymentWebhookRouter(
  resolveService: () => Pick<RestaurantPaymentService, "handleWebhook">,
): IRouter {
  const router = Router();
  const handleWebhook = async (req: { params: Record<string, string>; body: unknown; headers: Record<string, unknown>; query: unknown }, res: { status: (code: number) => { json: (body: unknown) => void } }) => {
    try {
      const outcome = await resolveService().handleWebhook({
        provider: String(req.params.provider),
        companyId: String(req.params.companyId),
        accountId: req.params.accountId ? String(req.params.accountId) : null,
        rawBody: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
        headers: req.headers as Record<string, string | string[] | undefined>,
        query: req.query as Record<string, unknown>,
      });
      res.status(outcome.httpStatus).json(outcome.body);
    } catch (error) {
      if (error instanceof RestaurantPaymentError) {
        res.status(error.status).json({ error: error.code });
        return;
      }
      // A non-2xx answer lets the provider deliver again.
      logger.error(
        { restaurantPayments: true, errorName: error instanceof Error ? error.name : typeof error },
        "restaurant payment webhook failed",
      );
      res.status(503).json({ error: "unavailable" });
    }
  };
  router.post("/:provider/:companyId/:accountId", (req, res) => {
    void handleWebhook(req, res);
  });
  router.post("/:provider/:companyId", (req, res) => {
    void handleWebhook(req, res);
  });
  return router;
}

/** A redirect target only. It reads nothing and never marks anything paid. */
export const restaurantPaymentSandboxRouter: IRouter = Router();

restaurantPaymentSandboxRouter.get("/sandbox/:attemptId", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res
    .status(200)
    .type("html")
    .send(
      "<!doctype html><meta charset=\"utf-8\"><title>Sandbox checkout</title>" +
        "<h1>Sandbox checkout</h1><p>This is a test page. No money is taken and this page does not " +
        "mark the order as paid. The order is paid only after a signed payment webhook is received.</p>",
    );
});

export default createRestaurantPaymentWebhookRouter(getRestaurantPaymentService);
