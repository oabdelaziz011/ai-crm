/**
 * Authenticated restaurant delivery routing. Company comes from the session.
 * The customer never selects a branch.
 */
import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { requireSupabaseAuth } from "../middleware/supabase-auth.js";
import { confineToPathPrefixes } from "../middleware/confine-router-paths.js";
import { HttpError } from "../middleware/error-handler.js";
import {
  createUserScopedSupabaseClient,
  requireRequestAnyCompanyPermission,
} from "../lib/request-company-permission.js";
import {
  normalizeRestaurantDeliveryLocation,
  RESTAURANT_NEEDS_PRECISE_LOCATION_HANDOFF,
  RestaurantDeliveryLocationError,
} from "../services/restaurant-delivery-routing/location.js";

const router: IRouter = Router();
router.use(confineToPathPrefixes("/restaurant-delivery"));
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
  "/restaurant-delivery/route-resolve",
  handle(async (req) => {
    const companyId = companyOf(req);
    await requireRequestAnyCompanyPermission(req, companyId, [
      "restaurant.orders.view",
      "restaurant.orders.manage",
      "restaurant.pos.manage",
      "restaurant.settings.view",
      "restaurant.settings.manage",
    ]);
    let location;
    try {
      location = normalizeRestaurantDeliveryLocation(req.body?.location ?? req.body);
    } catch (error) {
      if (error instanceof RestaurantDeliveryLocationError) {
        return {
          status: RESTAURANT_NEEDS_PRECISE_LOCATION_HANDOFF.status,
          covered: false,
          branchAssigned: false,
          reason: error.code,
          message: RESTAURANT_NEEDS_PRECISE_LOCATION_HANDOFF.message,
          handoff: RESTAURANT_NEEDS_PRECISE_LOCATION_HANDOFF,
        };
      }
      throw error;
    }
    const client = createUserScopedSupabaseClient(req);
    const { data, error } = await client.rpc("restaurant_delivery_route_resolve", {
      p_location: location,
    });
    if (error) throw new HttpError(400, error.message, "route_resolve_failed");
    if (data && typeof data === "object" && (data as { status?: string }).status === "NEEDS_PRECISE_LOCATION") {
      return {
        ...(data as Record<string, unknown>),
        message: RESTAURANT_NEEDS_PRECISE_LOCATION_HANDOFF.message,
        handoff: RESTAURANT_NEEDS_PRECISE_LOCATION_HANDOFF,
      };
    }
    return data;
  }),
);

router.post(
  "/restaurant-delivery/customer-location",
  handle(async (req) => {
    const companyId = companyOf(req);
    await requireRequestAnyCompanyPermission(req, companyId, [
      "restaurant.orders.manage",
      "restaurant.pos.manage",
    ]);
    const customerId = typeof req.body?.customerId === "string" ? req.body.customerId : "";
    if (!customerId) throw new HttpError(400, "customerId is required", "customer_required");
    let location;
    try {
      location = normalizeRestaurantDeliveryLocation(req.body?.location ?? {});
    } catch (error) {
      if (error instanceof RestaurantDeliveryLocationError) {
        throw new HttpError(400, error.code, error.code);
      }
      throw error;
    }
    const client = createUserScopedSupabaseClient(req);
    const { data, error } = await client.rpc("restaurant_customer_delivery_location_save", {
      p_customer_id: customerId,
      p_location: location,
      p_channel: typeof req.body?.channel === "string" ? req.body.channel : null,
      p_channel_identity: typeof req.body?.channelIdentity === "string" ? req.body.channelIdentity : null,
    });
    if (error) throw new HttpError(400, error.message, "customer_location_save_failed");
    return data;
  }),
);

export default router;
