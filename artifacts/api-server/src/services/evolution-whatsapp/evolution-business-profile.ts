import type { SupabaseClient } from "@supabase/supabase-js";
import { EvolutionApiClient } from "./evolution-api-client.js";
import { isEvolutionWhatsAppEnabled } from "./evolution-whatsapp-flags.js";
import {
  createEvolutionApiClientFromEnv,
  getEvolutionWhatsAppStatus,
  loadEvolutionSettings,
} from "./evolution-whatsapp-service.js";

export type EvolutionBusinessProfile = {
  provider: "evolution_api";
  connectionState: string;
  phoneNumber: string | null;
  displayName: string | null;
  about: string | null;
  profilePictureUrl: string | null;
  address: null;
  email: null;
  websites: string[];
  vertical: null;
  description: null;
  capabilities: {
    displayName: boolean;
    about: boolean;
    profilePhoto: boolean;
    address: boolean;
    email: boolean;
    website: boolean;
    category: boolean;
    description: boolean;
    businessHours: boolean;
  };
  providerConfirmed: boolean;
  syncedAt: string;
  unsupportedFields: string[];
  lastError: string | null;
};

const CAPABILITIES = {
  displayName: true,
  about: true,
  profilePhoto: true,
  address: false,
  email: false,
  website: false,
  category: false,
  description: false,
  businessHours: false,
};

const UNSUPPORTED = ["address", "email", "websites", "vertical", "description", "businessHours"];

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export async function getEvolutionBusinessProfile(input: {
  client: SupabaseClient;
  companyId: string;
  api?: EvolutionApiClient;
}): Promise<EvolutionBusinessProfile> {
  const syncedAt = new Date().toISOString();
  const live = await getEvolutionWhatsAppStatus({ client: input.client, companyId: input.companyId, evo: input.api });
  const settings = await loadEvolutionSettings(input.client, input.companyId);
  if (!isEvolutionWhatsAppEnabled() || !settings.instanceName) {
    return emptyProfile(live.connectionState, live.phoneNumber, syncedAt, "Evolution is not connected for this company.");
  }
  if (live.connectionState !== "open") {
    return emptyProfile(
      live.connectionState,
      live.phoneNumber,
      syncedAt,
      "Evolution is not paired. Scan the QR code before reading the business profile.",
    );
  }

  const api = input.api ?? createEvolutionApiClientFromEnv();
  const number = (settings.phoneNumber ?? "").replace(/\D/g, "");
  try {
    const profile = await api.fetchProfile(settings.instanceName, number);
    const business = number ? await api.fetchBusinessProfile(settings.instanceName, number) : {};
    return {
      provider: "evolution_api",
      connectionState: settings.connectionState,
      phoneNumber: settings.phoneNumber,
      displayName: readString(profile.name) ?? readString(business.name),
      about: readString(profile.status) ?? readString(business.description) ?? readString(profile.about),
      profilePictureUrl: readString(profile.picture) ?? readString(profile.profilePictureUrl),
      address: null,
      email: null,
      websites: [],
      vertical: null,
      description: null,
      capabilities: CAPABILITIES,
      providerConfirmed: true,
      syncedAt,
      unsupportedFields: UNSUPPORTED,
      lastError: null,
    };
  } catch (error) {
    return emptyProfile(
      settings.connectionState,
      settings.phoneNumber,
      syncedAt,
      error instanceof Error ? error.message : "Evolution profile lookup failed.",
    );
  }
}

export async function updateEvolutionBusinessProfile(input: {
  client: SupabaseClient;
  companyId: string;
  displayName?: string | null;
  about?: string | null;
  pictureBase64?: string | null;
  api?: EvolutionApiClient;
}): Promise<EvolutionBusinessProfile> {
  const current = await getEvolutionBusinessProfile(input);
  if (!current.providerConfirmed) {
    throw Object.assign(new Error(current.lastError ?? "Evolution profile is unavailable."), {
      statusCode: 409,
      code: "EVOLUTION_PROFILE_UNAVAILABLE",
    });
  }
  const settings = await loadEvolutionSettings(input.client, input.companyId);
  const api = input.api ?? createEvolutionApiClientFromEnv();
  const displayName = String(input.displayName ?? "").trim();
  const about = String(input.about ?? "").trim();
  if (displayName) await api.updateProfileName(settings.instanceName, displayName);
  else if (current.displayName && input.displayName !== undefined) {
    // Empty local value must not overwrite the provider name.
  }
  if (about) await api.updateProfileStatus(settings.instanceName, about);
  if (input.pictureBase64?.trim()) {
    await api.updateProfilePicture(settings.instanceName, input.pictureBase64.trim());
  }
  return getEvolutionBusinessProfile(input);
}

function emptyProfile(
  connectionState: string,
  phoneNumber: string | null,
  syncedAt: string,
  lastError: string,
): EvolutionBusinessProfile {
  return {
    provider: "evolution_api",
    connectionState,
    phoneNumber,
    displayName: null,
    about: null,
    profilePictureUrl: null,
    address: null,
    email: null,
    websites: [],
    vertical: null,
    description: null,
    capabilities: CAPABILITIES,
    providerConfirmed: false,
    syncedAt,
    unsupportedFields: UNSUPPORTED,
    lastError,
  };
}

export function evolutionProfileCapabilities() {
  return { capabilities: CAPABILITIES, unsupportedFields: UNSUPPORTED };
}

void asRecord;
