import express, { Router, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import { publicRestaurantWebsiteRateLimiter } from "../middleware/rate-limit.js";
import { logger } from "../lib/logger.js";
import {
  PUBLIC_RESTAURANT_WEBSITE_ROUTE_PREFIX,
  RESTAURANT_WEBSITE_CSRF_HEADER,
  RESTAURANT_WEBSITE_SESSION_COOKIE,
} from "../services/public-restaurant-website/public-restaurant-website-config.js";
import { RestaurantWebsiteError } from "../services/public-restaurant-website/restaurant-website-errors.js";
import type { RestaurantWebsiteService } from "../services/public-restaurant-website/public-restaurant-website-service.js";
import {
  clearRestaurantSessionCookie,
  cookieMaxAgeSeconds,
  readRequestCookie,
  serializeRestaurantSessionCookie,
} from "../services/public-restaurant-website/session-token.js";

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function sendError(res: Response, error: RestaurantWebsiteError): void {
  res.status(error.status).json({ error: error.code });
}

export function createPublicRestaurantWebsiteRouter(options: {
  service: RestaurantWebsiteService;
  nodeEnv?: string;
  /** Required in production mount; tests inject a stub to avoid cors/@login-app imports. */
  allowOrigin: (origin: string) => boolean;
  rateLimiter?: RequestHandler;
}): Router {
  const router = Router();
  const secure = (options.nodeEnv ?? process.env.NODE_ENV) === "production";
  const allowOrigin = options.allowOrigin;
  const rateLimiter = options.rateLimiter ?? publicRestaurantWebsiteRateLimiter;

  router.use((req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Vary", "Origin");
    const origin = req.header("origin");
    if (origin) {
      if (!allowOrigin(origin)) {
        sendError(res, new RestaurantWebsiteError(403, "origin_rejected"));
        return;
      }
    } else if (req.method !== "GET" && req.method !== "HEAD") {
      sendError(res, new RestaurantWebsiteError(403, "origin_rejected"));
      return;
    }
    next();
  });

  router.use(rateLimiter);
  router.use(express.json({ limit: "32kb", strict: true }));

  const run = (handler: (req: Request, res: Response) => Promise<void>) =>
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        await handler(req, res);
      } catch (error) {
        if (error instanceof RestaurantWebsiteError) {
          sendError(res, error);
          return;
        }
        next(error);
      }
    };

  function proof(req: Request, body: Record<string, unknown>) {
    const header = req.get(RESTAURANT_WEBSITE_CSRF_HEADER);
    const bodyToken = typeof body.csrf === "string" ? body.csrf : null;
    if (bodyToken && header && bodyToken !== header) {
      throw new RestaurantWebsiteError(403, "csrf_invalid");
    }
    return {
      slug: body.slug ?? req.query.slug,
      cookieToken: readRequestCookie(req.header("cookie"), RESTAURANT_WEBSITE_SESSION_COOKIE),
      csrfToken: header ?? null,
    };
  }

  router.post("/session", run(async (req, res) => {
    const body = asRecord(req.body);
    const opened = await options.service.openSession(body.slug);
    res.setHeader("Set-Cookie", serializeRestaurantSessionCookie(
      opened.cookieToken,
      cookieMaxAgeSeconds(opened.expiresAt),
      secure,
    ));
    res.status(201).json({
      csrfToken: opened.csrfToken,
      expiresAt: opened.expiresAt,
      sessionId: opened.sessionId,
    });
  }));

  router.get("/menu", run(async (req, res) => {
    const menu = await options.service.menu(req.query.slug, req.query.lang, req.query.branchId);
    res.status(200).json({ menu });
  }));

  router.post("/cart/create", run(async (req, res) => {
    const body = asRecord(req.body);
    const cart = await options.service.createCart(proof(req, body), body.branchId);
    res.status(200).json(cart);
  }));

  router.post("/cart/items", run(async (req, res) => {
    const body = asRecord(req.body);
    res.status(200).json(await options.service.changeItems(proof(req, body), body));
  }));

  router.post("/cart/fulfillment", run(async (req, res) => {
    const body = asRecord(req.body);
    res.status(200).json(await options.service.setFulfillment(proof(req, body), body));
  }));

  router.post("/cart/guest-contact", run(async (req, res) => {
    const body = asRecord(req.body);
    res.status(200).json(await options.service.setGuest(proof(req, body), body));
  }));

  router.post("/cart/price", run(async (req, res) => {
    const body = asRecord(req.body);
    res.status(200).json(await options.service.price(proof(req, body)));
  }));

  router.post("/checkout/confirm", run(async (req, res) => {
    const body = asRecord(req.body);
    const confirmed = await options.service.confirm(proof(req, body), body);
    res.setHeader("Set-Cookie", clearRestaurantSessionCookie(secure));
    res.status(200).json(confirmed);
  }));

  router.get("/order/track", run(async (req, res) => {
    const order = await options.service.track(req.query.slug, req.query.orderRef, req.query.token);
    res.status(200).json({ order });
  }));

  router.post("/order/track", run(async (req, res) => {
    const body = asRecord(req.body);
    const order = await options.service.track(body.slug, body.orderRef, body.token);
    res.status(200).json({ order });
  }));

  router.use((req, res) => {
    sendError(res, new RestaurantWebsiteError(404, "website_unavailable"));
  });

  router.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const type = (error as { type?: string } | null)?.type;
    if (type === "entity.too.large") {
      sendError(res, new RestaurantWebsiteError(413, "invalid_request"));
      return;
    }
    if (type === "entity.parse.failed" || type === "encoding.unsupported" || type === "charset.unsupported") {
      sendError(res, new RestaurantWebsiteError(400, "invalid_request"));
      return;
    }
    logger.warn({ publicRestaurantWebsite: true, errorName: error instanceof Error ? error.name : typeof error }, "public restaurant website failed");
    sendError(res, new RestaurantWebsiteError(503, "unavailable"));
  });

  return router;
}

export const publicRestaurantWebsiteCookiePath = PUBLIC_RESTAURANT_WEBSITE_ROUTE_PREFIX;
