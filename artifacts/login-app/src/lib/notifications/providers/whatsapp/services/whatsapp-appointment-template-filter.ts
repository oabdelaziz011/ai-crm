export function filterAppointmentMasterTemplates<T extends { purposeKey: string }>(
  masters: T[],
  category: string,
): T[] {
  if (!category || category === "all") return masters;
  return masters.filter((item) => item.purposeKey === category || item.purposeKey.startsWith(`${category}_`));
}
