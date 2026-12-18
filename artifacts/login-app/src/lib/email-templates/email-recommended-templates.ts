import type { EmailTemplateCategoryId } from "./email-template-categories";
import type { EmailTemplateInput } from "./types";

/**
 * Recommended starting points only — never persisted until the user saves
 * through the existing company-scoped template repository.
 */
export type RecommendedEmailTemplate = EmailTemplateInput & {
  categoryId: Exclude<EmailTemplateCategoryId, "other">;
};

export const RECOMMENDED_EMAIL_TEMPLATES: readonly RecommendedEmailTemplate[] = [
  {
    categoryId: "customer_service",
    name: "Welcome Customer",
    code: "welcome_customer",
    subject: "Welcome to {{company.name}}",
    body: "Dear {{customer.name}},\n\nWelcome to {{company.name}}. We are glad to assist you.\n\nBest regards,\n{{company.name}}",
    enabled: true,
  },
  {
    categoryId: "customer_service",
    name: "Thank You",
    code: "thank_you",
    subject: "Thank you, {{customer.name}}",
    body: "Dear {{customer.name}},\n\nThank you for contacting {{company.name}}. We appreciate your message.\n\nBest regards,\n{{company.name}}",
    enabled: true,
  },
  {
    categoryId: "customer_service",
    name: "Request More Information",
    code: "request_more_info",
    subject: "Additional information needed",
    body: "Dear {{customer.name}},\n\nCould you please share more details so we can continue helping you?\n\nBest regards,\n{{company.name}}",
    enabled: true,
  },
  {
    categoryId: "follow_up",
    name: "Follow Up",
    code: "follow_up",
    subject: "Following up on your request",
    body: "Dear {{customer.name}},\n\nWe are following up on your request. Please let us know if you need anything further.\n\nBest regards,\n{{company.name}}",
    enabled: true,
  },
  {
    categoryId: "complaints",
    name: "Apology",
    code: "apology",
    subject: "Our apology regarding your request",
    body: "Dear {{customer.name}},\n\nWe apologize for the inconvenience. Your request {{ticket.number}} is receiving our attention.\n\nBest regards,\n{{company.name}}",
    enabled: true,
  },
  {
    categoryId: "tickets",
    name: "Ticket Created",
    code: "ticket_created",
    subject: "Ticket {{ticket.number}} created",
    body: "Dear {{customer.name}},\n\nWe created ticket {{ticket.number}} ({{ticket.subject}}). Current status: {{ticket.status}}.\n\nBest regards,\n{{company.name}}",
    enabled: true,
  },
  {
    categoryId: "tickets",
    name: "Ticket Status Update",
    code: "ticket_status_update",
    subject: "Update on {{ticket.number}}",
    body: "Dear {{customer.name}},\n\nTicket {{ticket.number}} is currently {{ticket.status}} with priority {{ticket.priority}}.\n\nBest regards,\n{{company.name}}",
    enabled: true,
  },
  {
    categoryId: "tickets",
    name: "Ticket Resolved",
    code: "ticket_resolved",
    subject: "Ticket {{ticket.number}} resolved",
    body: "Dear {{customer.name}},\n\nTicket {{ticket.number}} has been marked resolved. Please reply if you need further help.\n\nBest regards,\n{{company.name}}",
    enabled: true,
  },
  {
    categoryId: "tickets",
    name: "Ticket Closed",
    code: "ticket_closed",
    subject: "Ticket {{ticket.number}} closed",
    body: "Dear {{customer.name}},\n\nTicket {{ticket.number}} is now closed.\n\nBest regards,\n{{company.name}}",
    enabled: true,
  },
  {
    categoryId: "complaints",
    name: "Escalation",
    code: "escalation",
    subject: "Escalation for {{ticket.number}}",
    body: "Dear {{customer.name}},\n\nWe have escalated ticket {{ticket.number}} ({{ticket.priority}}).\n\nBest regards,\n{{company.name}}",
    enabled: true,
  },
  {
    categoryId: "tickets",
    name: "SLA Delay",
    code: "sla_delay",
    subject: "Update on {{ticket.number}}",
    body: "Dear {{customer.name}},\n\nWe are still working on {{ticket.number}} and will update you as soon as possible.\n\nBest regards,\n{{company.name}}",
    enabled: true,
  },
  {
    categoryId: "sales",
    name: "Introduction",
    code: "sales_introduction",
    subject: "Introduction from {{company.name}}",
    body: "Dear {{customer.name}},\n\nThank you for your interest in {{company.name}}.\n\nBest regards,\n{{company.name}}",
    enabled: true,
  },
  {
    categoryId: "sales",
    name: "Product Inquiry",
    code: "product_inquiry",
    subject: "Regarding your product inquiry",
    body: "Dear {{customer.name}},\n\nThank you for your product inquiry. We will share the details you need.\n\nBest regards,\n{{company.name}}",
    enabled: true,
  },
  {
    categoryId: "sales",
    name: "Sales Quotation",
    code: "sales_quotation",
    subject: "Following up on your quotation",
    body: "Dear {{customer.name}},\n\nWe wanted to follow up on the quotation we shared.\n\nBest regards,\n{{company.name}}",
    enabled: true,
  },
  {
    categoryId: "sales",
    name: "Sales Proposal",
    code: "sales_proposal",
    subject: "Following up on our proposal",
    body: "Dear {{customer.name}},\n\nWe are following up on the proposal from {{company.name}}.\n\nBest regards,\n{{company.name}}",
    enabled: true,
  },
  {
    categoryId: "sales",
    name: "Meeting Confirmation",
    code: "meeting_confirmation",
    subject: "Meeting confirmation",
    body: "Dear {{customer.name}},\n\nThis confirms your meeting with {{company.name}}.\n\nBest regards,\n{{company.name}}",
    enabled: true,
  },
  {
    categoryId: "operations",
    name: "Booking Confirmation",
    code: "booking_confirmation",
    subject: "Booking {{booking.reference}} confirmed",
    body: "Dear {{customer.name}},\n\nYour booking {{booking.reference}} is confirmed.\n\nBest regards,\n{{company.name}}",
    enabled: true,
  },
  {
    categoryId: "operations",
    name: "Booking Reminder",
    code: "booking_reminder",
    subject: "Reminder: booking {{booking.reference}}",
    body: "Dear {{customer.name}},\n\nThis is a reminder for booking {{booking.reference}}.\n\nBest regards,\n{{company.name}}",
    enabled: true,
  },
  {
    categoryId: "operations",
    name: "Booking Rescheduled",
    code: "booking_rescheduled",
    subject: "Booking {{booking.reference}} rescheduled",
    body: "Dear {{customer.name}},\n\nBooking {{booking.reference}} has been rescheduled.\n\nBest regards,\n{{company.name}}",
    enabled: true,
  },
  {
    categoryId: "operations",
    name: "Booking Cancelled",
    code: "booking_cancelled",
    subject: "Booking {{booking.reference}} cancelled",
    body: "Dear {{customer.name}},\n\nBooking {{booking.reference}} has been cancelled.\n\nBest regards,\n{{company.name}}",
    enabled: true,
  },
] as const;

