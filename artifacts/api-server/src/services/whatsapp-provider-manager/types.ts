export type ActiveWhatsAppProvider = "meta_cloud" | "evolution_api" | "none";

export type WhatsAppConnectionMethod =
  | "evolution_qr"
  | "meta_cloud_api"
  | "meta_coexistence";

export type WhatsAppConnectionStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "active"
  | "disconnecting"
  | "failed"
  | "expired";

export type WhatsAppProviderMethodSnapshot = {
  method: WhatsAppConnectionMethod;
  status: WhatsAppConnectionStatus;
  ready: boolean;
  phoneNumber: string | null;
  detail: string | null;
};

export type WhatsAppProviderManagerSnapshot = {
  companyId: string;
  activeProvider: ActiveWhatsAppProvider;
  messagingAvailable: boolean;
  methods: WhatsAppProviderMethodSnapshot[];
};
