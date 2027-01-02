/** Admin-facing WhatsApp template lifecycle guidance. Status always comes from Meta. */

export type WhatsAppTemplateLifecycleGuidance = {
  sendable: boolean;
  reason: string;
  recovery: string;
  workflows: string[];
};

const WORKFLOWS: Record<string, string[]> = {
  appointment_reminder: ["Appointment reminders"],
  booking_confirmation: ["Booking confirmation"],
  booking_reschedule: ["Booking reschedule"],
  booking_cancellation: ["Booking cancellation"],
  customer_order_status_pending_approval: ["Customer order status: pending approval"],
  customer_order_status_confirmed: ["Customer order status: confirmed"],
  customer_order_status_processing: ["Customer order status: processing"],
  customer_order_status_out_for_delivery: ["Customer order status: out for delivery"],
  customer_order_status_delivered: ["Customer order status: delivered"],
  customer_order_status_cancelled: ["Customer order status: cancelled"],
  delivery_worker_dispatch: ["Delivery assignment"],
  delivery_worker_cancellation: ["Delivery cancellation"],
  restaurant_order_confirmation: ["Restaurant order confirmation"],
  restaurant_customer_payment_confirmed: ["Restaurant payment confirmation"],
  restaurant_customer_payment_link: ["Restaurant payment link"],
  restaurant_customer_payment_failed: ["Restaurant payment failed"],
  restaurant_customer_order_status: ["Restaurant order status"],
  restaurant_customer_pickup_ready: ["Restaurant pickup ready"],
  restaurant_customer_delivery_update: ["Restaurant delivery update"],
  restaurant_customer_payment_refunded: ["Restaurant payment refund"],
  restaurant_customer_payment_partially_refunded: ["Restaurant partial payment refund"],
  restaurant_customer_delivery_returned: ["Restaurant delivery returned"],
  restaurant_driver_assigned: ["Restaurant driver assignment"],
  restaurant_driver_ready_for_pickup: ["Restaurant driver pickup"],
  restaurant_driver_trip_started: ["Restaurant driver trip start"],
  restaurant_driver_delivery_completed: ["Restaurant driver delivery completed"],
  restaurant_order_receipt: ["Restaurant order receipt"],
  restaurant_order_preparing: ["Restaurant order preparing"],
  restaurant_order_ready: ["Restaurant order ready"],
  restaurant_order_driver_assigned: ["Restaurant driver assigned"],
  restaurant_order_out_for_delivery: ["Restaurant order out for delivery"],
  restaurant_order_delivered: ["Restaurant order delivered"],
  restaurant_order_cancelled: ["Restaurant order cancelled"],
  restaurant_driver_assignment_cancelled: ["Restaurant driver assignment cancelled"],
};

export function whatsappTemplateWorkflows(purposeKey: string): string[] {
  const family = purposeKey.replace(/_(en|ar|de)$/, "");
  return WORKFLOWS[purposeKey] ?? WORKFLOWS[family] ?? ["WhatsApp notifications for this company"];
}

export function describeWhatsAppTemplateLifecycle(
  status: string,
  purposeKey: string,
): WhatsAppTemplateLifecycleGuidance {
  const normalized = String(status || "UNKNOWN").toUpperCase();
  const workflows = whatsappTemplateWorkflows(purposeKey);
  if (normalized === "APPROVED") {
    return {
      sendable: true,
      reason: "Meta confirmed this template is APPROVED on this company's WhatsApp Business Account.",
      recovery: "No recovery is required. Other approved templates stay usable if a different template later changes.",
      workflows,
    };
  }
  if (normalized === "PENDING" || normalized === "IN_APPEAL") {
    return {
      sendable: false,
      reason: "Meta has not confirmed approval. Review can take up to 24 hours.",
      recovery: "Wait for Meta review, then refresh approval status. Do not send this template and do not create a duplicate.",
      workflows,
    };
  }
  if (normalized === "PAUSED") {
    return {
      sendable: false,
      reason: "Meta paused this template because of quality feedback. The first pause lasts 3 hours and the second lasts 6 hours.",
      recovery: "Pause sending for this template only. Wait for Meta to restore APPROVED, or edit and resubmit the same template for review. Do not create a duplicate template.",
      workflows,
    };
  }
  if (normalized === "DISABLED") {
    return {
      sendable: false,
      reason: "Meta disabled this template after repeated low quality.",
      recovery: "Edit the template content and resubmit the same template for Meta review. Other approved templates can continue.",
      workflows,
    };
  }
  if (normalized === "REJECTED") {
    return {
      sendable: false,
      reason: "Meta rejected this template.",
      recovery: "Correct the template or appeal in WhatsApp Manager, then refresh status. Do not create a second template with a new name to bypass the rejection.",
      workflows,
    };
  }
  if (normalized === "ARCHIVED") {
    return {
      sendable: false,
      reason: "Meta archived this template after 12 months or more without sends. An approved template does not expire merely because time passed since approval.",
      recovery: "Unarchive the template in WhatsApp Manager within 28 days, then refresh status. After deletion, an authorized retry can submit the missing template again.",
      workflows,
    };
  }
  if (normalized === "PENDING_DELETION" || normalized === "DELETED") {
    return {
      sendable: false,
      reason: "Meta no longer has this template available for sending.",
      recovery: "Refresh status. If Meta no longer lists the template, use Provision missing templates to submit it again on this company's WABA only.",
      workflows,
    };
  }
  if (normalized === "LIMIT_EXCEEDED") {
    return {
      sendable: false,
      reason: "This WhatsApp Business Account is at its Meta template limit.",
      recovery: "Remove unused templates on this WABA, then retry provisioning. Do not copy another company's templates.",
      workflows,
    };
  }
  if (normalized === "LOCKED") {
    return {
      sendable: false,
      reason: "Meta locked this template, so it cannot be edited and is not confirmed APPROVED.",
      recovery: "Check the template in WhatsApp Manager and refresh status. Do not create a duplicate.",
      workflows,
    };
  }
  if (normalized === "NOT_CREATED") {
    return {
      sendable: false,
      reason: "This company's WhatsApp Business Account does not yet have this template.",
      recovery: "Retry automatic provisioning with this company's own Meta credentials. A master-library entry is not an approval.",
      workflows,
    };
  }
  return {
    sendable: false,
    reason: "Meta returned a template status that ValueOR does not treat as approved.",
    recovery: "Refresh approval status from Meta. Sending stays blocked until Meta confirms APPROVED.",
    workflows,
  };
}

export function isWhatsAppTemplateStatusEventOnly(value: string): boolean {
  const key = value.trim().toUpperCase().replace(/\s+/g, "_");
  return key === "FLAGGED" || key === "REINSTATED" || key === "UNARCHIVED";
}
