import { Router, type IRouter, type Request, type Response } from "express";
import { logger } from "../lib/logger.js";
import { CompanyPaymentError } from "../services/company-payments/company-payment-service.js";
import { getCompanyPaymentService } from "../services/company-payments/company-payment-service-instance.js";

export const COMPANY_PAYMENT_WEBHOOK_PREFIX = "/api/company-payments/webhooks";

const router: IRouter = Router();

async function handleCompanyWebhook(req: Request, res: Response): Promise<void> {
  try {
    const outcome = await getCompanyPaymentService().handleWebhook({
      provider: String(req.params.provider),
      companyId: String(req.params.companyId),
      accountId: req.params.accountId ? String(req.params.accountId) : null,
      rawBody: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
      headers: req.headers,
      query: req.query as Record<string, unknown>,
    });
    res.status(outcome.httpStatus).json(outcome.body);
  } catch (error) {
    if (error instanceof CompanyPaymentError) {
      res.status(error.status).json({ error: error.code });
      return;
    }
    logger.error({ companyPayments: true, errorName: error instanceof Error ? error.name : typeof error }, "company payment webhook failed");
    res.status(503).json({ error: "unavailable" });
  }
}

router.post("/:provider/:companyId/:accountId", (req, res) => {
  void handleCompanyWebhook(req, res);
});
router.post("/:provider/:companyId", (req, res) => {
  void handleCompanyWebhook(req, res);
});

export default router;
