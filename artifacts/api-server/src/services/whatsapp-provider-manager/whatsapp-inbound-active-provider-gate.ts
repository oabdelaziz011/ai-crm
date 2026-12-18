/**
 * Inbound WhatsApp gates.
 * Independent connections may receive at the same time. A message is ignored
 * only when that provider's company connection is missing or disabled.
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

export type WhatsAppInboundConnectionGateResult =
  | { action: "allow"; connectionId: string }
  | {
      action: "ignore";
      httpStatus: 202;
      body: {
        ok: true;
        ignored: "meta_connection_disabled" | "evolution_connection_disabled";
        provider: "meta_cloud" | "evolution";
      };
    };

/** @deprecated Exclusive active-provider gate. Kept for compatibility with older callers. */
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

export function evaluateWhatsAppInboundConnectionGate(input: {
  channel: "meta" | "evolution";
  connectionId: string | null;
  connectionEnabled: boolean;
}): WhatsAppInboundConnectionGateResult {
  if (input.connectionId && input.connectionEnabled) {
    return { action: "allow", connectionId: input.connectionId };
  }
  return {
    action: "ignore",
    httpStatus: 202,
    body: {
      ok: true,
      ignored: input.channel === "meta" ? "meta_connection_disabled" : "evolution_connection_disabled",
      provider: input.channel === "meta" ? "meta_cloud" : "evolution",
    },
  };
}
