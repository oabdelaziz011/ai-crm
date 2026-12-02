import { Redirect } from "wouter";

/** Quote send approvals live under Sales settings (tab=quote-approvals). */
export function QuotesSendRequestsRedirectPage() {
  return <Redirect to="~/dashboard/settings/sales/follow-up?tab=quote-approvals" />;
}
