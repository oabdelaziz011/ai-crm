export type ReviewCommercialPath = "package" | "custom";

export type ReviewPricingDecision = {
  pricingSource: "list" | "custom";
  customPriceMonthly: number | null;
  customPriceYearly: number | null;
  payableAmount: number | null;
};

function finitePrice(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value * 100) / 100;
}

/** Price saved for later checkout. A changed package price is stored as the company price. */
export function resolveReviewPricingDecision(input: {
  path: ReviewCommercialPath;
  billingCycle: "monthly" | "yearly";
  listAmount: number | null;
  agreedPrice: number | null;
}): ReviewPricingDecision {
  const agreed = finitePrice(input.agreedPrice);
  const listAmount = finitePrice(input.listAmount);
  const useCustom = input.path === "custom" || (agreed != null && listAmount != null && agreed !== listAmount);
  const payableAmount = useCustom ? agreed : listAmount;

  return {
    pricingSource: useCustom ? "custom" : "list",
    customPriceMonthly: useCustom && input.billingCycle === "monthly" ? agreed : null,
    customPriceYearly: useCustom && input.billingCycle === "yearly" ? agreed : null,
    payableAmount,
  };
}
