/**
 * Replaces unsupported success claims using this turn's tool outputs.
 * Mentions that are not success assertions are left unchanged.
 */

export type ClaimToolExecution = {
  toolKey: string;
  status: string;
  output: Record<string, unknown> | null;
};

export type ClaimGuardResult = {
  text: string;
  adjusted: boolean;
};

const NEGATED = /(?:\bnot\b|\bnever\b|\bhasn't\b|\bhas not\b|\bdid not\b|\bwasn't\b|لم يتم|لم يُ|لم ن|مش|ليس)/i;

function outputOf(executions: readonly ClaimToolExecution[], toolKey: string): Record<string, unknown> | null {
  const match = [...executions].reverse().find((row) => row.toolKey === toolKey && row.status !== "failed");
  return match?.output ?? null;
}

function flag(output: Record<string, unknown> | null, key: string): boolean {
  return output?.[key] === true;
}

export function verifiedClaimFacts(executions: readonly ClaimToolExecution[]) {
  const quoteStatus = outputOf(executions, "get_quote_delivery_status");
  const quoteRequest = outputOf(executions, "request_send_quote");
  const quoteDraft = outputOf(executions, "create_draft_quote");
  const demo = outputOf(executions, "create_demo_booking");
  const handoff = outputOf(executions, "escalate_to_human");
  const quoteSent =
    flag(quoteStatus, "sent") ||
    (quoteRequest?.sent === true && quoteRequest.deliveryState === "sent");
  const demoBooked = demo?.success === true && typeof demo.bookingId === "string" && demo.bookingId.length > 0;
  const handoffOwner =
    handoff?.ownership && typeof handoff.ownership === "object"
      ? (handoff.ownership as { ownerType?: unknown }).ownerType
      : null;
  const handoffSucceeded =
    flag(handoff, "assigned") ||
    flag(handoff, "queued") ||
    flag(demo, "handoffSucceeded") ||
    handoffOwner === "human_agent" ||
    handoffOwner === "queue";
  const paymentReceived = executions.some((row) => row.output?.paymentCreated === true);
  const purchaseCompleted = executions.some((row) => row.output?.orderCreated === true);
  const restaurantCartUpdated = ["restaurant_cart_add_item", "restaurant_cart_update_item", "restaurant_cart_remove_item"]
    .some((toolKey) => outputOf(executions, toolKey)?.success === true);
  const fulfillment = outputOf(executions, "restaurant_set_fulfillment");
  const restaurantFulfillmentSet = fulfillment?.success === true;
  const restaurantBranchAssigned = fulfillment?.success === true && fulfillment.branchAssigned === true;
  const summary = outputOf(executions, "restaurant_present_order_summary");
  const restaurantPaymentMethodSet =
    summary?.success === true && (summary.paymentMethod === "cash" || summary.paymentMethod === "online");
  const restaurantCurrency = restaurantAuthoritativeCurrency(executions);
  return {
    quoteSent,
    demoBooked,
    handoffSucceeded,
    paymentReceived,
    purchaseCompleted,
    quoteDraft: quoteDraft?.success === true,
    restaurantCartUpdated,
    restaurantFulfillmentSet,
    restaurantBranchAssigned,
    restaurantPaymentMethodSet,
    restaurantCurrency,
  };
}

function restaurantAuthoritativeCurrency(executions: readonly ClaimToolExecution[]): string | null {
  for (const row of [...executions].reverse()) {
    if (!row.toolKey.startsWith("restaurant_") || row.status === "failed" || !row.output) continue;
    const direct = typeof row.output.currency === "string" ? row.output.currency.trim().toUpperCase() : "";
    if (/^[A-Z]{3}$/.test(direct)) return direct;
    const cart = row.output.cart && typeof row.output.cart === "object" ? row.output.cart as Record<string, unknown> : null;
    const cartCurrency = typeof cart?.currency === "string" ? cart.currency.trim().toUpperCase() : "";
    if (/^[A-Z]{3}$/.test(cartCurrency)) return cartCurrency;
    const item = row.output.item && typeof row.output.item === "object" ? row.output.item as Record<string, unknown> : null;
    const itemCurrency = typeof item?.currency === "string" ? item.currency.trim().toUpperCase() : "";
    if (/^[A-Z]{3}$/.test(itemCurrency)) return itemCurrency;
  }
  return null;
}

function claims(sentence: string, pattern: RegExp): boolean {
  if (NEGATED.test(sentence)) return false;
  return pattern.test(sentence);
}

