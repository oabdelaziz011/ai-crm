/** Display titles offered when inviting or editing an employee. Stored as the shown label. */
export const EMPLOYEE_JOB_TITLES = {
  ar: [
    "المالك",
    "الرئيس التنفيذي",
    "المدير العام",
    "مدير العمليات",
    "مدير الموارد البشرية",
    "مدير المبيعات",
    "مدير التسويق",
    "مدير المالية",
    "مدير تقنية المعلومات",
    "مدير خدمة العملاء",
    "مدير الجودة",
    "مهندس ضمان جودة أول",
    "مهندس برمجيات",
    "محاسب",
    "أخصائي موارد بشرية",
    "أخصائي مبيعات",
    "أخصائي تسويق",
    "أخصائي دعم فني",
    "موظف استقبال",
    "منسق إداري",
  ],
  en: [
    "Owner",
    "CEO",
    "General Manager",
    "Operations Manager",
    "HR Manager",
    "Sales Manager",
    "Marketing Manager",
    "Finance Manager",
    "IT Manager",
    "Customer Service Manager",
    "Quality Manager",
    "Senior QA Engineer",
    "Software Engineer",
    "Accountant",
    "HR Specialist",
    "Sales Specialist",
    "Marketing Specialist",
    "Technical Support Specialist",
    "Receptionist",
    "Administrative Coordinator",
  ],
} as const;

export function employeeJobTitleCatalog(language: string | null | undefined): string[] {
  return language?.toLowerCase().startsWith("ar")
    ? [...EMPLOYEE_JOB_TITLES.ar]
    : [...EMPLOYEE_JOB_TITLES.en];
}

/** Company titles already in use, plus the default catalog. */
export function mergeEmployeeJobTitleSuggestions(
  existing: readonly string[] | null | undefined,
  language: string | null | undefined,
): string[] {
  const unique = new Map<string, string>();
  for (const raw of [...(existing ?? []), ...employeeJobTitleCatalog(language)]) {
    const title = raw.trim();
    if (!title) continue;
    const key = title.toLowerCase();
    if (!unique.has(key)) unique.set(key, title);
  }
  return [...unique.values()];
}
