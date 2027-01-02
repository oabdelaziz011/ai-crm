import { createServiceDataClient } from "../../platform/service-data-client.js";
import { getRestaurantPaymentService } from "../restaurant-payments/restaurant-payment-service-instance.js";
import { createCompanyPaymentService, type CompanyPaymentService } from "./company-payment-service.js";

let instance: CompanyPaymentService | null = null;

export function getCompanyPaymentService(): CompanyPaymentService {
  instance ??= createCompanyPaymentService({
    db: createServiceDataClient(),
    applyRestaurantWebhook: (input) => getRestaurantPaymentService().handleWebhook(input),
  });
  return instance;
}
