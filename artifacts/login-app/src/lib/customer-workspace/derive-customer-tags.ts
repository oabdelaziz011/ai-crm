import type { Customer } from "@/lib/types";

export function isVipCustomer(ltv: number, bookingCount: number): boolean {
  return ltv >= 500 || bookingCount >= 3;
}

export function deriveCustomerTags(customer: Customer, ltv = 0, bookingCount = 0): string[] {
  const tags: string[] = [];
  if (isVipCustomer(ltv, bookingCount)) tags.push("vip");
  if (customer.email) tags.push("email");
  if (customer.phone) tags.push("phone");
  if (customer.notes?.trim()) tags.push("notes");
  return tags;
}
