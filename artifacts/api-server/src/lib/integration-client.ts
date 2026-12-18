import { createServiceDataClient } from "../platform/service-data-client.js";
import { createIntegrationPlatformServices } from "@login-app/lib/integration/services/integration-platform-factory";

export function getServiceClient() {
  return createServiceDataClient();
}

let integrationServices: ReturnType<typeof createIntegrationPlatformServices> | null = null;

export function getIntegrationServices() {
  if (!integrationServices) {
    integrationServices = createIntegrationPlatformServices(getServiceClient());
  }
  return integrationServices;
}
