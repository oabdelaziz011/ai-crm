import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { isAllowedCorsOrigin } from "../middleware/cors.js";
import { createServiceDataClient } from "../platform/service-data-client.js";
import {
  createPublicPortalService,
  PublicPortalError,
  type PublicPortalService,
} from "../services/public-portal/public-portal-service.js";

export const PUBLIC_PORTAL_PREFIX = "/api/public/portal";

const publicPortalRateLimiter = rateLimit({
  windowMs: 60_000,
  max: 180,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.method === "OPTIONS",
  message: { error: "rate_limit_exceeded" },
});

let service: PublicPortalService | null = null;

function portalService(): PublicPortalService {
  service ??= createPublicPortalService(createServiceDataClient());
  return service;
}

const router: IRouter = Router();
router.use(publicPortalRateLimiter);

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
      if (error instanceof PublicPortalError) {
        res.status(error.status).json({ error: error.code });
        return;
      }
      next(error);
    }
  };
}

function bodyOf(req: Request): Record<string, unknown> {
  return req.body && typeof req.body === "object" && !Array.isArray(req.body)
    ? (req.body as Record<string, unknown>)
    : {};
}

router.post("/profile", handle(async (req) => portalService().profile(bodyOf(req))));
router.post("/catalog", handle(async (req) => portalService().catalog(bodyOf(req))));
router.post("/slots", handle(async (req) => portalService().slots(bodyOf(req))));
router.post("/book", handle(async (req) => portalService().book(bodyOf(req))));

export default router;
