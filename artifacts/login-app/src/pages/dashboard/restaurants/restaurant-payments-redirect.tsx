import { Redirect } from "wouter";

export function RestaurantPaymentsRedirect() {
  return <Redirect to="/workspace?tab=payments" />;
}

export default RestaurantPaymentsRedirect;
