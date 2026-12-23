import { Router, type NextFunction, type Request, type Response } from "express";
import { isAllowedCorsOrigin } from "../middleware/cors.js";
import { createServiceDataClient } from "../platform/service-data-client.js";
import { createPublicRestaurantWebsiteRouter } from "./public-restaurant-website-router.js";
import { createPublicRestaurantWebsiteService } from "../services/public-restaurant-website/public-restaurant-website-service.js";
import { getRestaurantPaymentService } from "../services/restaurant-payments/restaurant-payment-service-instance.js";
import {
  createSupabaseRestaurantWebsiteStore,
  type RestaurantWebsiteDb,
} from "../services/public-restaurant-website/supabase-restaurant-website-store.js";

let router: Router | null = null;

function resolveRouter(): Router {
  if (router) return router;
  const client = createServiceDataClient();
  const service = createPublicRestaurantWebsiteService(
    createSupabaseRestaurantWebsiteStore(client as unknown as RestaurantWebsiteDb),
    {
      async createPaymentLink(input) {
        const link = await getRestaurantPaymentService().createPaymentLink({
          companyId: input.companyId,
          orderId: input.orderId,
        });
        return { checkoutUrl: link.checkoutUrl, paymentStatus: "pending" };
      },
    },
  );
  router = createPublicRestaurantWebsiteRouter({
    service,
    nodeEnv: process.env.NODE_ENV,
    allowOrigin: isAllowedCorsOrigin,
  });
  return router;
}

/** Lazy so importing this module does not open the data pool. */
const publicRestaurantWebsiteRouter = (req: Request, res: Response, next: NextFunction): void => {
  resolveRouter()(req, res, next);
};

export default publicRestaurantWebsiteRouter;
