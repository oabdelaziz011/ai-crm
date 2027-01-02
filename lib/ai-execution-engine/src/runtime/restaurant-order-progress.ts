/**
 * Next checkout question from the current cart facts.
 * The assistant asks for one missing field at a time.
 */

export type RestaurantCheckoutField = "fulfillment" | "location" | "address" | "mobile" | "payment";

export type RestaurantCheckoutSnapshot = {
  itemCount: number;
  fulfillmentMethod: string | null;
  locationResolved: boolean;
  deliveryAddress: string | null;
  guestPhone: string | null;
  paymentMethod: string | null;
};

export function readRestaurantCheckoutSnapshot(output: Record<string, unknown> | null | undefined): RestaurantCheckoutSnapshot | null {
  const cart = output?.cart && typeof output.cart === "object" ? (output.cart as Record<string, unknown>) : output;
  if (!cart) return null;
  const lines = Array.isArray(cart.lines) ? cart.lines : Array.isArray(cart.items) ? cart.items : null;
  if (!lines) return null;
  const address = cart.deliveryAddress;
  const line1 =
    address && typeof address === "object" && typeof (address as { line1?: unknown }).line1 === "string"
      ? String((address as { line1: string }).line1).trim()
      : typeof address === "string"
        ? address.trim()
        : "";
  const contact = cart.guestContact && typeof cart.guestContact === "object" ? (cart.guestContact as { phone?: unknown }) : null;
  return {
    itemCount: lines.length,
    fulfillmentMethod: typeof cart.fulfillmentMethod === "string" ? cart.fulfillmentMethod : null,
    locationResolved: Boolean(cart.deliveryZoneId) || cart.branchResolved === true,
    deliveryAddress: line1 && line1 !== "map_pin" ? line1 : null,
    guestPhone: typeof contact?.phone === "string" && contact.phone.trim() ? contact.phone.trim() : null,
    paymentMethod: typeof cart.paymentMethod === "string" ? cart.paymentMethod : null,
  };
}

export function nextRestaurantCheckoutField(snapshot: RestaurantCheckoutSnapshot): RestaurantCheckoutField | null {
  if (snapshot.itemCount <= 0) return null;
  if (snapshot.fulfillmentMethod !== "pickup" && snapshot.fulfillmentMethod !== "delivery") return "fulfillment";
  if (!snapshot.locationResolved) return "location";
  if (snapshot.fulfillmentMethod === "delivery" && !snapshot.deliveryAddress) return "address";
  if (!snapshot.guestPhone) return "mobile";
  if (snapshot.paymentMethod !== "cash" && snapshot.paymentMethod !== "online") return "payment";
  return null;
}

export function formatRestaurantCheckoutAsk(
  language: "ar" | "en" | "de",
  field: RestaurantCheckoutField,
  fulfillmentMethod?: string | null,
): string {
  if (language === "en") {
    if (field === "fulfillment") return "Do you want pickup or delivery?";
    if (field === "location") return fulfillmentMethod === "pickup" ? "Please choose a pickup branch by name or number." : "Please write the delivery address, then share your WhatsApp location.";
    if (field === "address") return "Please write the delivery address.";
    if (field === "mobile") return "Please send the mobile number for this order.";
    return fulfillmentMethod === "pickup" ? "Do you want to pay online or at the branch?" : "Do you want to pay cash or online?";
  }
  if (language === "de") {
    if (field === "fulfillment") return "Möchten Sie abholen oder liefern lassen?";
    if (field === "location") return fulfillmentMethod === "pickup" ? "Bitte wählen Sie eine Abholfiliale nach Name oder Nummer." : "Bitte schreiben Sie die Lieferadresse und senden Sie danach Ihren WhatsApp-Standort.";
    if (field === "address") return "Bitte schreiben Sie die Lieferadresse.";
    if (field === "mobile") return "Bitte senden Sie die Mobilnummer für diese Bestellung.";
    return fulfillmentMethod === "pickup" ? "Möchten Sie online oder in der Filiale zahlen?" : "Möchten Sie bar oder online zahlen?";
  }
  if (field === "fulfillment") return "تحب الاستلام من الفرع ولا التوصيل؟";
  if (field === "location") return fulfillmentMethod === "pickup" ? "اختار فرع الاستلام بالاسم أو الرقم." : "اكتب عنوان التوصيل، وبعدين ابعت لوكيشن واتساب.";
  if (field === "address") return "اكتب عنوان التوصيل.";
  if (field === "mobile") return "ابعت رقم الموبايل للطلب.";
  return fulfillmentMethod === "pickup" ? "الدفع أونلاين ولا في الفرع؟" : "الدفع كاش ولا أونلاين؟";
}
