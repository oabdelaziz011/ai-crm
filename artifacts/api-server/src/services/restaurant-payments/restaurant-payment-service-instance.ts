import { createServiceDataClient } from "../../platform/service-data-client.js";
import { createRestaurantPaymentStatusNotifier } from "./restaurant-payment-status-notify.js";
import { createRestaurantPaymentService, type RestaurantPaymentService } from "./restaurant-payment-service.js";

let instance: RestaurantPaymentService | null = null;

/** Lazy so importing a route does not open the data pool. */
export function getRestaurantPaymentService(): RestaurantPaymentService {
  instance ??= createRestaurantPaymentService({
    db: createServiceDataClient(),
    sendPaymentUpdate: createRestaurantPaymentStatusNotifier({ db: createServiceDataClient() }),
  });
  return instance;
}
