/**
 * Deterministic sales-order collection after zone validation / confirmation.
 * Never creates an order without explicit confirmation.
 */
import { detectCustomerLanguage } from "./customer-language.js";
import type { SalesFocusProduct, SalesToolRoute } from "./sales-conversation-turn.js";

type OrderLanguage = "ar" | "en" | "de";

function suppliesDeliveryAddress(text: string): boolean {
  const trimmed = text.trim();
  return (
    /(?:محافظة|المنطقة|منطقة|governorate|zone|العنوان|عنوان|address)/iu.test(trimmed) &&
    /(?:Cairo|Nasr|مدينة|شارع|street|\d)/iu.test(trimmed)
  );
}

export function looksLikeExplicitOrderConfirmation(text: string): boolean {
  return /customerConfirmed\s*(?:[:=]\s*)?true|أأكد\s+صراحة|اؤكد\s+صراحة|أؤكد(?:\s+الآن|\s+دلوقتي)?|اؤكد(?:\s+الآن|\s+دلوقتي)?|confirm(?:ing)?(?:\s+the)?\s+order|yes[,.]?\s*I\s*confirm|نعم\s*[,.]?\s*أأكد/iu.test(
    text.trim(),
  );
}

export function looksLikeSalesOrderIntent(
  text: string,
  conversationTexts: readonly string[] = [],
): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (looksLikeExplicitOrderConfirmation(trimmed)) return true;
  if (suppliesDeliveryAddress(trimmed)) return true;
  if (
    /(?:عايز\s*(?:أعمل|اعمل)?\s*طلب|هطلب|أطلب|اطلب|أريد\s*طلب|place\s+(?:an\s+)?order|create\s+(?:the\s+)?order|bestellung)/iu.test(
      trimmed,
    )
  ) {
    return true;
  }
  // Multi-turn continuation after an earlier order ask (name/phone/address/confirm only).
  const priorOrderAsk = conversationTexts.some(
    (prior) =>
      prior !== trimmed &&
      /(?:عايز\s*(?:أعمل|اعمل)?\s*طلب|هطلب|أطلب|اطلب|place\s+(?:an\s+)?order|bestellung)/iu.test(
        prior,
      ),
  );
  if (!priorOrderAsk) return false;
  return (
    /(?:الاسم|اسمي|رقمي|موبايل|رقم|محافظة|منطقة|العنوان|address|governorate|zone|phone|name)/iu.test(
      trimmed,
    ) || looksLikeExplicitOrderConfirmation(trimmed)
  );
}

function languageOf(text: string): OrderLanguage {
  return detectCustomerLanguage(text) ?? "ar";
}

function extractField(texts: readonly string[], patterns: RegExp[]): string | null {
  for (const text of [...texts].reverse()) {
    for (const pattern of patterns) {
      const match = pattern.exec(text);
      const value = match?.[1]?.trim();
      if (value && value.length >= 2) {
        return value.replace(/[،,]+$/u, "").trim();
      }
    }
  }
  return null;
}

