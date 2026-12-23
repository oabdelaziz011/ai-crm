export const RESTAURANT_SOCIAL_CHANNEL_KEYS = ["whatsapp", "messenger", "instagram"] as const;
export type RestaurantSocialChannelKey = (typeof RESTAURANT_SOCIAL_CHANNEL_KEYS)[number];

export const RESTAURANT_BRANCH_MODES = ["dedicated", "shared"] as const;
export type RestaurantBranchMode = (typeof RESTAURANT_BRANCH_MODES)[number];

/** Error codes raised by restaurant_channel_ordering_list and restaurant_channel_ordering_save. */
export const RESTAURANT_CHANNEL_ORDERING_ERRORS = [
  "dedicated_branch_required",
  "invalid_branch_mode",
  "branch_forbidden",
  "branch_not_accepting",
  "module_disabled",
  "channel_forbidden",
  "restaurant_settings_forbidden",
  "company_required",
] as const;
export type RestaurantChannelOrderingError = (typeof RESTAURANT_CHANNEL_ORDERING_ERRORS)[number];

/** One row of restaurant_channel_ordering_list. Configuration columns are null until saved. */
export type RestaurantChannelOrderingRow = {
  company_channel_id: string;
  channel_key: RestaurantSocialChannelKey;
  display_name: string | null;
  channel_enabled: boolean;
  enabled: boolean | null;
  branch_mode: RestaurantBranchMode | null;
  dedicated_branch_id: string | null;
};

export type RestaurantChannelOrderingDraft = {
  enabled: boolean;
  branchMode: RestaurantBranchMode;
  dedicatedBranchId: string;
};

export type RestaurantChannelOrderingSaveArgs = {
  p_company_channel_id: string;
  p_enabled: boolean;
  p_branch_mode: RestaurantBranchMode;
  p_dedicated_branch_id: string | null;
};

export function isRestaurantSocialChannelKey(value: unknown): value is RestaurantSocialChannelKey {
  return (RESTAURANT_SOCIAL_CHANNEL_KEYS as readonly unknown[]).includes(value);
}

export function isRestaurantBranchMode(value: unknown): value is RestaurantBranchMode {
  return (RESTAURANT_BRANCH_MODES as readonly unknown[]).includes(value);
}

export function readRestaurantChannelOrderingRows(value: unknown): RestaurantChannelOrderingRow[] {
  if (!Array.isArray(value)) return [];
  const rows: RestaurantChannelOrderingRow[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    if (typeof row.company_channel_id !== "string" || !isRestaurantSocialChannelKey(row.channel_key)) continue;
    rows.push({
      company_channel_id: row.company_channel_id,
      channel_key: row.channel_key,
      display_name: typeof row.display_name === "string" ? row.display_name : null,
      channel_enabled: row.channel_enabled === true,
      enabled: typeof row.enabled === "boolean" ? row.enabled : null,
      branch_mode: isRestaurantBranchMode(row.branch_mode) ? row.branch_mode : null,
      dedicated_branch_id: typeof row.dedicated_branch_id === "string" ? row.dedicated_branch_id : null,
    });
  }
  return rows;
}

/** An unconfigured channel starts disabled and shared. */
export function restaurantChannelOrderingDraft(row: RestaurantChannelOrderingRow): RestaurantChannelOrderingDraft {
  const branchMode = row.branch_mode ?? "shared";
  return {
    enabled: row.enabled === true,
    branchMode,
    dedicatedBranchId: branchMode === "dedicated" ? (row.dedicated_branch_id ?? "") : "",
  };
}

/**
 * Checks the shape the server requires, whether or not ordering is enabled.
 * Pass null for accessibleBranchIds while the branch list is not loaded.
 * The server still decides branch status and whether the branch accepts orders.
 */
export function validateRestaurantChannelOrdering(
  draft: { branchMode: string; dedicatedBranchId: string },
  accessibleBranchIds: readonly string[] | null,
): RestaurantChannelOrderingError | null {
  if (!isRestaurantBranchMode(draft.branchMode)) return "invalid_branch_mode";
  if (draft.branchMode === "shared") return null;
  if (!draft.dedicatedBranchId) return "dedicated_branch_required";
  if (accessibleBranchIds && !accessibleBranchIds.includes(draft.dedicatedBranchId)) return "branch_forbidden";
  return null;
}

export function restaurantChannelOrderingSaveArgs(
  companyChannelId: string,
  draft: RestaurantChannelOrderingDraft,
): RestaurantChannelOrderingSaveArgs {
  return {
    p_company_channel_id: companyChannelId,
    p_enabled: draft.enabled,
    p_branch_mode: draft.branchMode,
    p_dedicated_branch_id: draft.branchMode === "dedicated" ? draft.dedicatedBranchId || null : null,
  };
}

export function restaurantChannelOrderingErrorCode(message: string): RestaurantChannelOrderingError | null {
  return RESTAURANT_CHANNEL_ORDERING_ERRORS.find((code) => message.includes(code)) ?? null;
}
