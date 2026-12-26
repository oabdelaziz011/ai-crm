/**
 * Receipt and kitchen ticket documents printed with the browser's window.print.
 * Everything shown comes from the backend; a receipt says "paid" only when the
 * payment status returned by the database is exactly "paid".
 */
import {
  formatRestaurantAmount,
  formatRestaurantDateTime,
  restaurantDisplayNumber,
  restaurantOrderTypeLabelKey,
  restaurantPaymentMethodLabelKey,
  restaurantSourceChannelLabelKey,
  type RestaurantKitchenTicket,
  type RestaurantNamedSnapshot,
  type RestaurantReceiptPayload,
} from "./restaurant-phase7.ts";
import { restaurantPaymentDisplayKey } from "./restaurant-ordering.ts";

export type RestaurantPaperSize = "80mm" | "a4";

type Translate = (key: string, options?: Record<string, unknown>) => string;

export type RestaurantPrintOptions = {
  t: Translate;
  locale: string;
  paper: RestaurantPaperSize;
};

export function restaurantPrintDirection(locale: string): "rtl" | "ltr" {
  return locale.toLowerCase().startsWith("ar") ? "rtl" : "ltr";
}

export function escapeRestaurantPrintText(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const esc = escapeRestaurantPrintText;

const PAGE_CSS: Record<RestaurantPaperSize, string> = {
  "80mm": "@page { size: 80mm auto; margin: 3mm; } body { width: 72mm; font-size: 12px; }",
  a4: "@page { size: A4; margin: 15mm; } body { max-width: 180mm; margin: 0 auto; font-size: 14px; }",
};

function documentShell(title: string, body: string, options: RestaurantPrintOptions): string {
  const language = options.locale.split("-")[0] || "en";
  return `<!doctype html>
<html lang="${esc(language)}" dir="${restaurantPrintDirection(options.locale)}">
<head>
<meta charset="utf-8">
<title>${esc(title)}</title>
<style>
${PAGE_CSS[options.paper]}
* { box-sizing: border-box; }
body { font-family: "Segoe UI", Tahoma, Arial, sans-serif; color: #000; background: #fff; }
h1 { font-size: 1.3em; margin: 0 0 2px; text-align: center; }
p { margin: 2px 0; }
.center { text-align: center; }
.number { font-size: 2.2em; font-weight: 700; text-align: center; margin: 6px 0; }
.rule { border-top: 1px dashed #000; margin: 6px 0; }
table { width: 100%; border-collapse: collapse; }
td { vertical-align: top; padding: 2px 0; text-align: start; }
td.amount { text-align: end; white-space: nowrap; padding-inline-start: 8px; }
.detail { padding-inline-start: 10px; font-size: 0.9em; }
.party { margin: 6px 0; }
.party p { margin: 1px 0; }
.party .label { font-weight: 700; }
.total { font-weight: 700; font-size: 1.15em; }
.paid { border: 2px solid #000; font-weight: 700; text-align: center; padding: 4px; margin: 6px 0; }
</style>
</head>
<body>
${body}
</body>
</html>`;
}

function label(t: Translate, key: string | null, fallback: string): string {
  return key ? t(key) : fallback;
}

function optionLines(
  variant: RestaurantNamedSnapshot,
  modifiers: RestaurantNamedSnapshot[] | null,
  instructions: string | null,
  notes: string | null,
): string {
  const lines = [
    variant?.name,
    (modifiers ?? []).map((modifier) => modifier?.name).filter(Boolean).join(", "),
    instructions,
    notes,
  ].filter(Boolean);
  return lines.map((line) => `<div class="detail">${esc(line)}</div>`).join("");
}

function row(name: string, amount: string, className = ""): string {
  return `<tr class="${className}"><td>${esc(name)}</td><td class="amount">${esc(amount)}</td></tr>`;
}

function textPart(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function receiptCustomerLines(
  customer: RestaurantReceiptPayload["customer"],
  t: Translate,
): string {
  const name = textPart(customer?.name);
  const phone = textPart(customer?.phone);
  const email = textPart(customer?.email);
  if (!name && !phone && !email) return "";
  return `<div class="party">
<p class="label">${esc(t("restaurantPrint.customer"))}</p>
${name ? `<p>${esc(name)}</p>` : ""}
${phone ? `<p dir="ltr">${esc(phone)}</p>` : ""}
${email ? `<p dir="ltr">${esc(email)}</p>` : ""}
</div>`;
}

function receiptAddressLines(address: Record<string, unknown> | null, t: Translate): string {
  if (!address) return "";
  const known = [
    [t("restaurantPrint.governorate"), textPart(address.governorate)],
    [t("restaurantPrint.area"), textPart(address.area) || textPart(address.cityArea) || textPart(address.city_area)],
    [t("restaurantPrint.address"), textPart(address.line1) || textPart(address.address)],
    [t("restaurantPrint.notes"), textPart(address.notes)],
  ].filter(([, value]) => value);
  const lines = known.length > 0
    ? known
    : Object.values(address).flatMap((part) => {
      const value = textPart(part);
      return value ? [[t("restaurantPrint.address"), value] as const] : [];
    });
  if (lines.length === 0) return "";
  return `<div class="party">
<p class="label">${esc(t("restaurantPrint.deliveryDetails"))}</p>
${lines.map(([labelText, value]) => `<p>${esc(labelText)}: ${esc(value)}</p>`).join("")}
</div>`;
}

export function buildRestaurantReceiptHtml(
  receipt: RestaurantReceiptPayload,
  options: RestaurantPrintOptions,
): string {
  const { t, locale } = options;
  const { order, totals, payment, branch } = receipt;
  const currency = totals.currency;
  const number = restaurantDisplayNumber(order.display_number, order.order_number, order.display_date);
  const customerLines = receiptCustomerLines(receipt.customer, t);
  const addressLines = receiptAddressLines(receipt.delivery_address, t);
  const paymentStatusKey = restaurantPaymentDisplayKey({
    payment_status: payment.status,
    payment_method: payment.method,
    order_type: order.order_type,
  });
  const paymentStatus = paymentStatusKey
    ? t(paymentStatusKey, { defaultValue: payment.status })
    : t(`restaurantOrders.payments.${payment.status}`, { defaultValue: payment.status });
  const meta = [
    label(t, restaurantOrderTypeLabelKey(order.order_type), order.order_type),
    order.table_name ? t("restaurantPrint.table", { name: order.table_name }) : "",
    label(t, restaurantSourceChannelLabelKey(order.source_channel), order.source_channel),
  ].filter(Boolean).join(" · ");

  const items = receipt.items
    .map((item) => `<tr><td>${esc(item.quantity)} × ${esc(item.name)}${optionLines(
      item.variant,
      item.modifiers,
      item.special_instructions,
      item.item_notes,
    )}</td><td class="amount">${esc(formatRestaurantAmount(item.line_subtotal))}</td></tr>`)
    .join("");

  const body = `
<h1>${esc(receipt.restaurant?.name ?? "")}</h1>
<p class="center">${esc(branch?.name ?? "")}</p>
${branch?.address ? `<p class="center">${esc(branch.address)}</p>` : ""}
${branch?.phone ? `<p class="center" dir="ltr">${esc(branch.phone)}</p>` : ""}
<div class="rule"></div>
<p class="number">${esc(number)}</p>
<p class="center">${esc(order.order_number)}</p>
<p class="center">${esc(meta)}</p>
<p class="center">${esc(formatRestaurantDateTime(order.created_at, locale, branch?.timezone))}</p>
${customerLines}
${addressLines}
<div class="rule"></div>
<table><tbody>${items}</tbody></table>
<div class="rule"></div>
<table><tbody>
${row(t("restaurantOrders.subtotal"), formatRestaurantAmount(totals.subtotal, currency))}
${Number(totals.discount_amount ?? 0) > 0 ? row(t("restaurantPos.discount"), formatRestaurantAmount(totals.discount_amount, currency)) : ""}
${Number(totals.service_amount ?? 0) > 0 ? row(t("restaurantPos.service"), formatRestaurantAmount(totals.service_amount, currency)) : ""}
${Number(totals.delivery_fee ?? 0) > 0 ? row(t("restaurantOrders.deliveryFee"), formatRestaurantAmount(totals.delivery_fee, currency)) : ""}
${Number(totals.tax_amount ?? 0) > 0 ? row(t("restaurantOrders.tax"), formatRestaurantAmount(totals.tax_amount, currency)) : ""}
${row(t("restaurantOrders.total"), formatRestaurantAmount(totals.total, currency), "total")}
</tbody></table>
<div class="rule"></div>
<p>${esc(t("restaurantPrint.paymentMethod"))}: ${esc(label(t, restaurantPaymentMethodLabelKey(payment.method), payment.method))}</p>
<p>${esc(t("restaurantPrint.paymentStatus"))}: ${esc(paymentStatus)}</p>
${payment.status === "paid" ? `<div class="paid">${esc(t("restaurantPrint.paid"))}</div>` : ""}
${payment.transaction_ref ? `<p>${esc(t("restaurantPrint.reference"))}: <span dir="ltr">${esc(payment.transaction_ref)}</span></p>` : ""}
<p class="center">${esc(t("restaurantPrint.thanks"))}</p>`;

  return documentShell(t("restaurantPrint.receiptTitle", { number }), body, options);
}

export function buildRestaurantKitchenTicketHtml(
  ticket: RestaurantKitchenTicket,
  options: RestaurantPrintOptions,
): string {
  const { t, locale } = options;
  const number = restaurantDisplayNumber(ticket.display_number, ticket.order_number, ticket.display_date);
  const meta = [
    label(t, restaurantOrderTypeLabelKey(ticket.order_type), ticket.order_type),
    ticket.table_name ? t("restaurantPrint.table", { name: ticket.table_name }) : "",
    label(t, restaurantSourceChannelLabelKey(ticket.source_channel), ticket.source_channel),
  ].filter(Boolean).join(" · ");
  const items = ticket.items
    .map((item) => `<tr><td><strong>${esc(item.quantity)} × ${esc(item.product_name)}</strong>${optionLines(
      item.variant,
      item.modifiers,
      item.special_instructions,
      item.item_notes,
    )}</td></tr>`)
    .join("");

  const body = `
<h1>${esc(t("restaurantPrint.kitchenTicket"))}</h1>
<p class="number">${esc(number)}</p>
<p class="center">${esc(meta)}</p>
<p class="center">${esc(t("restaurantPrint.ticketSequence", { sequence: ticket.sequence }))}</p>
<p class="center">${esc(formatRestaurantDateTime(ticket.created_at, locale))}</p>
<div class="rule"></div>
<table><tbody>${items}</tbody></table>`;

  return documentShell(`${t("restaurantPrint.kitchenTicket")} ${number}`, body, options);
}

/**
 * Prints a standalone document through a hidden frame and calls its
 * window.print, so dashboard chrome and pop-up blockers stay out of the way.
 */
export function printRestaurantDocument(html: string): void {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.position = "fixed";
  frame.style.width = "0";
  frame.style.height = "0";
  frame.style.border = "0";
  frame.onload = () => {
    const target = frame.contentWindow;
    if (!target) {
      frame.remove();
      return;
    }
    target.onafterprint = () => frame.remove();
    target.focus();
    target.print();
  };
  frame.srcdoc = html;
  document.body.appendChild(frame);
  window.setTimeout(() => frame.remove(), 5 * 60_000);
}