export function collectSalesOrderFields(input: {
  texts: readonly string[];
  focusProduct?: SalesFocusProduct | null;
}): {
  productId: string | null;
  productSku: string | null;
  quantity: number;
  customerName: string | null;
  customerPhone: string | null;
  governorate: string | null;
  zoneName: string | null;
  deliveryAddress: string | null;
  deliveryNotes: string | null;
  confirmed: boolean;
} {
  const corpus = input.texts.join("\n");
  const skuMatch = /LOCAL-E2E-[A-Z0-9-]+/i.exec(corpus);
  const phoneMatch = corpus.match(/(?:\+?20)?0?1[0125]\d{8}/);
  const qtyMatch = /(?:كمية|qty|quantity)\s*[:：]?\s*(\d{1,3})\b/iu.exec(corpus);
  const quantity = qtyMatch ? Math.max(1, Number(qtyMatch[1])) : 1;

  const customerName = extractField(input.texts, [
    /(?:الاسم|اسمي)\s*[:：]?\s*([^\n,،]+?)(?=\s*(?:والموبايل|ورقمي|والرقم|موبايل|رقم|,|،|$))/iu,
    /والاسم\s+([^\n,،]+?)(?=\s*(?:والموبايل|ورقمي|والرقم|,|،|$))/iu,
    /\b(?:my name is|name)\s*[:：]?\s*([^\n,]+)/iu,
  ]);
  const governorate = extractField(input.texts, [
    /(?:محافظة|المحافظة|governorate)\s*[:：]?\s*([A-Za-z\u0600-\u06FF][\w\u0600-\u06FF-]*)/iu,
  ]);
  const zoneName = extractField(input.texts, [
    /(?:المنطقة|منطقة|zone(?:\s*name)?)\s*[:：]?\s*([^\n,،(]+?)(?=\s*(?:العنوان|عنوان|address|ملاحظات|$))/iu,
  ]);
  const deliveryAddress = extractField(input.texts, [
    /(?:العنوان|عنوان|address)\s*[:：]?\s*([^\n]+?)(?=\s*(?:ملاحظات|notes|$))/iu,
  ]);
  const deliveryNotes = extractField(input.texts, [
    /(?:ملاحظات|notes)\s*[:：]?\s*([^\n]+)/iu,
  ]);

  let gov = governorate;
  let zone = zoneName;
  if (/\bCairo\b|القاهرة/iu.test(corpus) && !gov) gov = "Cairo";
  if (/Nasr\s*City|مدينة\s*نصر|مدينه\s*نصر/iu.test(corpus)) zone = "Nasr City";
  if (/Maadi|المعادي|المعادى/iu.test(corpus) && !/Nasr/i.test(zone ?? "")) zone = "Maadi";
  if (gov) {
    gov = gov.replace(/^(?:محافظة|المحافظة)\s+/iu, "").trim();
    if (/القاهرة/iu.test(gov)) gov = "Cairo";
  }
  if (zone) {
    zone = zone.replace(/^(?:منطقة|المنطقة)\s+/iu, "").trim();
    if (/مدينة\s*نصر|مدينه\s*نصر/iu.test(zone)) zone = "Nasr City";
  }

  return {
    productId: input.focusProduct?.productId?.trim() || null,
    productSku: skuMatch?.[0] ?? input.focusProduct?.sku?.trim() ?? null,
    quantity: Number.isFinite(quantity) ? quantity : 1,
    customerName,
    customerPhone: phoneMatch?.[0] ?? null,
    governorate: gov,
    zoneName: zone,
    deliveryAddress,
    deliveryNotes,
    confirmed: input.texts.some((text) => looksLikeExplicitOrderConfirmation(text)),
  };
}

function missingOrderFields(fields: ReturnType<typeof collectSalesOrderFields>): string[] {
  const missing: string[] = [];
  if (!fields.productId && !fields.productSku) missing.push("product");
  if (!fields.customerName) missing.push("customerName");
  if (!fields.customerPhone) missing.push("customerPhone");
  if (!fields.governorate) missing.push("governorate");
  if (!fields.zoneName) missing.push("zoneName");
  if (!fields.deliveryAddress) missing.push("deliveryAddress");
  return missing;
}

export async function trySalesOrderTurn(input: {
  text: string;
  conversationTexts: readonly string[];
  allowedToolKeys: readonly string[];
  focusProduct?: SalesFocusProduct | null;
  route: SalesToolRoute;
}): Promise<string | null> {
  const text = input.text.trim();
  if (!text) return null;
  if (
    !looksLikeSalesOrderIntent(text, input.conversationTexts) &&
    !looksLikeExplicitOrderConfirmation(text)
  ) {
    return null;
  }
  if (
    !input.allowedToolKeys.includes("validate_delivery_zone") ||
    !input.allowedToolKeys.includes("preview_sales_order") ||
    !input.allowedToolKeys.includes("create_sales_order")
  ) {
    return null;
  }

  const language = languageOf(text);
  const fields = collectSalesOrderFields({
    texts: input.conversationTexts.length > 0 ? input.conversationTexts : [text],
    focusProduct: input.focusProduct,
  });
  const missing = missingOrderFields(fields);
  if (missing.length > 0) {
    return language === "en"
      ? `I still need: ${missing.join(", ")} before I can preview the order.`
      : language === "de"
        ? `Mir fehlen noch: ${missing.join(", ")}.`
        : `لسه ناقص: ${missing.join("، ")} قبل ما أراجع الطلب.`;
  }

  const productKey = fields.productId || fields.productSku!;
  const zoneCheck = await input.route("validate_delivery_zone", {
    governorate: fields.governorate,
    zoneName: fields.zoneName,
  });
  const zoneOk =
    zoneCheck.status !== "failed" &&
    (zoneCheck.output?.supported === true || zoneCheck.output?.success === true);
  if (!zoneOk) {
    const message =
      typeof zoneCheck.output?.message === "string" ? zoneCheck.output.message : "";
    return (
      message ||
      (language === "en"
        ? "That delivery area is not supported. Send a registered governorate and zone."
        : "منطقة التوصيل دي مش مدعومة. ابعت محافظة ومنطقة مسجّلين.")
    );
  }

  const preview = await input.route("preview_sales_order", {
    items: [{ productId: productKey, quantity: fields.quantity }],
    governorate: fields.governorate,
    zoneName: fields.zoneName,
    customerName: fields.customerName,
    customerPhone: fields.customerPhone,
    deliveryAddress: fields.deliveryAddress,
  });
  if (preview.status === "failed" || preview.output?.ok === false) {
    const reason =
      typeof preview.output?.reason === "string"
        ? preview.output.reason
        : typeof preview.output?.message === "string"
          ? preview.output.message
          : "";
    return (
      reason ||
      (language === "en"
        ? "I could not preview the order with the current details."
        : "مقدرتش أراجع الطلب بالتفاصيل الحالية.")
    );
  }

  const total =
    typeof preview.output?.totalAmount === "number" ? preview.output.totalAmount : null;
  const currency =
    typeof preview.output?.currency === "string" ? preview.output.currency : "";
  const summary =
    language === "en"
      ? `Order preview: ${productKey} x${fields.quantity}; ${fields.customerName}; ${fields.governorate}/${fields.zoneName}; ${fields.deliveryAddress}; total ${total ?? "?"} ${currency}. Reply with an explicit confirmation to create the order.`
      : `مراجعة الطلب: ${productKey} × ${fields.quantity}؛ ${fields.customerName}؛ ${fields.governorate}/${fields.zoneName}؛ ${fields.deliveryAddress}؛ الإجمالي ${total ?? "؟"} ${currency}. لو موافق ابعت تأكيد صريح لإنشاء الطلب.`;

  if (!fields.confirmed) {
    return summary;
  }

  const created = await input.route("create_sales_order", {
    customerConfirmed: true,
    items: [{ productId: productKey, quantity: fields.quantity }],
    customerName: fields.customerName,
    customerPhone: fields.customerPhone,
    governorate: fields.governorate,
    zoneName: fields.zoneName,
    deliveryAddress: fields.deliveryAddress,
    deliveryNotes: fields.deliveryNotes ?? undefined,
  });

  if (created.status === "failed" || created.output?.ok === false) {
    const code = typeof created.output?.code === "string" ? created.output.code : "";
    if (code === "confirmation_required") {
      return summary;
    }
    const reason =
      typeof created.output?.reason === "string"
        ? created.output.reason
        : typeof created.output?.message === "string"
          ? created.output.message
          : "";
    return reason || (language === "en" ? "The order was not created." : "الطلب ما اتعملش.");
  }

  const orderNumber =
    typeof created.output?.orderNumber === "string" ? created.output.orderNumber : "";
  if (created.output?.alreadyExisted === true) {
    return language === "en"
      ? `Order ${orderNumber || ""} was already recorded. I did not create a duplicate.`
      : `الطلب ${orderNumber || ""} مسجّل قبل كده. معملتش نسخة مكررة.`;
  }
  return language === "en"
    ? `Order ${orderNumber || ""} was created and is awaiting team review. Payment is unpaid COD.`
    : `اتعمل الطلب ${orderNumber || ""} وهو في انتظار مراجعة الفريق. الدفع كاش عند الاستلام ولسه مش مدفوع.`;
}
