/**
 * First-party Contabo runtime is the only supported application path.
 * Clearing VALUEOR_FIRST_PARTY_AUTH does not reactivate Supabase.
 */
export function firstPartyAuthMode(): "enabled" {
  return "enabled";
}

export function firstPartyRuntimeEnabled(): boolean {
  return true;
}

export function firstPartyTokenAccepted(): boolean {
  return true;
}
