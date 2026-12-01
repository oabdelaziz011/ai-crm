/** Pure load-gate for Website Builder — error must win over skeleton when draft is still null. */
export function resolveWebsiteStudioLoadState(input: {
  companyId: string | null | undefined;
  isError: boolean;
  isLoading: boolean;
  hasQueryData: boolean;
}): "no-company" | "error" | "loading" | "ready" {
  if (!input.companyId) return "no-company";
  if (input.isError) return "error";
  if (input.isLoading || !input.hasQueryData) return "loading";
  return "ready";
}
