import express, { type Express } from "express";
import pinoHttp from "pino-http";
import { pool } from "@workspace/db";
import router from "./routes/index.js";
import webhooksRouter from "./routes/webhooks.js";
import smsWebhooksRouter from "./routes/sms-webhooks.js";
import publicWebChatRouter from "./routes/public-web-chat.js";
import publicRestaurantWebsiteRouter from "./routes/public-restaurant-website.js";
import restaurantPaymentWebhooksRouter, { restaurantPaymentSandboxRouter } from "./routes/restaurant-payment-webhooks.js";
import { RESTAURANT_PAYMENT_WEBHOOK_PREFIX } from "./services/restaurant-payments/restaurant-payment-service.js";
import companyPaymentPublicRouter, { COMPANY_PAYMENT_PUBLIC_PREFIX } from "./routes/company-payment-public.js";
import publicPortalRouter, { PUBLIC_PORTAL_PREFIX } from "./routes/public-portal.js";
import companyPaymentWebhooksRouter, { COMPANY_PAYMENT_WEBHOOK_PREFIX } from "./routes/company-payment-webhooks.js";
import publicCompanyBrandingRouter, {
  PUBLIC_COMPANY_BRANDING_ROUTE_PREFIX,
} from "./routes/public-company-branding.js";
import { PUBLIC_WEB_CHAT_ROUTE_PREFIX } from "./services/public-web-chat/public-web-chat-config.js";
import { PUBLIC_RESTAURANT_WEBSITE_ROUTE_PREFIX } from "./services/public-restaurant-website/public-restaurant-website-config.js";
import { logger } from "./lib/logger.js";
import { applySecurityMiddleware } from "./middleware/security.js";
import { apiCorsMiddleware } from "./middleware/cors.js";
import { globalRateLimiter } from "./middleware/rate-limit.js";
import { requestContextMiddleware } from "./middleware/request-context.js";
import { metricsMiddleware } from "./middleware/metrics.js";
import { errorHandler, notFoundHandler } from "./middleware/error-handler.js";
import { authEmailRedirectMiddleware } from "./middleware/auth-email-redirect.js";
import { loadPlatformEnv } from "./config/env.js";
import {
  applySharedBodyParsers,
  SMS_WEBHOOK_LIMIT,
  WEBHOOK_JSON_LIMIT,
} from "./http/body-limits.js";
import { createRequire } from "node:module";
import { createApiSessionMiddleware } from "./session/create-api-session.js";
import { createSessionQueryClient } from "./session/create-session-client.js";
import { PostgresSessionStore } from "./session/postgres-session-store.js";

const env = loadPlatformEnv();
const requireFromApp = createRequire(import.meta.url);

const app: Express = express();

app.set("trust proxy", 1);
// CORS first so preflight always gets ACAO headers even if later middleware fails.
app.use(apiCorsMiddleware);
// Misconfigured Supabase Site URL may send recovery/invite codes to api-server:3000.
app.use(authEmailRedirectMiddleware);
applySecurityMiddleware(app);
app.use(requestContextMiddleware);
app.use(metricsMiddleware);

app.use(
  pinoHttp({
    logger,
    genReqId: (req) => req.requestId ?? req.id,
    customProps: (req) => ({
      correlationId: req.correlationId,
    }),
    serializers: {
      req(req) {
        return {
          id: req.id,
          correlationId: req.correlationId,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);

app.use(globalRateLimiter);

// Twilio SMS webhooks are form-urlencoded (not JSON) and need X-Twilio-Signature over POST params.
app.use(
  "/api/webhooks/sms",
  express.urlencoded({ extended: false, limit: SMS_WEBHOOK_LIMIT }),
  smsWebhooksRouter,
);

// Restaurant merchant payments verify each restaurant's own signature over the raw body.
app.use(
  RESTAURANT_PAYMENT_WEBHOOK_PREFIX,
  express.raw({ type: () => true, limit: WEBHOOK_JSON_LIMIT }),
  restaurantPaymentWebhooksRouter,
);
app.use("/api/public/restaurant-payments", restaurantPaymentSandboxRouter);
app.use(
  COMPANY_PAYMENT_WEBHOOK_PREFIX,
  express.raw({ type: () => true, limit: WEBHOOK_JSON_LIMIT }),
  companyPaymentWebhooksRouter,
);
app.use(COMPANY_PAYMENT_PUBLIC_PREFIX, express.json({ limit: "32kb" }), companyPaymentPublicRouter);
app.use(PUBLIC_PORTAL_PREFIX, express.json({ limit: "32kb" }), publicPortalRouter);

// Other webhook routes require raw body for Meta/signature validation.
app.use(
  "/api/webhooks",
  express.raw({ type: "application/json", limit: WEBHOOK_JSON_LIMIT }),
  webhooksRouter,
);

// Public Web Chat: own body limit + CORS; outside the dashboard auth/session chain.
app.use(PUBLIC_WEB_CHAT_ROUTE_PREFIX, publicWebChatRouter);

// Public restaurant ordering uses its own cookie, not the dashboard connect.sid session.
app.use(PUBLIC_RESTAURANT_WEBSITE_ROUTE_PREFIX, publicRestaurantWebsiteRouter);

// Local product-gallery images for WhatsApp (Meta fetches via the developer tunnel).
app.use(PUBLIC_COMPANY_BRANDING_ROUTE_PREFIX, publicCompanyBrandingRouter);

app.use("/api/storage/object", express.raw({ type: () => true, limit: "32mb" }));
applySharedBodyParsers(app);

const sessionClient =
  env.nodeEnv === "production"
    ? createSessionQueryClient({
        sharedPool: pool,
        // Only invoked when SESSION_DATABASE_URL differs from DATABASE_URL.
        createPool: (connectionString) => {
          const pg = requireFromApp("pg") as typeof import("pg");
          return new pg.Pool({
            connectionString,
            max: 2,
            idleTimeoutMillis: 10_000,
            connectionTimeoutMillis: 5_000,
          });
        },
      })
    : null;
const sessionStore =
  env.nodeEnv === "production" && sessionClient
    ? new PostgresSessionStore(sessionClient.client, {
        onError: (error, meta) => {
          if (meta?.kind === "pooler_enoidentifier") {
            // Non-blocking Contabo pooler tenant noise; login/session paths remain healthy.
            logger.info(
              { err: error, code: "session_prune_pooler_enoidentifier" },
              "Session store prune skipped (pooler identifier). Set SESSION_DATABASE_URL to a direct loopback Postgres port when available.",
            );
            return;
          }
          logger.warn({ err: error }, "Session store prune failed");
        },
      })
    : undefined;
if (sessionStore) app.set("sessionStore", sessionStore);
app.use(
  createApiSessionMiddleware({
    nodeEnv: env.nodeEnv,
    sessionSecret: env.sessionSecret,
    store: sessionStore,
  }),
);

app.use("/api", router);
app.use(notFoundHandler);
app.use(errorHandler);

export default app;
