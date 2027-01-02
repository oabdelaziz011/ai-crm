import type { RuntimeGatewayChatRequest } from "../ports/runtime-ports.js";
import type { RuntimeToolPort } from "../ports/runtime-ports.js";
import type { ServiceContext } from "../types.js";
import { restaurantRuntimeContextAvailable } from "./restaurant-service-discovery.js";
import {
  understandRestaurantTurn,
  type RestaurantTurnUnderstanding,
} from "./restaurant-turn-understanding.js";

type ToolExecution = {
  toolKey: string;
  executionId: string;
  status: string;
  output: Record<string, unknown> | null;
  durationMs: number;
  input?: Record<string, unknown> | null;
};

function latestUserText(messages: RuntimeGatewayChatRequest["messages"]): string {
  return [...messages].reverse().find((message) => message.role === "user")?.content?.toString().trim() ?? "";
}

function looksLikeHistory(text: string): boolean {
  return /(previous orders|last order|order history|what did i order|طلباتي|آخر أوردر|اخر اوردر|الأوردر اللي فات|الاوردر اللي فات|letzte bestellung|vorherige bestellungen)/iu.test(text);
}

function looksLikeReorder(text: string): boolean {
  return /(repeat my last order|reorder|same order|نفس الأوردر|نفس الاوردر|اطلب نفس|nochmal bestellen|gleiche bestellung)/iu.test(text);
}

function looksLikeKeepAvailable(text: string): boolean {
  return /(keep the available|available items only|المتاح بس|خلّي المتاح|behalte die verfügbaren)/iu.test(text);
}

function looksLikeReplaceCart(text: string): boolean {
  return /(replace the cart|start a new cart|استبدل السلة|ابدأ سلة جديدة|warenkorb ersetzen)/iu.test(text);
}

function looksLikeUseSavedAddress(text: string): boolean {
  return /^(yes|نعم|أيوه|ايوه|اه|استخدمه|العنوان ده|ja|1|الأول|الاول)$/iu.test(text.trim());
}

function looksLikeNewAddress(text: string): boolean {
  return /(new address|عنوان جديد|عنوان تاني|neue adresse)/iu.test(text);
}

async function route(
  input: {
    tools: RuntimeToolPort;
    ctx: ServiceContext;
    conversationId: string;
    toolExecutions: ToolExecution[];
  },
  toolKey: string,
  toolInput: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  const routed = await input.tools.route(input.ctx, {
    conversationId: input.conversationId,
    toolKey,
    input: toolInput,
    triggeredBy: "agent",
  });
  input.toolExecutions.push({
    toolKey: routed.toolKey,
    executionId: routed.executionId,
    status: routed.status,
    output: routed.output,
    durationMs: routed.durationMs,
    input: toolInput,
  });
  return routed.output;
}

function formatHistory(language: RestaurantTurnUnderstanding["language"], orders: Array<Record<string, unknown>>): string {
  if (orders.length === 0) {
    if (language === "en") return "There is no previous restaurant order for this customer. I can show the current published menu.";
    if (language === "de") return "Für diesen Kunden gibt es keine vorherige Restaurantbestellung. Ich kann das aktuelle Menü zeigen.";
    return "مفيش أوردر سابق للعميل ده. أقدر أعرض المنيو الحالي.";
  }
  const lines = orders.slice(0, 5).map((order) => {
    const items = Array.isArray(order.items)
      ? order.items.map((item) => {
          const row = item as { quantity?: number; name?: string };
          return `${row.quantity ?? 1}x ${row.name ?? ""}`.trim();
        }).join(", ")
      : "";
    return `${String(order.orderNumber ?? order.orderId)} — ${String(order.createdAt ?? "")} — ${items} — ${String(order.total ?? "")} ${String(order.currency ?? "")} — ${String(order.fulfillmentMethod ?? "")} — ${String(order.status ?? "")}`;
  });
  if (language === "en") return ["Your recent orders:", ...lines].join("\n");
  if (language === "de") return ["Ihre letzten Bestellungen:", ...lines].join("\n");
  return ["أوردراتك الأخيرة:", ...lines].join("\n");
}

