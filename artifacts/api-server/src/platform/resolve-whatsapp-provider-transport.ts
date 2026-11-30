import type { SupabaseClient } from "@supabase/supabase-js";
import { MetaWhatsAppTransport } from "@login-app/lib/notifications/providers/whatsapp/adapter/meta-whatsapp-transport";
import { EvolutionWhatsAppTransport } from "@login-app/lib/notifications/providers/whatsapp/adapter/evolution-whatsapp-transport";
import type { WhatsAppTransport } from "@login-app/lib/notifications/providers/whatsapp/types/whatsapp-types";
import {
  getActiveWhatsAppProvider,
  loadEvolutionSettings,
} from "../services/evolution-whatsapp/evolution-whatsapp-service.js";
import {
  isEvolutionWhatsAppEnabled,
  resolveEvolutionApiBaseUrl,
  resolveEvolutionApiKey,
} from "../services/evolution-whatsapp/evolution-whatsapp-flags.js";

/** Pick Meta vs Evolution notification transport for a company. */
export async function resolveWhatsAppProviderTransport(
  client: SupabaseClient,
  companyId: string,
): Promise<WhatsAppTransport> {
  if (!companyId || !isEvolutionWhatsAppEnabled()) {
    return new MetaWhatsAppTransport();
  }
  try {
    const active = await getActiveWhatsAppProvider(client, companyId);
    if (active !== "evolution_api") return new MetaWhatsAppTransport();
    const settings = await loadEvolutionSettings(client, companyId);
    const apiKey = resolveEvolutionApiKey();
    if (!settings.instanceName || !apiKey) return new MetaWhatsAppTransport();
    return new EvolutionWhatsAppTransport({
      baseUrl: resolveEvolutionApiBaseUrl(),
      apiKey,
      instanceName: settings.instanceName,
    });
  } catch {
    return new MetaWhatsAppTransport();
  }
}