const QUOTE_SENT = /(?:تم إرسال عرض السعر|quote (?:has been|was) sent|i(?:'ve| have) sent (?:the |your )?quote)/i;
const PAYMENT = /(?:تم استلام الدفع|تم الدفع|payment (?:has been|was) received)/i;
const PURCHASE = /(?:تم الشراء|purchase (?:is|was) complete|order (?:has been|was) (?:placed|completed))/i;
const DEMO = /(?:تم حجز عرض المنتج|demo (?:is|has been) booked|your demo is confirmed)/i;
const HANDOFF = /(?:تم تحويلك|human (?:representative|colleague) (?:has taken over|will continue)|handed (?:you|the conversation) to a human)/i;
const RESTAURANT_CART_ADDED = /(?:تم إضافة|أضفت|added .{0,40}(?:to|into) (?:the )?cart)/i;
const RESTAURANT_FULFILLMENT_SET = /(?:تم إعداد الطلب للاستلام|هنوفر لك خدمة الاستلام|تم تحديد الاستلام|pickup (?:has been|is) (?:set|configured|arranged)|delivery (?:has been|is) (?:set|configured|arranged))/i;
const RESTAURANT_BRANCH_ASSIGNED = /(?:تم تحديد الفرع|الفرع اتحدد|branch (?:has been|was) assigned)/i;
const RESTAURANT_PAYMENT_METHOD_SET = /(?:تم اختيار (?:الدفع|طريقة الدفع)|طريقة الدفع[:：]\s*(?:كاش|نقد|أونلاين|اونلاين)|payment method (?:has been|is) (?:set|selected))/i;
const CURRENCY_CODE = /\b(SAR|EGP|USD|AED|EUR|GBP)\b/g;
const CURRENCY_WORDS: Record<string, RegExp[]> = {
  SAR: [/ريال سعودي/g, /ريال/g],
  EGP: [/جنيه مصري/g, /جنيه/g],
};
const CURRENCY_WORD_LABEL: Record<string, string> = {
  SAR: "ريال سعودي",
  EGP: "جنيه مصري",
};

export function reconcileUnverifiedCustomerClaims(
  text: string,
  executions: readonly ClaimToolExecution[],
): ClaimGuardResult {
  const facts = verifiedClaimFacts(executions);
  const sentences = text.split(/(?<=[.!?؟])\s+/);
  let adjusted = false;
  const next = sentences.map((sentence) => {
    if (claims(sentence, QUOTE_SENT) && !facts.quoteSent) {
      adjusted = true;
      return facts.quoteDraft
        ? "A quote draft was prepared for the team. It has not been sent."
        : "I could not confirm that a quote was sent.";
    }
    if (claims(sentence, PAYMENT) && !facts.paymentReceived) {
      adjusted = true;
      return "I could not confirm that a payment was received.";
    }
    if (claims(sentence, PURCHASE) && !facts.purchaseCompleted) {
      adjusted = true;
      return "I could not confirm that a purchase was completed.";
    }
    if (claims(sentence, DEMO) && !facts.demoBooked) {
      adjusted = true;
      return "I could not confirm that a demo was booked.";
    }
    if (claims(sentence, HANDOFF) && !facts.handoffSucceeded) {
      adjusted = true;
      return "I could not confirm that a human teammate has taken this conversation.";
    }
    if (claims(sentence, RESTAURANT_CART_ADDED) && !facts.restaurantCartUpdated) {
      adjusted = true;
      return "I could not confirm that the cart was updated.";
    }
    if (claims(sentence, RESTAURANT_FULFILLMENT_SET) && !facts.restaurantFulfillmentSet) {
      adjusted = true;
      return "I could not confirm that pickup or delivery was set.";
    }
    if (claims(sentence, RESTAURANT_BRANCH_ASSIGNED) && !facts.restaurantBranchAssigned) {
      adjusted = true;
      return "I could not confirm that a serving branch was assigned.";
    }
    if (claims(sentence, RESTAURANT_PAYMENT_METHOD_SET) && !facts.restaurantPaymentMethodSet) {
      adjusted = true;
      return "I could not confirm that a payment method was selected.";
    }
    return sentence;
  });
  const reconciled = next.join(" ");
  const currencySafe = reconcileRestaurantCurrencyWording(reconciled, facts.restaurantCurrency);
  const scrubbed = scrubInternalCatalogWording(currencySafe.text);
  return { text: scrubbed.text, adjusted: adjusted || currencySafe.adjusted || scrubbed.adjusted };
}

function reconcileRestaurantCurrencyWording(text: string, currency: string | null): { text: string; adjusted: boolean } {
  if (!currency) return { text, adjusted: false };
  let adjusted = false;
  let next = text.replace(CURRENCY_CODE, (code) => {
    if (code === currency) return code;
    adjusted = true;
    return currency;
  });
  const label = CURRENCY_WORD_LABEL[currency];
  if (label) {
    for (const [code, patterns] of Object.entries(CURRENCY_WORDS)) {
      if (code === currency) continue;
      for (const pattern of patterns) {
        next = next.replace(pattern, () => {
          adjusted = true;
          return label;
        });
      }
    }
  }
  return { text: next, adjusted };
}

/** Hide internal catalog status tokens. Ordinary "not listed" feature sentences stay. */
export function scrubInternalCatalogWording(text: string): { text: string; adjusted: boolean } {
  let adjusted = false;
  const next = text
    .replace(/\bnot_listed\b/gi, () => {
      adjusted = true;
      return "not confirmed";
    })
    .replace(/price(?:\s+is|:)\s+not listed/gi, () => {
      adjusted = true;
      return "price is not confirmed";
    });
  return { text: next, adjusted };
}