export async function ensureRestaurantReturningCustomer(input: {
  tools: RuntimeToolPort | null | undefined;
  ctx: ServiceContext;
  conversationId: string;
  allowedToolKeys: readonly string[];
  toolsOffered: readonly unknown[] | null | undefined;
  messages: RuntimeGatewayChatRequest["messages"];
  toolExecutions: ToolExecution[];
  understanding?: RestaurantTurnUnderstanding | null;
}): Promise<string | null> {
  const tools = input.tools;
  if (!tools) return null;
  if (!restaurantRuntimeContextAvailable({
    allowedToolKeys: input.allowedToolKeys,
    tools: input.toolsOffered,
    messages: input.messages,
  })) {
    return null;
  }
  const latest = latestUserText(input.messages);
  if (!latest) return null;
  const understanding = input.understanding ?? understandRestaurantTurn(
    latest,
    input.messages.map((message) => ({ role: message.role, content: String(message.content ?? "") })),
  );
  const language = understanding.language;

  if ((looksLikeHistory(latest) || looksLikeReorder(latest)) && input.allowedToolKeys.includes("restaurant_find_customer_orders")) {
    const found = await route({ ...input, tools }, "restaurant_find_customer_orders", {});
    const orders = Array.isArray(found?.orders) ? found.orders as Array<Record<string, unknown>> : [];
    if (!looksLikeReorder(latest)) return formatHistory(language, orders);
    if (orders.length === 0) return formatHistory(language, orders);
    if (!input.allowedToolKeys.includes("restaurant_reorder_previous_order")) {
      if (!input.allowedToolKeys.includes("restaurant_cart_add_item")) return formatHistory(language, orders);
      if (input.allowedToolKeys.includes("restaurant_cart_summary") && !looksLikeReplaceCart(latest)) {
        const summary = await route({ ...input, tools }, "restaurant_cart_summary", {});
        const lines = summary?.cart && typeof summary.cart === "object" ? (summary.cart as { lines?: unknown[] }).lines : null;
        if (Array.isArray(lines) && lines.length > 0) {
          if (language === "en") return "You already have an open cart. Say if I should replace it with the previous order. The current cart was not changed.";
          if (language === "de") return "Es gibt bereits einen offenen Warenkorb. Sagen Sie, ob ich ihn durch die vorherige Bestellung ersetzen soll.";
          return "عندك سلة مفتوحة. قولّي لو أستبدلها بالأوردر السابق. السلة الحالية ما اتغيرتش.";
        }
      }
      const items = Array.isArray(orders[0]?.items) ? orders[0]!.items as Array<Record<string, unknown>> : [];
      const added: string[] = [];
      const unavailable: string[] = [];
      for (const item of items) {
        if (typeof item.productId !== "string") {
          unavailable.push(String(item.name ?? ""));
          continue;
        }
        const result = await route({ ...input, tools }, "restaurant_cart_add_item", {
          productId: item.productId,
          quantity: typeof item.quantity === "number" ? item.quantity : 1,
          variantId: typeof item.variantId === "string" ? item.variantId : null,
          modifierIds: Array.isArray(item.modifierIds) ? item.modifierIds : [],
        });
        if (result?.success === true) added.push(String(item.name ?? item.productId));
        else unavailable.push(String(item.name ?? item.productId));
      }
      if (unavailable.length > 0) {
        if (language === "en") return `I could not add every previous item. Unavailable or changed: ${unavailable.filter(Boolean).join(", ")}. The previous order was not changed.`;
        if (language === "de") return `Nicht alle vorherigen Artikel konnten hinzugefügt werden: ${unavailable.filter(Boolean).join(", ")}.`;
        return `ما قدرتش أضيف كل أصناف الأوردر السابق. غير المتاح أو المتغير: ${unavailable.filter(Boolean).join("، ")}. الأوردر السابق ما اتغيرش.`;
      }
      if (added.length === 0) return formatHistory(language, orders);
      if (language === "en") return "I rebuilt a new cart from the previous order using current prices. Review the cart, then choose pickup or delivery.";
      if (language === "de") return "Ich habe einen neuen Warenkorb aus der vorherigen Bestellung mit aktuellen Preisen erstellt.";
      return "عملت سلة جديدة من الأوردر السابق بالأسعار الحالية. راجع السلة، وبعدين اختار استلام أو توصيل.";
    }
    const reordered = await route({ ...input, tools }, "restaurant_reorder_previous_order", {
      replaceCartConfirmed: looksLikeReplaceCart(latest),
      keepAvailableOnly: looksLikeKeepAvailable(latest),
    });
    if (reordered?.code === "restaurant_cart_already_active") {
      if (language === "en") return "You already have an open cart. Say if I should replace it with the previous order. The current cart was not changed.";
      if (language === "de") return "Es gibt bereits einen offenen Warenkorb. Sagen Sie, ob ich ihn durch die vorherige Bestellung ersetzen soll.";
      return "عندك سلة مفتوحة. قولّي لو أستبدلها بالأوردر السابق. السلة الحالية ما اتغيرتش.";
    }
    if (reordered?.code === "restaurant_reorder_items_changed") {
      const missing = [...(Array.isArray(reordered.unavailable) ? reordered.unavailable : []), ...(Array.isArray(reordered.changed) ? reordered.changed : [])]
        .map((item) => String((item as { name?: string }).name ?? ""))
        .filter(Boolean)
        .join(", ");
      if (language === "en") return `Some items from the previous order are no longer available or changed: ${missing}. Should I keep only the available items?`;
      if (language === "de") return `Einige Artikel der vorherigen Bestellung sind nicht mehr verfügbar oder haben sich geändert: ${missing}. Soll ich nur die verfügbaren Artikel behalten?`;
      return `في أصناف من الأوردر السابق مش متاحة أو اتغيرت: ${missing}. أحط المتاح بس؟`;
    }
    if (reordered?.success === true) {
      if (language === "en") return "I rebuilt a new cart from the previous order using current prices. Review the cart, then choose pickup or delivery. The previous order was not changed.";
      if (language === "de") return "Ich habe einen neuen Warenkorb aus der vorherigen Bestellung mit aktuellen Preisen erstellt. Bitte prüfen und Abholung oder Lieferung wählen.";
      return "عملت سلة جديدة من الأوردر السابق بالأسعار الحالية. راجع السلة، وبعدين اختار استلام أو توصيل. الأوردر السابق ما اتغيرش.";
    }
    return formatHistory(language, orders);
  }

  if (
    (understanding.intent === "greeting" || understanding.intent === "order_start")
    && input.allowedToolKeys.includes("restaurant_get_ordering_context")
  ) {
    const context = await route({ ...input, tools }, "restaurant_get_ordering_context", {});
    const returning = context?.returningCustomer && typeof context.returningCustomer === "object"
      ? context.returningCustomer as { known?: boolean; name?: string | null }
      : null;
    if (returning?.known && returning.name && understanding.intent === "greeting") {
      if (language === "en") return `Welcome back, ${returning.name}. What would you like to order today?`;
      if (language === "de") return `Willkommen zurück, ${returning.name}. Was möchten Sie heute bestellen?`;
      return `أهلاً يا ${returning.name}، نورتنا تاني! تحب تطلب إيه النهارده؟`;
    }
  }

  if (
    understanding.fulfillment === "delivery"
    && (input.allowedToolKeys.includes("restaurant_list_saved_addresses") || input.allowedToolKeys.includes("restaurant_read_customer_profile"))
    && !looksLikeNewAddress(latest)
  ) {
    const listed = input.allowedToolKeys.includes("restaurant_list_saved_addresses")
      ? await route({ ...input, tools }, "restaurant_list_saved_addresses", {})
      : await route({ ...input, tools }, "restaurant_read_customer_profile", {});
    const addresses = Array.isArray(listed?.addresses)
      ? listed.addresses as Array<Record<string, unknown>>
      : Array.isArray(listed?.savedAddresses)
        ? listed.savedAddresses as Array<Record<string, unknown>>
        : [];
    if (addresses.length === 0) return null;
    const choice = latest.match(/^(\d+)$/)?.[1];
    const selected = choice
      ? addresses[Number(choice) - 1]
      : addresses.length === 1 && looksLikeUseSavedAddress(latest)
        ? addresses[0]
        : addresses.find((row) => typeof row.label === "string" && latest.includes(row.label));
    if (
      selected
      && typeof selected.addressId === "string"
      && !input.allowedToolKeys.includes("restaurant_select_saved_address")
    ) {
      if (language === "en") return "I can list the saved addresses, but this published employee cannot select one yet. Please share the WhatsApp location for this order, or ask staff to add saved-address selection.";
      if (language === "de") return "Gespeicherte Adressen können angezeigt werden, aber diese Auswahl ist für den veröffentlichten Mitarbeiter noch nicht freigeschaltet. Bitte senden Sie den WhatsApp-Standort.";
      return "أقدر أعرض العناوين المحفوظة، لكن اختيار عنوان محفوظ مش متاح للموظف المنشور حالياً. ابعت لوكيشن واتساب للأوردر ده.";
    }
    if (selected && typeof selected.addressId === "string" && input.allowedToolKeys.includes("restaurant_select_saved_address")) {
      const used = await route({ ...input, tools }, "restaurant_select_saved_address", { addressId: selected.addressId });
      if (used?.code === "restaurant_precise_location_required") {
        if (language === "en") return "I selected that saved address, but it has no map coordinates. Please share your WhatsApp location so I can check delivery coverage.";
        if (language === "de") return "Die gespeicherte Adresse wurde gewählt, hat aber keine Koordinaten. Bitte senden Sie Ihren WhatsApp-Standort.";
        return "اخترت العنوان المحفوظ، لكن مفيش إحداثيات. ابعت لوكيشن واتساب عشان أتأكد من نطاق التوصيل.";
      }
      if (used?.success === true) {
        if (language === "en") return `I received ${String(selected.summary ?? "the selected address")}. Please confirm this location before I use it for delivery.`;
        if (language === "de") return `Die Adresse ${String(selected.summary ?? "die gewählte Adresse")} ist angekommen. Bitte bestätigen Sie den Standort vor der Lieferung.`;
        return `استلمت ${String(selected.summary ?? "العنوان المختار")}. أكد اللوكيشن ده قبل ما أستخدمه في التوصيل.`;
      }
      if (used?.code === "restaurant_out_of_coverage") {
        if (language === "en") return "That saved address is outside the delivery area. The cart is kept. Share another location or choose pickup.";
        if (language === "de") return "Diese gespeicherte Adresse liegt außerhalb des Liefergebiets. Der Warenkorb bleibt erhalten.";
        return "العنوان المحفوظ ده خارج نطاق التوصيل. السلة زي ما هي. ابعت لوكيشن تاني أو اختار الاستلام.";
      }
    }
    if (!selected && understanding.intent === "fulfillment") {
      const lines = addresses.map((row, index) => `${index + 1}. ${String(row.summary ?? row.label ?? "")}`);
      if (language === "en") return ["I found saved addresses. Which one should I use for this order, or do you want a new address?", ...lines].join("\n");
      if (language === "de") return ["Ich habe gespeicherte Adressen gefunden. Welche soll ich für diese Bestellung verwenden, oder möchten Sie eine neue Adresse?", ...lines].join("\n");
      return ["لقيت عناوين محفوظة. أستخدم أنهي عنوان للأوردر ده، ولا عنوان جديد؟", ...lines].join("\n");
    }
  }

  return null;
}
