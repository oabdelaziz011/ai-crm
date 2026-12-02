/** Pure helper for delivery-worker cancellation WhatsApp copy. */

import { buildCancellationWorkerMessageLocalized } from "./sales-order-whatsapp-copy";

export function buildCancellationWorkerMessage(input: {
  orderNumber: string;
  customerName: string;
  cancellationReason?: string | null;
  language?: string | null;
}): string {
  return buildCancellationWorkerMessageLocalized({
    orderNumber: input.orderNumber,
    customerName: input.customerName,
    cancellationReason: input.cancellationReason,
    language: input.language,
  });
}
