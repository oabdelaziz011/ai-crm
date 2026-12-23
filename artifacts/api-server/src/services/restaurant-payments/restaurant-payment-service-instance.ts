import { createServiceDataClient } from "../../platform/service-data-client.js";
import { createRestaurantPaymentService, type RestaurantPaymentService } from "./restaurant-payment-service.js";

let instance: RestaurantPaymentService | null = null;

/** Lazy so importing a route does not open the data pool. */
export function getRestaurantPaymentService(): RestaurantPaymentService {
  instance ??= createRestaurantPaymentService({ db: createServiceDataClient() });
  return instance;
}