const ARABIC_RECOMMENDED_COPY: Record<string, { name: string; subject: string; body: string }> = {
  welcome_customer: {
    name: "ترحيب بالعميل",
    subject: "مرحبًا بك في {{company.name}}",
    body: "عزيزي {{customer.name}}،\n\nمرحبًا بك في {{company.name}}. يسعدنا مساعدتك.\n\nالخطوة التالية: رد على هذه الرسالة إذا احتجت إلى أي توضيح.\n\nمع التحية،\n{{company.name}}",
  },
  thank_you: {
    name: "شكرًا لك",
    subject: "شكرًا لك، {{customer.name}}",
    body: "عزيزي {{customer.name}}،\n\nشكرًا لتواصلك مع {{company.name}}. نقدّر رسالتك.\n\nمع التحية،\n{{company.name}}",
  },
  request_more_info: {
    name: "طلب معلومات إضافية",
    subject: "نحتاج إلى معلومات إضافية",
    body: "عزيزي {{customer.name}}،\n\nيرجى مشاركة مزيد من التفاصيل حتى نتمكن من متابعة طلبك.\n\nمع التحية،\n{{company.name}}",
  },
  follow_up: {
    name: "متابعة",
    subject: "متابعة طلبك",
    body: "عزيزي {{customer.name}}،\n\nنتابع طلبك. أخبرنا إذا احتجت إلى أي مساعدة إضافية.\n\nمع التحية،\n{{company.name}}",
  },
  apology: {
    name: "اعتذار",
    subject: "اعتذار بخصوص طلبك",
    body: "عزيزي {{customer.name}}،\n\nنعتذر عن الإزعاج. طلبك {{ticket.number}} قيد المتابعة.\n\nمع التحية،\n{{company.name}}",
  },
  ticket_created: {
    name: "إنشاء تذكرة",
    subject: "تم إنشاء التذكرة {{ticket.number}}",
    body: "عزيزي {{customer.name}}،\n\nأنشأنا التذكرة {{ticket.number}} ({{ticket.subject}}). الحالة الحالية: {{ticket.status}}.\n\nمع التحية،\n{{company.name}}",
  },
  ticket_status_update: {
    name: "تحديث حالة التذكرة",
    subject: "تحديث بشأن {{ticket.number}}",
    body: "عزيزي {{customer.name}}،\n\nالتذكرة {{ticket.number}} حاليًا {{ticket.status}} وبأولوية {{ticket.priority}}.\n\nمع التحية،\n{{company.name}}",
  },
  ticket_resolved: {
    name: "حل التذكرة",
    subject: "تم حل التذكرة {{ticket.number}}",
    body: "عزيزي {{customer.name}}،\n\nتم وضع علامة تم الحل على التذكرة {{ticket.number}}. رد إذا احتجت إلى مساعدة إضافية.\n\nمع التحية،\n{{company.name}}",
  },
  ticket_closed: {
    name: "إغلاق التذكرة",
    subject: "تم إغلاق التذكرة {{ticket.number}}",
    body: "عزيزي {{customer.name}}،\n\nالتذكرة {{ticket.number}} مغلقة الآن.\n\nمع التحية،\n{{company.name}}",
  },
  escalation: {
    name: "تصعيد",
    subject: "تصعيد التذكرة {{ticket.number}}",
    body: "عزيزي {{customer.name}}،\n\nتم تصعيد التذكرة {{ticket.number}} ({{ticket.priority}}).\n\nمع التحية،\n{{company.name}}",
  },
  sla_delay: {
    name: "تأخير اتفاقية الخدمة",
    subject: "تحديث بشأن {{ticket.number}}",
    body: "عزيزي {{customer.name}}،\n\nما زلنا نعمل على {{ticket.number}} وسنوافيك بالتحديث في أقرب وقت.\n\nمع التحية،\n{{company.name}}",
  },
  sales_introduction: {
    name: "تعريف",
    subject: "تعريف من {{company.name}}",
    body: "عزيزي {{customer.name}}،\n\nشكرًا لاهتمامك بـ {{company.name}}.\n\nمع التحية،\n{{company.name}}",
  },
  product_inquiry: {
    name: "استفسار منتج",
    subject: "بخصوص استفسارك عن المنتج",
    body: "عزيزي {{customer.name}}،\n\nشكرًا لاستفسارك عن المنتج. سنشارك التفاصيل التي تحتاجها.\n\nمع التحية،\n{{company.name}}",
  },
  sales_quotation: {
    name: "عرض سعر",
    subject: "متابعة عرض السعر",
    body: "عزيزي {{customer.name}}،\n\nنتابع عرض السعر الذي شاركناه معك.\n\nمع التحية،\n{{company.name}}",
  },
  sales_proposal: {
    name: "عرض تجاري",
    subject: "متابعة عرضنا",
    body: "عزيزي {{customer.name}}،\n\nنتابع العرض المقدم من {{company.name}}.\n\nمع التحية،\n{{company.name}}",
  },
  meeting_confirmation: {
    name: "تأكيد اجتماع",
    subject: "تأكيد الاجتماع",
    body: "عزيزي {{customer.name}}،\n\nنؤكد اجتماعك مع {{company.name}}.\n\nمع التحية،\n{{company.name}}",
  },
  booking_confirmation: {
    name: "تأكيد الحجز",
    subject: "تم تأكيد الحجز {{booking.reference}}",
    body: "عزيزي {{customer.name}}،\n\nتم تأكيد حجزك {{booking.reference}}.\n\nمع التحية،\n{{company.name}}",
  },
  booking_reminder: {
    name: "تذكير بالحجز",
    subject: "تذكير: الحجز {{booking.reference}}",
    body: "عزيزي {{customer.name}}،\n\nهذا تذكير بالحجز {{booking.reference}}.\n\nمع التحية،\n{{company.name}}",
  },
  booking_rescheduled: {
    name: "إعادة جدولة الحجز",
    subject: "تمت إعادة جدولة الحجز {{booking.reference}}",
    body: "عزيزي {{customer.name}}،\n\nتمت إعادة جدولة الحجز {{booking.reference}}.\n\nمع التحية،\n{{company.name}}",
  },
  booking_cancelled: {
    name: "إلغاء الحجز",
    subject: "تم إلغاء الحجز {{booking.reference}}",
    body: "عزيزي {{customer.name}}،\n\nتم إلغاء الحجز {{booking.reference}}.\n\nمع التحية،\n{{company.name}}",
  },
};

export function recommendedTemplatesForCategory(
  categoryId: Exclude<EmailTemplateCategoryId, "other">,
  language?: string,
): RecommendedEmailTemplate[] {
  const arabic = String(language ?? "").toLowerCase().startsWith("ar");
  return RECOMMENDED_EMAIL_TEMPLATES.filter((row) => row.categoryId === categoryId).map((row) => {
    if (!arabic) return row;
    const copy = ARABIC_RECOMMENDED_COPY[row.code];
    return copy ? { ...row, ...copy } : row;
  });
}
