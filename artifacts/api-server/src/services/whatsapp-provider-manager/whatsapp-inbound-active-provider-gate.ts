/**
 * Shared inbound active-provider decisions for Meta + Evolution webhooks.
 * Customer-message inbound is allowed only when the matching provider is active.
 * Connection/QR lifecycle updates for Evolution are handled separately by the route.
 */

export type WhatsAppInboundActiveProvider = "meta_cloud" | "evolution_api" | "none";

export type WhatsAppInboundActiveProviderGateResult =
  | { action: "allow" }
  | {
      action: "ignore";
      httpStatus: 202;
      body: {
        ok: true;
        ignored: "meta_not_active" | "evolution_not_active";
        activeProvider: WhatsAppInboundActiveProvider;
      };
    };

export function evaluateWhatsAppInboundActiveProviderGate(input: {
  channel: "meta" | "evolution";
  activeProvider: WhatsAppInboundActiveProvider;
}): WhatsAppInboundActiveProviderGateResult {
  if (input.channel === "meta") {
    if (input.activeProvider === "meta_cloud") {
      return { action: "allow" };
    }
    return {
      action: "ignore",
      httpStatus: 202,
      body: {
        ok: true,
        ignored: "meta_not_active",
        activeProvider: input.activeProvider,
      },
    };
  }

  if (input.activeProvider === "evolution_api") {
    return { action: "allow" };
  }
  return {
    action: "ignore",
    httpStatus: 202,
    body: {
      ok: true,
      ignored: "evolution_not_active",
      activeProvider: input.activeProvider,
    },
  };
}
