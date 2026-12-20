export function renewalChargeAmount(input: {
  planChanged: boolean;
  requiresAgreedAmount: boolean;
  quotePayable: number | null;
  enteredAmount: string;
}): number | null {
  const entered = Number(input.enteredAmount);
  const hasEntered = input.enteredAmount.trim() !== "" && Number.isFinite(entered) && entered > 0;
  if (input.requiresAgreedAmount || (input.planChanged && hasEntered)) {
    return hasEntered ? entered : null;
  }
  if (input.quotePayable == null || !Number.isFinite(input.quotePayable) || input.quotePayable <= 0) {
    return null;
  }
  return input.quotePayable;
}
