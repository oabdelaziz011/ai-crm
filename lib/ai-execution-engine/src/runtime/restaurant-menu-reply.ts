import {
  formatRestaurantCartAddedReply,
  formatRestaurantCartSummaryReply,
  isExplicitRestaurantOrderConfirmation,
  looksLikeRestaurantCartQuestion,
  matchPublishedMenuItemFromCustomerText,
  matchPublishedMenuItemsFromCustomerText,
  parseRestaurantCartReplacement,
  formatRestaurantOffersCustomerReply,
  looksLikeRestaurantOffersQuestion,
  menuPresentationFromBrowseResult,
  parseRestaurantSpokenAddons,
  parseRestaurantSpokenOrder,
  readRestaurantMenuItem,
  rememberRestaurantMenuItem,
  resolveRestaurantOptionId,
  foldRestaurantSpeech,
} from "@workspace/ai-tool-router";
import type { RuntimeGatewayChatRequest, RuntimeGatewayChatResponse } from "../ports/runtime-ports.js";
import type { RuntimeToolPort } from "../ports/runtime-ports.js";
import type { ServiceContext } from "../types.js";
import {
  formatRestaurantCheckoutAsk,
  nextRestaurantCheckoutField,
  readRestaurantCheckoutSnapshot,
} from "./restaurant-order-progress.js";
import { restaurantRuntimeContextAvailable } from "./restaurant-service-discovery.js";
import {
  looksLikeGeneralRestaurantTurn,
  looksLikeRestaurantDeliveryContact,
  looksLikeRestaurantLocationPin,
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
  return String([...messages].reverse().find((message) => message.role === "user")?.content ?? "").trim();
}

function understandingFor(
  messages: RuntimeGatewayChatRequest["messages"],
  understanding?: RestaurantTurnUnderstanding | null,
): RestaurantTurnUnderstanding {
  return understanding ?? understandRestaurantTurn(
    latestUserText(messages),
    messages.map((message) => ({ role: message.role, content: String(message.content ?? "") })),
  );
}

function lastSucceeded(executions: ToolExecution[], keys: string[]): ToolExecution | null {
  return [...executions].reverse().find((row) => keys.includes(row.toolKey) && row.status !== "failed" && row.output?.success !== false) ?? null;
}

function isFullMenuBrowse(row: ToolExecution): boolean {
  if (row.toolKey !== "restaurant_browse_menu" || row.status === "failed" || row.output?.success === false) return false;
  if (itemsOf(row.output).length === 0) return false;
  const query = String(row.input?.query ?? "").trim();
  const categoryId = String(row.input?.categoryId ?? "").trim();
  const offset = typeof row.input?.offset === "number" ? row.input.offset : 0;
  return !query && !categoryId && offset === 0;
}

function lastMenuCatalog(executions: ToolExecution[]): ToolExecution | null {
  const fullBrowse = [...executions].reverse().find((row) => isFullMenuBrowse(row));
  return fullBrowse ?? lastSucceeded(executions, ["restaurant_browse_menu"]) ?? lastSucceeded(executions, ["restaurant_search_menu"]);
}

function itemsOf(output: Record<string, unknown> | null | undefined): Array<{ productId?: string; name?: string; price?: number; currency?: string; hasVariants?: boolean; requiresVariant?: boolean; hasAddOns?: boolean }> {
  return Array.isArray(output?.items)
    ? output.items as Array<{ productId?: string; name?: string; price?: number; currency?: string; hasVariants?: boolean; requiresVariant?: boolean; hasAddOns?: boolean }>
    : [];
}

async function routeRestaurantTool(input: {
  tools: RuntimeToolPort;
  ctx: ServiceContext;
  conversationId: string;
  toolKey: string;
  toolInput: Record<string, unknown>;
  toolExecutions: ToolExecution[];
}): Promise<Record<string, unknown> | null> {
  const routed = await input.tools.route(input.ctx, {
    conversationId: input.conversationId,
    toolKey: input.toolKey,
    input: input.toolInput,
    triggeredBy: "agent",
  });
  input.toolExecutions.push({
    toolKey: routed.toolKey,
    executionId: routed.executionId,
    status: routed.status,
    output: routed.output,
    durationMs: routed.durationMs,
    input: input.toolInput,
  });
  return routed.output;
}

function needsMenuTools(understanding: RestaurantTurnUnderstanding): boolean {
  return understanding.intent === "menu" || understanding.intent === "offers" || understanding.intent === "order_start" || understanding.intent === "dish" || understanding.intent === "size";
}

export async function ensureRestaurantMenuToolResults(input: {
  tools: RuntimeToolPort | null | undefined;
  ctx: ServiceContext;
  conversationId: string;
  allowedToolKeys: readonly string[];
  toolsOffered: readonly unknown[] | null | undefined;
  messages: RuntimeGatewayChatRequest["messages"];
  toolExecutions: ToolExecution[];
  understanding?: RestaurantTurnUnderstanding | null;
}): Promise<void> {
  if (!input.tools) return;
  if (!restaurantRuntimeContextAvailable({
    allowedToolKeys: input.allowedToolKeys,
    tools: input.toolsOffered,
    messages: input.messages,
  })) {
    return;
  }
  const latest = latestUserText(input.messages);
  if (!latest) return;
  const understanding = understandingFor(input.messages, input.understanding);
  if (understanding.intent === "cart_inspect" || looksLikeRestaurantCartQuestion(latest)) return;
  if (!needsMenuTools(understanding)) return;
  const canBrowse = input.allowedToolKeys.includes("restaurant_browse_menu");
  const canGetItem = input.allowedToolKeys.includes("restaurant_get_menu_item");

  let browse = lastMenuCatalog(input.toolExecutions);
  const browseEmpty = browse != null && itemsOf(browse.output).length === 0;
  const needsFullMenu = understanding.intent === "order_start" || understanding.intent === "menu" || understanding.intent === "offers" || understanding.intent === "dish" || understanding.intent === "size";
  const hasFullBrowse = input.toolExecutions.some((row) => isFullMenuBrowse(row));
  if (canBrowse && (!browse || browseEmpty || (needsFullMenu && !hasFullBrowse))) {
    const fullMenu = needsFullMenu;
    await routeRestaurantTool({
      tools: input.tools,
      ctx: input.ctx,
      conversationId: input.conversationId,
      toolKey: "restaurant_browse_menu",
      toolInput: {},
      toolExecutions: input.toolExecutions,
    });
    browse = lastMenuCatalog(input.toolExecutions);
  }

  if (understanding.intent === "order_start" || understanding.intent === "menu" || understanding.intent === "offers") return;

  const rememberedId = readRestaurantMenuItem(input.conversationId);
  const previousAssistant = [...input.messages].reverse().find((message) => message.role === "assistant")?.content ?? "";
  const matchedItems = matchPublishedMenuItemsFromCustomerText(latest, itemsOf(browse?.output));
  const sizeAnswer = parseRestaurantSpokenOrder(latest).some((line) => Boolean(line.variantName));
  const recoverActiveDish = (understanding.intent === "size" || (understanding.intent === "dish" && sizeAnswer)) && matchedItems.length === 0;
  const matched = matchedItems.length === 1
    ? matchedItems[0]!
    : matchPublishedMenuItemFromCustomerText(latest, itemsOf(browse?.output))
      ?? (recoverActiveDish && rememberedId
        ? itemsOf(browse?.output).find((item) => item.productId === rememberedId) ?? null
        : null)
      ?? (recoverActiveDish
        ? matchPublishedMenuItemFromCustomerText(String(previousAssistant), itemsOf(browse?.output))
        : null);
  const toLoad = matchedItems.length > 0 ? matchedItems : matched ? [matched] : [];
  if (canGetItem) {
    for (const item of toLoad) {
      const already = input.toolExecutions.some(
        (row) => row.toolKey === "restaurant_get_menu_item" && row.status !== "failed" && String(row.output?.item && typeof row.output.item === "object" ? (row.output.item as { productId?: unknown }).productId ?? "" : "") === item.productId,
      );
      if (already) continue;
      await routeRestaurantTool({
        tools: input.tools,
        ctx: input.ctx,
        conversationId: input.conversationId,
        toolKey: "restaurant_get_menu_item",
        toolInput: { productId: item.productId },
        toolExecutions: input.toolExecutions,
      });
    }
  }
  const sized = toLoad.find((item) => {
    const row = itemsOf(browse?.output).find((candidate) => candidate.productId === item.productId);
    return row?.requiresVariant === true || row?.hasVariants === true;
  });
  const loadedId = sized?.productId ?? toLoad[0]?.productId ?? matched?.productId;
  if (loadedId) rememberRestaurantMenuItem(input.conversationId, loadedId);
}

export function applyRestaurantMenuPresentation(
  response: RuntimeGatewayChatResponse,
  toolExecutions: ToolExecution[],
  messages: RuntimeGatewayChatRequest["messages"],
  understandingInput?: RestaurantTurnUnderstanding | null,
): RuntimeGatewayChatResponse {
  const latest = latestUserText(messages);
  const understanding = understandingFor(messages, understandingInput);
  if (understanding.intent === "offers" || looksLikeRestaurantOffersQuestion(latest)) {
    const browse = lastMenuCatalog(toolExecutions);
    const items = Array.isArray(browse?.output?.items) ? browse.output.items as Array<Record<string, unknown>> : [];
    const categories = Array.isArray(browse?.output?.categories) ? browse.output.categories as Array<{ categoryId?: string; name?: string }> : [];
    if (browse?.output) {
      return {
        ...response,
        text: formatRestaurantOffersCustomerReply({
          language: understanding.language,
          currency: String(browse.output.currency ?? ""),
          categories,
          items: items.map((item) => ({
            productId: String(item.productId ?? ""),
            categoryId: item.categoryId == null ? null : String(item.categoryId),
            name: String(item.name ?? ""),
            description: item.description == null ? null : String(item.description),
            price: typeof item.price === "number" ? item.price : undefined,
            originalPrice: typeof item.originalPrice === "number" ? item.originalPrice : null,
            offerEnabled: item.offerEnabled === true,
            available: item.available !== false,
          })),
        }),
        finishReason: "stop",
      };
    }
  }
  if (understanding.intent === "cart_inspect" || looksLikeRestaurantCartQuestion(latest)) {
    const summary = lastSucceeded(toolExecutions, ["restaurant_cart_summary"]);
    if (summary?.output) {
      const cart = summary.output.cart && typeof summary.output.cart === "object"
        ? summary.output.cart as { currency?: string; total?: number; lines?: Array<{ quantity?: number; name?: string; variant?: string | null; addOns?: string[]; lineTotal?: number }> }
        : null;
      const customerReply = typeof summary.output.customerReply === "string" && summary.output.customerReply.trim()
        ? summary.output.customerReply.trim()
        : formatRestaurantCartSummaryReply({
            language: understanding.language,
            cartEmpty: summary.output.cartEmpty === true || !cart,
            cart,
          });
      return { ...response, text: customerReply, finishReason: "stop" };
    }
  }

  const confirmAttempt = [...toolExecutions].reverse().find((row) => row.toolKey === "restaurant_confirm_order");
  if (confirmAttempt && !(confirmAttempt.status !== "failed" && confirmAttempt.output?.success === true && confirmAttempt.output.order)) {
    const language = understanding.language;
    const ask = language === "en"
      ? "Please confirm the latest order summary with an explicit yes before I create the order."
      : language === "de"
        ? "Bitte bestätigen Sie die letzte Bestellübersicht ausdrücklich, bevor ich die Bestellung anlege."
        : "أكد ملخص الطلب الأخير بشكل واضح قبل ما أعمل الأوردر.";
    return { ...response, text: ask, finishReason: "stop" };
  }
  if (isExplicitRestaurantOrderConfirmation(latest) && understanding.intent === "confirm") {
    const confirmed = lastSucceeded(toolExecutions, ["restaurant_confirm_order"]);
    if (!(confirmed?.output?.success === true && confirmed.output.order)) {
      const language = understanding.language;
      const ask = language === "en"
        ? "Please confirm the latest order summary with an explicit yes before I create the order."
        : language === "de"
          ? "Bitte bestätigen Sie die letzte Bestellübersicht ausdrücklich, bevor ich die Bestellung anlege."
          : "أكد ملخص الطلب الأخير بشكل واضح قبل ما أعمل الأوردر.";
      if (!/أكد|confirm|bestätig/iu.test(response.text)) {
        return { ...response, text: ask, finishReason: "stop" };
      }
    } else if (confirmed?.output?.order && typeof confirmed.output.order === "object") {
      return {
        ...response,
        text: formatConfirmedOrderReply(understanding.language, confirmed.output),
        finishReason: "stop",
      };
    }
  }

  const addedSuccessfully = toolExecutions.some(
    (row) => row.toolKey === "restaurant_cart_add_item" && row.status !== "failed" && row.output?.success === true,
  );
  const failedAdd = [...toolExecutions].reverse().find(
    (row) => row.toolKey === "restaurant_cart_add_item" && (row.status === "failed" || row.output?.success === false),
  );
  if (!addedSuccessfully && failedAdd?.output && (understanding.intent === "dish" || understanding.intent === "size" || /unavailable|غير متاح|nicht verfügbar/iu.test(response.text))) {
    const reason = typeof failedAdd.output.reason === "string" && failedAdd.output.reason.trim()
      ? failedAdd.output.reason.trim()
      : understanding.language === "en"
        ? "That dish is not available."
        : understanding.language === "de"
          ? "Dieses Gericht ist nicht verfügbar."
          : "الصنف ده مش متاح.";
    return { ...response, text: reason, finishReason: "stop" };
  }

  if (understanding.intent === "dish" || understanding.intent === "size") {
    const added = toolExecutions.filter(
      (row) => row.toolKey === "restaurant_cart_add_item" && row.status !== "failed" && row.output?.success === true,
    );
    const browseForSize = lastMenuCatalog(toolExecutions);
    const namedForSize = matchPublishedMenuItemsFromCustomerText(latest, itemsOf(browseForSize?.output));
    const waitingForSize = namedForSize.some((named) => {
      const row = itemsOf(browseForSize?.output).find((item) => item.productId === named.productId);
      return (row?.requiresVariant === true || row?.hasVariants === true) && !understanding.size;
    });
    if (added.length > 0 && !waitingForSize) {
      const language = understanding.language;
      const latestCart = lastSucceeded(toolExecutions, ["restaurant_cart_update_item", "restaurant_cart_add_item", "restaurant_cart_summary"]);
      const cartLines = cartLinesFromAdd(latestCart?.output ?? added[added.length - 1]?.output);
      const itemOutput = lastSucceeded(toolExecutions, ["restaurant_get_menu_item"])?.output;
      const item = itemOutput?.item && typeof itemOutput.item === "object" ? itemOutput.item as Record<string, unknown> : null;
      const sizes = optionRows(item?.variantGroups);
      const addons = optionRows(item?.addOnGroups);
      const spokenLines = parseRestaurantSpokenOrder(latest).map((line) => ({
        quantity: line.quantity,
        name: String(item?.name ?? ""),
        variantName: sizes.find((option) => option.id === resolveRestaurantOptionId(sizes, line.variantName, "size"))?.name ?? line.variantName,
        modifierNames: line.modifierNames.map((name) => addons.find((option) => option.id === resolveRestaurantOptionId(addons, name, "addon"))?.name ?? name),
        currency: String(item?.currency ?? itemOutput?.currency ?? ""),
      }));
      const addedThisTurn = linesAddedThisTurn(added);
      const spokenReady = spokenLines.filter((line) => line.name && (line.variantName || !itemRequiresSize(item)));
      const mixedDishes = namedForSize.length > 1 || new Set(addedThisTurn.map((line) => line.name)).size > 1;
      const spokenFitsLastItem = !mixedDishes && spokenReady.length > 0 && (!item || spokenReady.every((line) => !line.variantName || itemRequiresSize(item)));
      const lines = mixedDishes
        ? (addedThisTurn.length > 0 ? addedThisTurn : cartLines)
        : spokenFitsLastItem
          ? spokenReady.map((line) => {
              const addedLine = addedThisTurn.find((addedLine) => addedLine.name === line.name && (!line.variantName || namesShareSize(addedLine.variantName, line.variantName)));
              return addedLine ? { ...line, quantity: addedLine.quantity, currency: addedLine.currency || line.currency, lineTotal: addedLine.lineTotal } : line;
            })
          : addedThisTurn.length > 0 ? addedThisTurn : cartLines;
      if (lines.length > 0) {
        const snapshot = readRestaurantCheckoutSnapshot(added[added.length - 1]?.output);
        const nextField = snapshot ? nextRestaurantCheckoutField(snapshot) : null;
        const continueAsk = nextField === "fulfillment" || nextField == null
          ? language === "en"
            ? "Do you want to add anything else, or choose pickup or delivery?"
            : language === "de"
              ? "Möchten Sie noch etwas hinzufügen, oder Abholung bzw. Lieferung?"
              : "تحب تضيف حاجة تانية، ولا الاستلام من الفرع ولا التوصيل؟"
          : formatRestaurantCheckoutAsk(language, nextField, snapshot?.fulfillmentMethod);
        return {
          ...response,
          text: [formatRestaurantCartAddedReply({
            language,
            lines,
            cartLines,
            nextAsk: continueAsk,
          }), kitchenFollowUpNote(language, toolExecutions)].filter(Boolean).join("\n"),
          finishReason: "stop",
        };
      }
    }
  }

  if (addedSuccessfully && /(?:غير متاح|unavailable|nicht verfügbar)/iu.test(response.text)) {
    const added = toolExecutions.filter(
      (row) => row.toolKey === "restaurant_cart_add_item" && row.status !== "failed" && row.output?.success === true,
    );
    const cartLines = cartLinesFromAdd(added[added.length - 1]?.output);
    const addedThisTurn = linesAddedThisTurn(added);
    if (addedThisTurn.length > 0) {
      return {
        ...response,
        text: formatRestaurantCartAddedReply({
          language: understanding.language,
          lines: addedThisTurn,
          cartLines,
        }),
        finishReason: "stop",
      };
    }
  }

  const addonBrowse = lastMenuCatalog(toolExecutions);
  const namedForAddon = matchPublishedMenuItemsFromCustomerText(latest, itemsOf(addonBrowse?.output));
  if (namedForAddon.length === 0 && parseRestaurantSpokenAddons(latest).some((addon) => addon.quantity != null)) {
    const cartExecution = lastSucceeded(toolExecutions, ["restaurant_cart_update_item", "restaurant_cart_add_item", "restaurant_cart_summary"]);
    const cartLines = cartLinesFromAdd(cartExecution?.output);
    if (cartLines.length > 0) {
      return {
        ...response,
        text: formatRestaurantCartSummaryReply({
          language: understanding.language,
          cartEmpty: false,
          cart: {
            currency: cartLines[0]?.currency,
            lines: cartLines.map((line) => ({
              quantity: line.quantity,
              name: line.name,
              variant: line.variantName,
              addOns: line.modifierNames,
              lineTotal: line.lineTotal,
            })),
            total: typeof cartExecution?.output?.cart === "object" && cartExecution.output.cart && typeof (cartExecution.output.cart as { total?: unknown }).total === "number"
              ? (cartExecution.output.cart as { total: number }).total
              : undefined,
          },
        }),
        finishReason: "stop",
      };
    }
  }

  const replacement = parseRestaurantCartReplacement(latest);
  if (replacement.length > 0) {
    const added = toolExecutions.filter(
      (row) => row.toolKey === "restaurant_cart_add_item" && row.status !== "failed" && row.output?.success === true,
    );
    const removed = toolExecutions.filter(
      (row) => row.toolKey === "restaurant_cart_remove_item" && row.status !== "failed" && row.output?.success === true,
    );
    if (added.length > 0 && removed.length > 0) {
      const cartLines = cartLinesFromAdd(added[added.length - 1]?.output);
      return {
        ...response,
        text: formatRestaurantCartSummaryReply({
          language: understanding.language,
          cartEmpty: cartLines.length === 0,
          cart: { currency: cartLines[0]?.currency, lines: cartLines.map((line) => ({
            quantity: line.quantity,
            name: line.name,
            variant: line.variantName,
            addOns: line.modifierNames,
            lineTotal: line.lineTotal,
          })) },
        }),
        finishReason: "stop",
      };
    }
    const browse = lastMenuCatalog(toolExecutions);
    const targetText = replacement[0]?.to ?? "";
    const publishedTarget = matchPublishedMenuItemsFromCustomerText(targetText, itemsOf(browse?.output));
    const closest = matchPublishedMenuItemsFromCustomerText(targetText.replace(/(?:^|\s)(?:فقط|بس|only)$/u, "").trim(), itemsOf(browse?.output));
    return {
      ...response,
      text: formatRestaurantReplacementMissReply(understanding.language, targetText, publishedTarget[0]?.name ?? closest[0]?.name ?? null),
      finishReason: "stop",
    };
  }

  if (understanding.intent === "cart_update") {
    const removed = toolExecutions.filter(
      (row) => row.toolKey === "restaurant_cart_remove_item" && row.status !== "failed" && row.output?.success === true,
    );
    const updated = toolExecutions.filter(
      (row) => (row.toolKey === "restaurant_cart_update_item" || row.toolKey === "restaurant_cart_add_item") && row.status !== "failed" && row.output?.success === true,
    );
    const summary = lastSucceeded(toolExecutions, ["restaurant_cart_summary", "restaurant_cart_remove_item", "restaurant_cart_update_item", "restaurant_cart_add_item"]);
    const remaining = cartLinesFromAdd(updated[updated.length - 1]?.output ?? removed[removed.length - 1]?.output ?? summary?.output);
    if (removed.length > 0 || updated.length > 0) {
      const removeCount = requestedRemovalQuantity(latest);
      const text = removeCount != null && removeCount > 0 && updated.length > 0 && removed.length === 0
        ? formatCartQuantityReply(understanding.language, remaining, removeCount)
        : formatCartUpdatedReply(understanding.language, remaining);
      return {
        ...response,
        text,
        finishReason: "stop",
      };
    }
    if (summary) {
      const lines = cartLinesFromAdd(summary.output);
      const matches = cartLinesMatchingRemoval(lines.map((line) => ({
        itemId: line.itemId ?? line.name,
        name: line.name,
        variantName: line.variantName,
      })), latest, understanding);
      return {
        ...response,
        text: matches.length > 1
          ? understanding.language === "en"
            ? "Which item should I remove? The cart was not changed."
            : understanding.language === "de"
              ? "Welchen Artikel soll ich entfernen? Der Warenkorb wurde nicht geändert."
              : "أنهي صنف أشيله؟ السلة ما اتغيرتش."
          : formatCartMissingReply(understanding.language),
        finishReason: "stop",
      };
    }
  }

  const failedCoverage = [...toolExecutions].reverse().find(
    (row) => row.toolKey === "restaurant_set_fulfillment" && row.output?.code === "restaurant_out_of_coverage",
  );
  if (failedCoverage?.output) {
    const areas = Array.isArray(failedCoverage.output.allowedAreas)
      ? failedCoverage.output.allowedAreas.map((area) => String(area)).filter(Boolean)
      : [];
    const areaText = areas.join(understanding.language === "ar" ? "، " : ", ");
    const text = understanding.language === "en"
      ? `This address is outside the delivery area.${areaText ? ` We deliver to: ${areaText}.` : ""} The cart is kept. Send a different address, or choose pickup.`
      : understanding.language === "de"
        ? `Diese Adresse liegt außerhalb des Liefergebiets.${areaText ? ` Wir liefern nach: ${areaText}.` : ""} Der Warenkorb bleibt erhalten. Senden Sie eine andere Adresse oder wählen Sie Abholung.`
        : `العنوان ده خارج نطاق التوصيل.${areaText ? ` النطاق المتاح: ${areaText}.` : ""} السلة زي ما هي. ابعت عنوان تاني، أو اختار الاستلام من الفرع.`;
    return { ...response, text, finishReason: "stop" };
  }

  const browse = lastMenuCatalog(toolExecutions);
  const browseReply = menuPresentationFromBrowseResult(browse?.output ?? null);
  if ((understanding.intent === "order_start" || understanding.intent === "menu") && browseReply) {
    return { ...response, text: withOrderFollowUp(browseReply, understanding.language), finishReason: "stop" };
  }

  const namedItems = matchPublishedMenuItemsFromCustomerText(latest, itemsOf(browse?.output));
  if ((understanding.intent === "dish" || understanding.intent === "size") && namedItems.length > 1) {
    return {
      ...response,
      text: formatMatchedOrderReply(namedItems, itemsOf(browse?.output), toolExecutions, understanding, String(browse?.output?.currency ?? "")),
      finishReason: "stop",
    };
  }

  const loadedItem = lastSucceeded(toolExecutions, ["restaurant_get_menu_item"]);
  const itemReply = menuPresentationFromBrowseResult(loadedItem?.output ?? null);
  const namedItem = namedItems.length === 1 ? namedItems[0]! : matchPublishedMenuItemFromCustomerText(latest, itemsOf(browse?.output));
  if (itemReply && (understanding.intent === "dish" || understanding.intent === "size") && (namedItem || understanding.intent === "size")) {
    const item = loadedItem?.output?.item && typeof loadedItem.output.item === "object" ? loadedItem.output.item as Record<string, unknown> : null;
    return { ...response, text: withMissingSizeAsk(itemReply, latest, understanding, item), finishReason: "stop" };
  }

  if (!browseReply) return response;
  const browseItems = itemsOf(browse?.output);
  if (understanding.intent === "dish" || understanding.intent === "size") {
    if (namedItems.length === 0) {
      if (understandRestaurantTurn(latest).intent === "order_start") {
        return { ...response, text: withOrderFollowUp(browseReply, understanding.language), finishReason: "stop" };
      }
      if (looksLikeGeneralRestaurantTurn(latest) || looksLikeRestaurantDeliveryContact(latest) || looksLikeRestaurantLocationPin(latest)) return response;
      const looksLikeDishAttempt =
        /(?:عايز|عاوز|هات|ضيف|اطلب|أطلب|want|möchte)/iu.test(latest)
        || Boolean(understanding.quantity)
        || Boolean(understanding.size)
        || understanding.addons.length > 0;
      if (looksLikeDishAttempt) {
        return {
          ...response,
          text: unmatchedDishReply(understanding.language),
          finishReason: "stop",
        };
      }
      return response;
    }
  }
  const omitted = browseItems.some((itemRow) => itemRow.name && !response.text.includes(itemRow.name));
  if (understanding.intent === "menu" || omitted) {
    return { ...response, text: withOrderFollowUp(browseReply, understanding.language), finishReason: "stop" };
  }
  return response;
}

function formatMatchedOrderReply(
  namedItems: Array<{ productId: string; name: string }>,
  browseItems: Array<{ productId?: string; name?: string; price?: number; currency?: string; requiresVariant?: boolean; hasVariants?: boolean }>,
  toolExecutions: ToolExecution[],
  understanding: RestaurantTurnUnderstanding,
  browseCurrency = "",
): string {
  const language = understanding.language;
  const added = toolExecutions.filter(
    (row) => row.toolKey === "restaurant_cart_add_item" && row.status !== "failed" && row.output?.success === true,
  );
  const addedNames = new Set(linesAddedThisTurn(added).map((line) => line.name));
  const lines = [
    language === "en" ? "I understood this order:" : language === "de" ? "Ich habe diese Bestellung verstanden:" : "فهمت طلبك:",
  ];
  const missingSize: string[] = [];
  for (const named of namedItems) {
    const row = browseItems.find((item) => item.productId === named.productId);
    const currency = browseCurrency || row?.currency || "";
    const price = typeof row?.price === "number" ? ` — ${row.price.toFixed(2)} ${currency}`.trim() : "";
    const addedNote = addedNames.has(named.name)
      ? language === "en" ? " — added" : language === "de" ? " — hinzugefügt" : " — اتضاف"
      : "";
    lines.push(`- ${named.name}${price}${addedNote}`);
    const detail = toolExecutions.find((execution) => {
      const item = execution.output?.item;
      return execution.toolKey === "restaurant_get_menu_item" && item && typeof item === "object" && String((item as { productId?: unknown }).productId ?? "") === named.productId;
    });
    const item = detail?.output?.item && typeof detail.output.item === "object" ? detail.output.item as { variantGroups?: unknown } : null;
    const sizes = optionRows(item?.variantGroups).map((option) => option.name);
    if ((row?.requiresVariant || row?.hasVariants) && !understanding.size) {
      missingSize.push(sizes.length > 0 ? `${named.name}: ${sizes.join("، ")}` : named.name);
    }
  }
  if (missingSize.length > 0) {
    lines.push("");
    lines.push(
      language === "en"
        ? `Choose the size for ${missingSize.join("; ")}.`
        : language === "de"
          ? `Bitte wählen Sie die Größe für ${missingSize.join("; ")}.`
          : `اختار الحجم لـ ${missingSize.join("؛ ")}.`,
    );
  }
  return lines.join("\n");
}

function unmatchedDishReply(language: RestaurantTurnUnderstanding["language"]): string {
  if (language === "en") return "I could not match those dishes on the published menu. Send the dish names again.";
  if (language === "de") return "Ich konnte diese Gerichte nicht auf der veröffentlichten Speisekarte finden. Schreiben Sie die Gerichtnamen noch einmal.";
  return "ملقيتش الأصناف دي في المنيو المنشور. اكتب أسماء الأطباق تاني.";
}

function withOrderFollowUp(menuReply: string, language: RestaurantTurnUnderstanding["language"]): string {
  const ask =
    language === "en"
      ? "What would you like to order? Send the dish name and quantity, plus the size or add-on if the dish has them."
      : language === "de"
        ? "Was möchten Sie bestellen? Schreiben Sie den Gerichtnamen und die Menge, dazu Größe oder Extra, falls vorhanden."
        : "تحب تطلب إيه؟ اكتب اسم الصنف والكمية، ولو الصنف له حجم أو إضافة قولهم.";
  if (menuReply.includes(ask)) return menuReply;
  return `${menuReply}\n\n${ask}`;
}

function itemRequiresSize(item: Record<string, unknown> | null): boolean {
  if (!item) return false;
  if (optionRows(item.variantGroups).length > 0) return true;
  return item.requiresVariant === true || item.hasVariants === true;
}

function linesAddedThisTurn(
  added: ToolExecution[],
): Array<{ quantity: number; name: string; variantName: string; modifierNames: string[]; currency: string; lineTotal?: number; productId?: string }> {
  return added.flatMap((row) => {
    const lines = cartLinesFromAdd(row.output);
    if (lines.length === 0) return [];
    const productId = String(row.input?.productId ?? "").trim();
    const matched = (productId ? [...lines].reverse().find((line) => line.productId === productId) : null) ?? lines[lines.length - 1]!;
    const addedQuantity = typeof row.input?.quantity === "number" && row.input.quantity > 0 ? row.input.quantity : matched.quantity;
    const lineTotal = typeof matched.lineTotal === "number" && matched.quantity > 0
      ? (matched.lineTotal / matched.quantity) * addedQuantity
      : matched.lineTotal;
    return [{ ...matched, quantity: addedQuantity, lineTotal }];
  });
}

function formatRestaurantReplacementMissReply(
  language: RestaurantTurnUnderstanding["language"],
  requested: string,
  closestName: string | null,
): string {
  const wanted = requested.replace(/(?:^|\s)(?:فقط|بس|only)$/u, "").trim() || requested;
  if (language === "en") {
    return closestName
      ? `${wanted} is not on the published menu. The published dish is ${closestName}. The cart was not changed.`
      : `${wanted} is not on the published menu. The cart was not changed.`;
  }
  if (language === "de") {
    return closestName
      ? `${wanted} steht nicht auf der veröffentlichten Speisekarte. Das veröffentlichte Gericht ist ${closestName}. Der Warenkorb wurde nicht geändert.`
      : `${wanted} steht nicht auf der veröffentlichten Speisekarte. Der Warenkorb wurde nicht geändert.`;
  }
  return closestName
    ? `${wanted} مش موجود في المنيو المنشور. الموجود هو ${closestName}. السلة ما اتغيرتش.`
    : `${wanted} مش موجود في المنيو المنشور. السلة ما اتغيرتش.`;
}

async function replaceRestaurantCartDish(
  input: {
    tools: RuntimeToolPort | null | undefined;
    ctx: ServiceContext;
    conversationId: string;
    allowedToolKeys: readonly string[];
    toolExecutions: ToolExecution[];
  },
  latest: string,
): Promise<void> {
  if (!input.tools) return;
  if (!input.allowedToolKeys.includes("restaurant_cart_summary") || !input.allowedToolKeys.includes("restaurant_browse_menu")) return;
  if (!input.toolExecutions.some((row) => isFullMenuBrowse(row))) {
    await routeRestaurantTool({
      tools: input.tools,
      ctx: input.ctx,
      conversationId: input.conversationId,
      toolKey: "restaurant_browse_menu",
      toolInput: {},
      toolExecutions: input.toolExecutions,
    });
  }
  if (!lastSucceeded(input.toolExecutions, ["restaurant_cart_summary"])) {
    await routeRestaurantTool({
      tools: input.tools,
      ctx: input.ctx,
      conversationId: input.conversationId,
      toolKey: "restaurant_cart_summary",
      toolInput: {},
      toolExecutions: input.toolExecutions,
    });
  }
  const browse = lastMenuCatalog(input.toolExecutions);
  const menuItems = itemsOf(browse?.output);
  const summary = lastSucceeded(input.toolExecutions, ["restaurant_cart_summary"]);
  const cartLines = cartLinesFromAdd(summary?.output);
  const split = parseRestaurantCartReplacement(latest).find((candidate) => {
    const fromItems = matchPublishedMenuItemsFromCustomerText(candidate.from, menuItems);
    return cartLines.some((line) => fromItems.some((item) => item.productId === line.productId || item.name === line.name));
  });
  if (!split) return;
  const fromItems = matchPublishedMenuItemsFromCustomerText(split.from, menuItems);
  const fromItem = [...fromItems].sort((left, right) => right.name.length - left.name.length)[0];
  const current = cartLines.find((line) => fromItem && (fromItem.productId === line.productId || fromItem.name === line.name));
  const target = matchPublishedMenuItemsFromCustomerText(split.to, menuItems);
  if (!current?.itemId || target.length !== 1 || target[0]!.productId === current.productId) return;
  if (!input.allowedToolKeys.includes("restaurant_cart_remove_item") || !input.allowedToolKeys.includes("restaurant_cart_add_item")) return;
  const targetItem = menuItems.find((item) => item.productId === target[0]!.productId);
  if (targetItem?.requiresVariant || targetItem?.hasVariants) return;
  await routeRestaurantTool({
    tools: input.tools,
    ctx: input.ctx,
    conversationId: input.conversationId,
    toolKey: "restaurant_cart_remove_item",
    toolInput: { itemId: current.itemId },
    toolExecutions: input.toolExecutions,
  });
  const removed = input.toolExecutions.some(
    (row) => row.toolKey === "restaurant_cart_remove_item" && row.status !== "failed" && row.output?.success === true && String(row.input?.itemId ?? "") === current.itemId,
  );
  if (!removed) return;
  await routeRestaurantTool({
    tools: input.tools,
    ctx: input.ctx,
    conversationId: input.conversationId,
    toolKey: "restaurant_cart_add_item",
    toolInput: { productId: target[0]!.productId, quantity: current.quantity || 1 },
    toolExecutions: input.toolExecutions,
  });
}

function formatCartUpdatedReply(
  language: RestaurantTurnUnderstanding["language"],
  remaining: Array<{ quantity: number; name: string; variantName: string; modifierNames: string[]; currency: string; lineTotal?: number }>,
): string {
  const rows = remaining.map((line) => {
    const size = line.variantName.trim() ? ` (${line.variantName})` : "";
    const extras = line.modifierNames.length ? ` + ${line.modifierNames.join(" + ")}` : "";
    return `- ${line.quantity} × ${line.name}${size}${extras}`;
  });
  if (language === "en") {
    return remaining.length > 0
      ? ["Removed that item from the cart.", "The cart now has:", ...rows].join("\n")
      : "Removed that item. The cart is empty now.";
  }
  if (language === "de") {
    return remaining.length > 0
      ? ["Ich habe den Artikel aus dem Warenkorb entfernt.", "Im Warenkorb ist jetzt:", ...rows].join("\n")
      : "Ich habe den Artikel entfernt. Der Warenkorb ist jetzt leer.";
  }
  return remaining.length > 0
    ? ["شلت الصنف من السلة.", "السلة دلوقتي فيها:", ...rows].join("\n")
    : "شلت الصنف. السلة فاضية دلوقتي.";
}

function formatCartQuantityReply(
  language: RestaurantTurnUnderstanding["language"],
  remaining: Array<{ quantity: number; name: string; variantName: string; modifierNames: string[] }>,
  removedCount = 1,
): string {
  const rows = remaining.map((line) => {
    const size = line.variantName.trim() ? ` (${line.variantName})` : "";
    const extras = line.modifierNames.length ? ` + ${line.modifierNames.join(" + ")}` : "";
    return `- ${line.quantity} × ${line.name}${size}${extras}`;
  });
  if (language === "en") return [`Removed ${removedCount} from the cart.`, "The cart now has:", ...rows].join("\n");
  if (language === "de") return [`Ich habe ${removedCount} Stück aus dem Warenkorb entfernt.`, "Im Warenkorb ist jetzt:", ...rows].join("\n");
  return [removedCount === 1 ? "شلت واحدة من السلة." : `شلت ${removedCount} من السلة.`, "السلة دلوقتي فيها:", ...rows].join("\n");
}

function formatConfirmedOrderReply(language: "ar" | "en" | "de", output: Record<string, unknown>): string {
  const order = output.order && typeof output.order === "object" ? output.order as {
    orderNumber?: string;
    total?: number;
    currency?: string;
    paymentMethod?: string | null;
    paymentStatus?: string;
    subtotal?: number;
    deliveryFee?: number;
    taxAmount?: number;
    lines?: Array<{ quantity?: number; name?: string; variant?: string | null; addOns?: string[]; addOnDetails?: Array<{ name?: string; price?: number }>; lineTotal?: number }>;
  } : null;
  const summary = formatRestaurantCartSummaryReply({
    language,
    cartEmpty: !order,
    cart: order ? {
      currency: order.currency,
      total: order.total,
      subtotal: order.subtotal,
      deliveryFee: order.deliveryFee,
      taxAmount: order.taxAmount,
      lines: order.lines,
    } : null,
  });
  const checkoutUrl = typeof output.checkoutUrl === "string" ? output.checkoutUrl.trim() : "";
  const reference = order?.orderNumber ? order.orderNumber : "";
  const online = order?.paymentMethod === "online" || checkoutUrl.length > 0;
  if (language === "en") {
    return [
      reference ? `Order ${reference} is confirmed.` : "The order is confirmed.",
      summary,
      online ? "Payment is not complete yet." : "Payment is cash.",
      checkoutUrl ? `Pay here: ${checkoutUrl}` : "",
    ].filter(Boolean).join("\n");
  }
  if (language === "de") {
    return [
      reference ? `Bestellung ${reference} ist bestätigt.` : "Die Bestellung ist bestätigt.",
      summary,
      online ? "Die Zahlung ist noch nicht abgeschlossen." : "Zahlung bar.",
      checkoutUrl ? `Hier bezahlen: ${checkoutUrl}` : "",
    ].filter(Boolean).join("\n");
  }
  return [
    reference ? `الطلب ${reference} اتأكد.` : "الطلب اتأكد.",
    summary,
    online ? "الدفع لسه ما اكتملش." : "الدفع كاش.",
    checkoutUrl ? `ادفع من هنا: ${checkoutUrl}` : "",
  ].filter(Boolean).join("\n");
}

function kitchenFollowUpNote(
  language: "ar" | "en" | "de",
  toolExecutions: ToolExecution[],
): string {
  const context = [...toolExecutions].reverse().find((row) => row.output?.lastOrder && typeof row.output.lastOrder === "object");
  const lastOrder = context?.output?.lastOrder && typeof context.output.lastOrder === "object"
    ? context.output.lastOrder as { kitchenStatus?: string | null; orderNumber?: string }
    : null;
  if (!lastOrder) return "";
  const kitchen = String(lastOrder.kitchenStatus ?? "");
  const leftKitchen = kitchen === "ready" || kitchen === "served" || kitchen === "out_for_delivery" || kitchen === "completed";
  const reference = lastOrder.orderNumber ? ` ${lastOrder.orderNumber}` : "";
  if (leftKitchen) {
    if (language === "en") return `Order${reference} has already left the kitchen. These items will be a new order.`;
    if (language === "de") return `Bestellung${reference} hat die Küche bereits verlassen. Diese Artikel werden eine neue Bestellung.`;
    return `الطلب${reference} خرج من المطبخ. الأصناف دي هتبقى أوردر جديد.`;
  }
  if (language === "en") return `The confirmed order${reference} cannot be edited. These items start a separate cart.`;
  if (language === "de") return `Die bestätigte Bestellung${reference} kann nicht geändert werden. Diese Artikel starten einen eigenen Warenkorb.`;
  return `الطلب المؤكد${reference} مش بيتعدل. الأصناف دي في سلة منفصلة.`;
}

function formatCartMissingReply(language: RestaurantTurnUnderstanding["language"]): string {
  if (language === "en") return "I could not find that item in the cart. Tell me the dish name or size to remove.";
  if (language === "de") return "Ich konnte diesen Artikel nicht im Warenkorb finden. Schreiben Sie den Gerichtnamen oder die Größe.";
  return "ملقيتش الصنف ده في السلة. اكتب اسم الصنف أو الحجم اللي عايز تشيله.";
}

function cartLinesMatchingRemoval<T extends { itemId: string; name: string; variantName: string }>(
  lines: T[],
  latest: string,
  understanding: RestaurantTurnUnderstanding,
): T[] {
  const namedIds = new Set(
    matchPublishedMenuItemsFromCustomerText(
      latest,
      lines.map((line) => ({ productId: line.itemId, name: line.name })),
    ).map((item) => item.productId),
  );
  const haystack = foldRestaurantSpeech(latest);
  return lines.filter((line) => {
    const name = foldRestaurantSpeech(line.name);
    const nameHit = namedIds.has(line.itemId) || Boolean(name && haystack.includes(name));
    const sizeHit = Boolean(understanding.size && namesShareSize(line.variantName, understanding.size));
    if (understanding.size && namedIds.size > 0) return nameHit && sizeHit;
    if (understanding.size) return sizeHit || nameHit;
    return nameHit;
  });
}

function requestedRemovalQuantity(text: string): number | null {
  const folded = foldRestaurantSpeech(text);
  if (/(?:كله|كلها|الصنف كله|all|alles)/iu.test(folded) && !/(?:واحده|واحدة|واحد)/u.test(folded)) return null;
  const spoken = parseRestaurantSpokenOrder(text)[0]?.quantity;
  if (typeof spoken === "number" && spoken > 0 && /(?:شيل|امسح|احذف|remove|entferne)/iu.test(folded)) return spoken;
  if (/(?:^|\s)(?:واحده|واحدة|واحد|one|eins|eine)(?:\s|$)/u.test(folded) || /(?:^|\s)1(?:\s|$)/u.test(folded)) return 1;
  return typeof spoken === "number" && spoken > 0 ? spoken : null;
}

function namesShareSize(left: string, right: string | null): boolean {
  if (!right) return false;
  return resolveRestaurantOptionId([{ id: "size", name: left }], right, "size") === "size"
    || foldRestaurantSpeech(left) === foldRestaurantSpeech(right);
}

function cartLinesFromAdd(
  output: Record<string, unknown> | null | undefined,
): Array<{ quantity: number; name: string; variantName: string; modifierNames: string[]; addOnDetails?: Array<{ name?: string; price?: number }>; currency: string; lineTotal?: number; productId?: string; itemId?: string; modifierIds?: string[] }> {
  const cart = output?.cart && typeof output.cart === "object" ? output.cart as Record<string, unknown> : output;
  const lines = Array.isArray(cart?.lines) ? cart.lines : [];
  const currency = String(cart?.currency ?? output?.currency ?? "");
  return lines.flatMap((line) => {
    if (!line || typeof line !== "object") return [];
    const row = line as { quantity?: unknown; name?: unknown; variant?: unknown; addOns?: unknown; addOnDetails?: unknown; lineTotal?: unknown; productId?: unknown; itemId?: unknown; modifierIds?: unknown };
    const name = String(row.name ?? "").trim();
    if (!name) return [];
    return [{
      quantity: typeof row.quantity === "number" && row.quantity > 0 ? row.quantity : 1,
      name,
      variantName: String(row.variant ?? "").trim(),
      modifierNames: Array.isArray(row.addOns) ? row.addOns.map((value) => String(value ?? "").trim()).filter(Boolean) : [],
      addOnDetails: Array.isArray(row.addOnDetails)
        ? row.addOnDetails.flatMap((value) => {
            if (!value || typeof value !== "object") return [];
            const addon = value as { name?: unknown; price?: unknown };
            const name = String(addon.name ?? "").trim();
            if (!name) return [];
            return [{ name, price: typeof addon.price === "number" ? addon.price : undefined }];
          })
        : undefined,
      currency,
      lineTotal: typeof row.lineTotal === "number" ? row.lineTotal : undefined,
      productId: String(row.productId ?? "").trim() || undefined,
      itemId: String(row.itemId ?? "").trim() || undefined,
      modifierIds: Array.isArray(row.modifierIds) ? row.modifierIds.map((value) => String(value ?? "").trim()).filter(Boolean) : [],
    }];
  });
}

function withMissingSizeAsk(
  itemReply: string,
  latest: string,
  understanding: RestaurantTurnUnderstanding,
  item: Record<string, unknown> | null,
): string {
  if (!itemRequiresSize(item)) return itemReply;
  const parsed = parseRestaurantSpokenOrder(latest);
  const missingSize = understanding.missing.includes("size") || parsed.some((line) => !line.variantName);
  if (!missingSize || understanding.intent === "size" && understanding.size) return itemReply;
  const language = understanding.language;
  const quantity = understanding.quantity ?? parsed[0]?.quantity ?? 1;
  const addons = understanding.addons.length > 0 ? understanding.addons : parsed[0]?.modifierNames ?? [];
  if (language === "en") {
    return `${itemReply}\nRequested quantity: ${quantity}.${addons.length ? ` Requested add-ons: ${addons.join(", ")}.` : ""} Which size should I add?`;
  }
  if (language === "de") {
    return `${itemReply}\nGewünschte Menge: ${quantity}.${addons.length ? ` Gewünschte Extras: ${addons.join(", ")}.` : ""} Welche Größe soll ich hinzufügen?`;
  }
  return `${itemReply}\nالكمية المطلوبة: ${quantity}.${addons.length ? ` الإضافات المطلوبة: ${addons.join("، ")}.` : ""} اختار الحجم عشان أضيف الصنف.`;
}

function optionRows(value: unknown): Array<{ id: string; name: string }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((group) => {
    if (!group || typeof group !== "object") return [];
    const options = (group as { options?: unknown }).options;
    if (!Array.isArray(options)) return [];
    return options.flatMap((option) => {
      if (!option || typeof option !== "object") return [];
      const row = option as { id?: unknown; name?: unknown };
      const id = String(row.id ?? "").trim();
      const name = String(row.name ?? "").trim();
      return id && name ? [{ id, name }] : [];
    });
  });
}

export async function ensureRestaurantSpokenCartAdds(input: {
  tools: RuntimeToolPort | null | undefined;
  ctx: ServiceContext;
  conversationId: string;
  allowedToolKeys: readonly string[];
  toolsOffered: readonly unknown[] | null | undefined;
  messages: RuntimeGatewayChatRequest["messages"];
  toolExecutions: ToolExecution[];
  understanding?: RestaurantTurnUnderstanding | null;
}): Promise<void> {
  if (!input.tools) return;
  if (!restaurantRuntimeContextAvailable({
    allowedToolKeys: input.allowedToolKeys,
    tools: input.toolsOffered,
    messages: input.messages,
  })) {
    return;
  }
  const latest = latestUserText(input.messages);
  const understanding = understandingFor(input.messages, input.understanding);
  if (understanding.intent === "cart_inspect" || looksLikeRestaurantCartQuestion(latest)) return;
  if (parseRestaurantCartReplacement(latest).length > 0) return;
  if (understanding.intent !== "dish" && understanding.intent !== "size") return;
  if (!input.allowedToolKeys.includes("restaurant_cart_add_item")) return;

  await ensureRestaurantMenuToolResults(input);
  const browse = lastMenuCatalog(input.toolExecutions);
  const matchedItems = matchPublishedMenuItemsFromCustomerText(latest, itemsOf(browse?.output));
  const rememberedId = readRestaurantMenuItem(input.conversationId);
  const previousAssistant = [...input.messages].reverse().find((message) => message.role === "assistant")?.content ?? "";
  const sizeAnswer = parseRestaurantSpokenOrder(latest).some((line) => Boolean(line.variantName));
  const recoverActiveDish = (understanding.intent === "size" || (understanding.intent === "dish" && sizeAnswer)) && matchedItems.length === 0;
  const rememberedFromReply = recoverActiveDish
    ? matchPublishedMenuItemFromCustomerText(String(previousAssistant), itemsOf(browse?.output))
    : null;
  const targets = matchedItems.length > 0
    ? matchedItems
    : recoverActiveDish && (rememberedId || rememberedFromReply)
      ? [{ productId: rememberedId ?? rememberedFromReply!.productId, name: rememberedFromReply?.name ?? "" }]
      : [];
  if (targets.length === 0) return;

  const spoken = parseRestaurantSpokenOrder(latest);
  const previousCustomer = String(
    [...input.messages].reverse().filter((message) => message.role === "user")[1]?.content ?? "",
  );
  const previousModifiers = parseRestaurantSpokenOrder(previousCustomer).flatMap((line) => line.modifierNames);
  const lines = (spoken.length > 0
    ? spoken
    : [{
        quantity: understanding.quantity ?? 1,
        variantName: understanding.size ?? "",
        modifierNames: understanding.addons,
      }]).map((line) => ({
        ...line,
        modifierNames: line.modifierNames.length > 0
          ? line.modifierNames
          : understanding.intent === "size"
            ? previousModifiers
            : line.modifierNames,
      }));

  for (const target of targets) {
    const itemExecution = [...input.toolExecutions].reverse().find((row) => {
      const item = row.output?.item;
      return row.toolKey === "restaurant_get_menu_item" && row.status !== "failed" && item && typeof item === "object" && String((item as { productId?: unknown }).productId ?? "") === target.productId;
    }) ?? null;
    const item = itemExecution?.output?.item && typeof itemExecution.output.item === "object"
      ? itemExecution.output.item as Record<string, unknown>
      : null;
    const productId = String(item?.productId ?? target.productId).trim();
    if (!item || !productId) continue;
    const sizes = optionRows(item.variantGroups);
    const addons = optionRows(item.addOnGroups);
    const needsSize = sizes.length > 0 || item.requiresVariant === true || item.hasVariants === true;
    const addedThisTurn = linesAddedThisTurn(
      input.toolExecutions.filter((row) => row.toolKey === "restaurant_cart_add_item" && row.status !== "failed" && row.output?.success === true),
    );
    for (const line of lines) {
      const variantId = needsSize
        ? line.variantName
          ? resolveRestaurantOptionId(sizes, line.variantName, "size")
          : understanding.size
            ? resolveRestaurantOptionId(sizes, understanding.size, "size")
            : sizes.length === 1
              ? sizes[0]!.id
              : null
        : null;
      if (needsSize && !variantId) continue;
      const variantName = sizes.find((option) => option.id === variantId)?.name ?? line.variantName;
      const alreadyAdded = addedThisTurn.find((added) =>
        added.name === String(item.name ?? "")
        && (!needsSize || (namesShareSize(added.variantName, variantName || null) && Boolean(variantName))),
      );
      if (alreadyAdded) {
        if (alreadyAdded.quantity < line.quantity && input.allowedToolKeys.includes("restaurant_cart_update_item")) {
          const cart = lastSucceeded(input.toolExecutions, ["restaurant_cart_add_item", "restaurant_cart_summary", "restaurant_cart_update_item"]);
          const cartLines = cart?.output?.cart && typeof cart.output.cart === "object" ? (cart.output.cart as { lines?: unknown }).lines : null;
          const match = Array.isArray(cartLines)
            ? [...cartLines].reverse().find((row) => {
                if (!row || typeof row !== "object") return false;
                const current = row as { name?: unknown; variant?: unknown; itemId?: unknown };
                return String(current.name ?? "") === String(item.name ?? "")
                  && (!needsSize || namesShareSize(String(current.variant ?? ""), variantName || null));
              })
            : null;
          const itemId = match && typeof match === "object" ? String((match as { itemId?: unknown }).itemId ?? "").trim() : "";
          if (itemId) {
            await routeRestaurantTool({
              tools: input.tools,
              ctx: input.ctx,
              conversationId: input.conversationId,
              toolKey: "restaurant_cart_update_item",
              toolInput: { itemId, quantity: line.quantity },
              toolExecutions: input.toolExecutions,
            });
            alreadyAdded.quantity = line.quantity;
          }
        }
        continue;
      }
      const modifierIds = line.modifierNames
        .map((name) => resolveRestaurantOptionId(addons, name, "addon"))
        .filter((id): id is string => Boolean(id));
      if (addons.length > 0 && modifierIds.length !== line.modifierNames.length) continue;
      await routeRestaurantTool({
        tools: input.tools,
        ctx: input.ctx,
        conversationId: input.conversationId,
        toolKey: "restaurant_cart_add_item",
        toolInput: {
          productId,
          quantity: line.quantity,
          ...(variantId ? { variantId } : {}),
          modifierIds,
        },
        toolExecutions: input.toolExecutions,
      });
      addedThisTurn.push({
        quantity: line.quantity,
        name: String(item.name ?? ""),
        variantName,
        modifierNames: line.modifierNames,
        currency: "",
      });
    }
  }
}

type CartReconcileLine = {
  itemId: string;
  productId: string;
  name: string;
  quantity: number;
  variantName: string;
  variantId: string;
  modifierIds: string[];
  modifierNames: string[];
};

function cartReconcileLines(output: Record<string, unknown> | null | undefined): CartReconcileLine[] {
  const cart = output?.cart && typeof output.cart === "object" ? output.cart as { lines?: unknown } : null;
  const lines = Array.isArray(cart?.lines) ? cart.lines : [];
  return lines.flatMap((line) => {
    if (!line || typeof line !== "object") return [];
    const row = line as { itemId?: unknown; productId?: unknown; name?: unknown; quantity?: unknown; variant?: unknown; variantId?: unknown; modifierIds?: unknown; addOns?: unknown };
    const itemId = String(row.itemId ?? "").trim();
    const name = String(row.name ?? "").trim();
    if (!itemId || !name) return [];
    return [{
      itemId,
      productId: String(row.productId ?? "").trim(),
      name,
      quantity: typeof row.quantity === "number" && row.quantity > 0 ? row.quantity : 1,
      variantName: String(row.variant ?? "").trim(),
      variantId: String(row.variantId ?? "").trim(),
      modifierIds: Array.isArray(row.modifierIds) ? row.modifierIds.map((value) => String(value ?? "").trim()).filter(Boolean) : [],
      modifierNames: Array.isArray(row.addOns) ? row.addOns.map((value) => String(value ?? "").trim()).filter(Boolean) : [],
    }];
  });
}

function lineHasModifier(line: CartReconcileLine, modifierId: string, modifierName: string): boolean {
  if (line.modifierIds.includes(modifierId)) return true;
  return line.modifierNames.some((name) => resolveRestaurantOptionId([{ id: modifierId, name }], name, "addon") === modifierId || foldRestaurantSpeech(name) === foldRestaurantSpeech(modifierName));
}

export async function ensureRestaurantCartInspect(input: {
  tools: RuntimeToolPort | null | undefined;
  ctx: ServiceContext;
  conversationId: string;
  allowedToolKeys: readonly string[];
  toolsOffered: readonly unknown[] | null | undefined;
  messages: RuntimeGatewayChatRequest["messages"];
  toolExecutions: ToolExecution[];
  understanding?: RestaurantTurnUnderstanding | null;
}): Promise<void> {
  if (!input.tools) return;
  if (!restaurantRuntimeContextAvailable({
    allowedToolKeys: input.allowedToolKeys,
    tools: input.toolsOffered,
    messages: input.messages,
  })) {
    return;
  }
  const latest = latestUserText(input.messages);
  const understanding = understandingFor(input.messages, input.understanding);
  if (understanding.intent !== "cart_inspect" && !looksLikeRestaurantCartQuestion(latest)) return;
  if (!input.allowedToolKeys.includes("restaurant_cart_summary")) return;
  if (lastSucceeded(input.toolExecutions, ["restaurant_cart_summary"])) return;
  await routeRestaurantTool({
    tools: input.tools,
    ctx: input.ctx,
    conversationId: input.conversationId,
    toolKey: "restaurant_cart_summary",
    toolInput: {},
    toolExecutions: input.toolExecutions,
  });
}

export async function ensureRestaurantModifierReconcile(input: {
  tools: RuntimeToolPort | null | undefined;
  ctx: ServiceContext;
  conversationId: string;
  allowedToolKeys: readonly string[];
  toolsOffered: readonly unknown[] | null | undefined;
  messages: RuntimeGatewayChatRequest["messages"];
  toolExecutions: ToolExecution[];
  understanding?: RestaurantTurnUnderstanding | null;
}): Promise<void> {
  if (!input.tools) return;
  if (!restaurantRuntimeContextAvailable({
    allowedToolKeys: input.allowedToolKeys,
    tools: input.toolsOffered,
    messages: input.messages,
  })) {
    return;
  }
  const latest = latestUserText(input.messages);
  const understanding = understandingFor(input.messages, input.understanding);
  if (understanding.intent === "cart_inspect" || understanding.intent === "cart_update") return;
  const spokenAddons = parseRestaurantSpokenAddons(latest).filter((addon) => addon.quantity != null);
  if (spokenAddons.length === 0) return;
  if (/(?:^|\s)(?:ضيف|عايز|عاوز|هات|add|hinzufügen)(?:\s|$)/iu.test(latest)) return;
  if (!input.allowedToolKeys.includes("restaurant_cart_summary") || !input.allowedToolKeys.includes("restaurant_cart_update_item")) return;

  await ensureRestaurantMenuToolResults(input);
  if (!lastSucceeded(input.toolExecutions, ["restaurant_cart_summary", "restaurant_cart_add_item", "restaurant_cart_update_item"])) {
    await routeRestaurantTool({
      tools: input.tools,
      ctx: input.ctx,
      conversationId: input.conversationId,
      toolKey: "restaurant_cart_summary",
      toolInput: {},
      toolExecutions: input.toolExecutions,
    });
  }
  const cartExecution = lastSucceeded(input.toolExecutions, ["restaurant_cart_update_item", "restaurant_cart_add_item", "restaurant_cart_summary"]);
  let lines = cartReconcileLines(cartExecution?.output);
  if (lines.length === 0) return;

  const browse = lastMenuCatalog(input.toolExecutions);
  const matchedItems = matchPublishedMenuItemsFromCustomerText(latest, itemsOf(browse?.output));
  const rememberedId = readRestaurantMenuItem(input.conversationId);
  const previousText = input.messages.map((message) => String(message.content ?? "")).join("\n");
  const rememberedFromHistory = matchPublishedMenuItemFromCustomerText(previousText, itemsOf(browse?.output));
  const targetId = matchedItems[0]?.productId ?? rememberedId ?? rememberedFromHistory?.productId ?? null;
  const targetName = matchedItems[0]?.name ?? itemsOf(browse?.output).find((item) => item.productId === targetId)?.name ?? "";
  if (targetId && input.allowedToolKeys.includes("restaurant_get_menu_item")) {
    const already = input.toolExecutions.some((row) => row.toolKey === "restaurant_get_menu_item" && row.status !== "failed" && String((row.output?.item as { productId?: unknown } | undefined)?.productId ?? "") === targetId);
    if (!already) {
      await routeRestaurantTool({
        tools: input.tools,
        ctx: input.ctx,
        conversationId: input.conversationId,
        toolKey: "restaurant_get_menu_item",
        toolInput: { productId: targetId },
        toolExecutions: input.toolExecutions,
      });
    }
  }
  const eligible = lines.filter((line) => {
    if (targetId && line.productId) return line.productId === targetId;
    if (targetName) return foldRestaurantSpeech(line.name) === foldRestaurantSpeech(targetName);
    return true;
  });
  if (eligible.length === 0) return;

  const itemExecution = [...input.toolExecutions].reverse().find((row) => {
    const item = row.output?.item;
    return row.toolKey === "restaurant_get_menu_item" && item && typeof item === "object" && (!targetId || String((item as { productId?: unknown }).productId ?? "") === targetId);
  });
  const item = itemExecution?.output?.item && typeof itemExecution.output.item === "object"
    ? itemExecution.output.item as Record<string, unknown>
    : null;
  const addonOptions = optionRows(item?.addOnGroups);
  if (addonOptions.length === 0) return;

  const spokenSizes = parseRestaurantSpokenOrder(latest).map((line) => line.variantName).filter(Boolean);
  for (const spoken of spokenAddons) {
    const modifierId = resolveRestaurantOptionId(addonOptions, spoken.name, "addon");
    const modifierName = addonOptions.find((option) => option.id === modifierId)?.name ?? spoken.name;
    if (!modifierId || spoken.quantity == null) continue;
    const ranked = [...eligible].sort((left, right) => {
      const leftSpoken = spokenSizes.some((size) => namesShareSize(left.variantName, size)) ? 0 : 1;
      const rightSpoken = spokenSizes.some((size) => namesShareSize(right.variantName, size)) ? 0 : 1;
      if (leftSpoken !== rightSpoken) return leftSpoken - rightSpoken;
      const leftHas = lineHasModifier(left, modifierId, modifierName) ? 0 : 1;
      const rightHas = lineHasModifier(right, modifierId, modifierName) ? 0 : 1;
      return leftHas - rightHas;
    });
    let remaining = spoken.quantity;
    for (const line of ranked) {
      const currentModifierIds = line.modifierIds.length > 0
        ? line.modifierIds
        : line.modifierNames.map((name) => resolveRestaurantOptionId(addonOptions, name, "addon")).filter((id): id is string => Boolean(id));
      const wants = remaining > 0 ? Math.min(line.quantity, remaining) : 0;
      remaining -= wants;
      const hasModifier = lineHasModifier(line, modifierId, modifierName);
      if (wants === line.quantity && hasModifier) continue;
      if (wants === 0 && !hasModifier) continue;
      if (wants === line.quantity && !hasModifier) {
        await routeRestaurantTool({
          tools: input.tools,
          ctx: input.ctx,
          conversationId: input.conversationId,
          toolKey: "restaurant_cart_update_item",
          toolInput: { itemId: line.itemId, modifierIds: [...new Set([...currentModifierIds, modifierId])] },
          toolExecutions: input.toolExecutions,
        });
        continue;
      }
      if (wants === 0 && hasModifier) {
        await routeRestaurantTool({
          tools: input.tools,
          ctx: input.ctx,
          conversationId: input.conversationId,
          toolKey: "restaurant_cart_update_item",
          toolInput: { itemId: line.itemId, modifierIds: currentModifierIds.filter((id) => id !== modifierId) },
          toolExecutions: input.toolExecutions,
        });
        continue;
      }
      if (wants > 0 && wants < line.quantity && input.allowedToolKeys.includes("restaurant_cart_add_item") && line.productId) {
        await routeRestaurantTool({
          tools: input.tools,
          ctx: input.ctx,
          conversationId: input.conversationId,
          toolKey: "restaurant_cart_update_item",
          toolInput: {
            itemId: line.itemId,
            quantity: wants,
            modifierIds: [...new Set([...currentModifierIds, modifierId])],
          },
          toolExecutions: input.toolExecutions,
        });
        await routeRestaurantTool({
          tools: input.tools,
          ctx: input.ctx,
          conversationId: input.conversationId,
          toolKey: "restaurant_cart_add_item",
          toolInput: {
            productId: line.productId,
            quantity: line.quantity - wants,
            ...(line.variantId ? { variantId: line.variantId } : {}),
            modifierIds: currentModifierIds.filter((id) => id !== modifierId),
          },
          toolExecutions: input.toolExecutions,
        });
      }
    }
    const refreshed = lastSucceeded(input.toolExecutions, ["restaurant_cart_update_item", "restaurant_cart_add_item", "restaurant_cart_summary"]);
    lines = cartReconcileLines(refreshed?.output);
  }
}

export async function ensureRestaurantCartUpdates(input: {
  tools: RuntimeToolPort | null | undefined;
  ctx: ServiceContext;
  conversationId: string;
  allowedToolKeys: readonly string[];
  toolsOffered: readonly unknown[] | null | undefined;
  messages: RuntimeGatewayChatRequest["messages"];
  toolExecutions: ToolExecution[];
  understanding?: RestaurantTurnUnderstanding | null;
}): Promise<void> {
  if (!input.tools) return;
  if (!restaurantRuntimeContextAvailable({
    allowedToolKeys: input.allowedToolKeys,
    tools: input.toolsOffered,
    messages: input.messages,
  })) {
    return;
  }
  const latest = latestUserText(input.messages);
  const understanding = understandingFor(input.messages, input.understanding);
  if (understanding.intent !== "cart_update") return;
  if (parseRestaurantCartReplacement(latest).length > 0) {
    await replaceRestaurantCartDish(input, latest);
    return;
  }
  if (!input.allowedToolKeys.includes("restaurant_cart_summary")) return;
  if (!input.allowedToolKeys.includes("restaurant_cart_remove_item") && !input.allowedToolKeys.includes("restaurant_cart_update_item")) return;

  if (!lastSucceeded(input.toolExecutions, ["restaurant_cart_summary"])) {
    await routeRestaurantTool({
      tools: input.tools,
      ctx: input.ctx,
      conversationId: input.conversationId,
      toolKey: "restaurant_cart_summary",
      toolInput: {},
      toolExecutions: input.toolExecutions,
    });
  }
  const summary = lastSucceeded(input.toolExecutions, ["restaurant_cart_summary"]);
  const cart = summary?.output?.cart && typeof summary.output.cart === "object" ? summary.output.cart as { lines?: unknown } : null;
  const lines = Array.isArray(cart?.lines) ? cart.lines : [];
  const removeCount = requestedRemovalQuantity(latest);
  const cartLines = lines.flatMap((line) => {
    if (!line || typeof line !== "object") return [];
    const row = line as { itemId?: unknown; productId?: unknown; name?: unknown; variant?: unknown; quantity?: unknown };
    const itemId = String(row.itemId ?? "").trim();
    const name = String(row.name ?? "").trim();
    const variantName = String(row.variant ?? "").trim();
    const quantity = typeof row.quantity === "number" && row.quantity > 0 ? row.quantity : 1;
    if (!itemId || !name) return [];
    return [{ itemId, productId: String(row.productId ?? "").trim(), name, variantName, quantity }];
  });
  if (/(?:امسح السلة|فضي السلة|امسح الكارت|clear (?:the )?cart|warenkorb leeren)/iu.test(latest)) {
    if (!input.allowedToolKeys.includes("restaurant_cart_remove_item")) return;
    for (const line of cartLines) {
      await routeRestaurantTool({
        tools: input.tools,
        ctx: input.ctx,
        conversationId: input.conversationId,
        toolKey: "restaurant_cart_remove_item",
        toolInput: { itemId: line.itemId },
        toolExecutions: input.toolExecutions,
      });
    }
    return;
  }
  const matches = cartLinesMatchingRemoval(cartLines, latest, understanding);
  if (matches.length > 1) return;
  if (matches.length === 0) {
    const addonNames = parseRestaurantSpokenAddons(latest).map((addon) => foldRestaurantSpeech(addon.name));
    const removingAddon = addonNames.length > 0 && /(?:شيل|امسح|احذف|remove|entferne)/iu.test(latest);
    if (removingAddon && input.allowedToolKeys.includes("restaurant_cart_update_item")) {
      const detailed = lines.flatMap((line) => {
        if (!line || typeof line !== "object") return [];
        const row = line as { itemId?: unknown; addOns?: unknown; modifierIds?: unknown };
        const itemId = String(row.itemId ?? "").trim();
        const addOns = Array.isArray(row.addOns) ? row.addOns.map((value) => foldRestaurantSpeech(String(value ?? ""))) : [];
        const modifierIds = Array.isArray(row.modifierIds) ? row.modifierIds.map((value) => String(value ?? "").trim()).filter(Boolean) : [];
        if (!itemId) return [];
        return [{ itemId, addOns, modifierIds }];
      });
      const hits = detailed.filter((line) => addonNames.some((addon) => line.addOns.some((name) => name.includes(addon) || addon.includes(name))));
      if (hits.length === 1) {
        const target = hits[0]!;
        const nextIds = target.modifierIds.filter((id, index) => {
          const name = target.addOns[index] ?? "";
          return !addonNames.some((addon) => name.includes(addon) || addon.includes(name));
        });
        await routeRestaurantTool({
          tools: input.tools,
          ctx: input.ctx,
          conversationId: input.conversationId,
          toolKey: "restaurant_cart_update_item",
          toolInput: { itemId: target.itemId, modifierIds: nextIds },
          toolExecutions: input.toolExecutions,
        });
      }
      return;
    }
  }
  if (matches.length === 0 && removeCount != null && input.allowedToolKeys.includes("restaurant_cart_add_item")) {
    const previous = [...input.messages].reverse().find((message) => message.role === "assistant");
    const previousText = String(previous?.content ?? "");
    const previousLines = previousText.split("\n").flatMap((row, index) => {
      const match = row.match(/(\d+)\s*×\s*(.+)$/u);
      if (!match) return [];
      const name = match[2]!.replace(/\s+—.*$/u, "").replace(/\s+\(.*$/u, "").trim();
      if (!name) return [];
      return [{ itemId: `previous-${index}`, name, variantName: "", quantity: Number(match[1]) }];
    });
    const named = cartLinesMatchingRemoval(previousLines, latest, understanding);
    const target = named[0];
    if (target && target.quantity > removeCount) {
      if (!lastSucceeded(input.toolExecutions, ["restaurant_browse_menu"])) {
        await routeRestaurantTool({
          tools: input.tools,
          ctx: input.ctx,
          conversationId: input.conversationId,
          toolKey: "restaurant_browse_menu",
          toolInput: {},
          toolExecutions: input.toolExecutions,
        });
      }
      const browse = lastMenuCatalog(input.toolExecutions);
      const product = matchPublishedMenuItemsFromCustomerText(target.name, itemsOf(browse?.output))[0]
        ?? matchPublishedMenuItemsFromCustomerText(latest, itemsOf(browse?.output))[0];
      if (product) {
        await routeRestaurantTool({
          tools: input.tools,
          ctx: input.ctx,
          conversationId: input.conversationId,
          toolKey: "restaurant_cart_add_item",
          toolInput: { productId: product.productId, quantity: target.quantity - removeCount },
          toolExecutions: input.toolExecutions,
        });
      }
    }
    return;
  }
  for (const match of matches) {
    const nextQuantity = removeCount != null ? match.quantity - removeCount : 0;
    if (nextQuantity > 0 && input.allowedToolKeys.includes("restaurant_cart_update_item")) {
      await routeRestaurantTool({
        tools: input.tools,
        ctx: input.ctx,
        conversationId: input.conversationId,
        toolKey: "restaurant_cart_update_item",
        toolInput: { itemId: match.itemId, quantity: nextQuantity },
        toolExecutions: input.toolExecutions,
      });
      continue;
    }
    if (!input.allowedToolKeys.includes("restaurant_cart_remove_item")) continue;
    const alreadyRemoved = input.toolExecutions.some(
      (row) => row.toolKey === "restaurant_cart_remove_item" && row.status !== "failed" && row.output?.success === true && String(row.input?.itemId ?? "") === match.itemId,
    );
    if (alreadyRemoved) continue;
    await routeRestaurantTool({
      tools: input.tools,
      ctx: input.ctx,
      conversationId: input.conversationId,
      toolKey: "restaurant_cart_remove_item",
      toolInput: { itemId: match.itemId },
      toolExecutions: input.toolExecutions,
    });
  }
}

function recentUserTexts(messages: RuntimeGatewayChatRequest["messages"]): string[] {
  return messages.filter((message) => message.role === "user").map((message) => String(message.content ?? "").trim()).filter(Boolean);
}

function deliveryCollectionActive(messages: RuntimeGatewayChatRequest["messages"], understanding: RestaurantTurnUnderstanding): boolean {
  if (understanding.intent === "fulfillment" && understanding.fulfillment === "delivery") return true;
  if (understanding.intent === "location" || looksLikeRestaurantLocationPin(latestUserText(messages) ?? "")) return true;
  const recent = recentUserTexts(messages).slice(-6);
  if (recent.some((text) => /(?:توصيل|دليفري|delivery|lieferung)/iu.test(text))) return true;
  const recentAssistant = messages
    .filter((message) => message.role === "assistant")
    .slice(-4)
    .map((message) => String(message.content ?? ""));
  return recentAssistant.some((text) => /للتوصيل محتاج|For delivery I need|Für die Lieferung|أكد اللوكيشن|confirm this location|bestätigen Sie ihn/iu.test(text));
}

function westernDigits(text: string): string {
  return text
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 1632))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 1776));
}

function looksLikeCheckoutPhrase(text: string): boolean {
  const intent = understandRestaurantTurn(text).intent;
  return intent === "order_start" || intent === "fulfillment" || intent === "payment" || intent === "menu" || intent === "cart_inspect";
}

function parseDeliveryDetails(text: string): { name: string | null; phone: string | null; address: string | null; building: string | null; floor: string | null; confirmsPhone: boolean } {
  const normalized = westernDigits(text);
  const phoneMatch = looksLikeRestaurantLocationPin(normalized)
    ? null
    : normalized.match(/\+?\d{10,15}/) ?? normalized.match(/\+?\d(?:[ -]\d){9,14}/);
  const building = normalized.match(/(?:ال)?(?:عمارة|عماره|building)\s*[:\-]?\s*([^\s،,]+)/iu)?.[1] ?? null;
  const floor = normalized.match(/(?:ال)?(?:دور|floor)\s*[:\-]?\s*([^\n،,]+)/iu)?.[1]?.trim() ?? null;
  const confirmsPhone = /(?:نفس الرقم|الرقم ده|اه الرقم|أيوه الرقم|ايوه الرقم|تمام الرقم|yes|confirm)/iu.test(normalized)
    || (/^(?:اه|أيوه|ايوه|تمام|ماشي|yes|ok|confirm)(?:\s|$|[!.,،?؟])/iu.test(normalized.trim()) && !/(?:توصيل|دليفري|delivery|lieferung)/iu.test(normalized));
  const addressLine = normalized
    .split(/\n+/)
    .map((line) => line.trim())
    .find((line) => /(?:شارع|عنوان|منطقة|مدينه|مدينة|حي|(?:^|\s)ش\s|street|address)/iu.test(line));
  const address = addressLine
    ?? (/(?:شارع|عنوان|منطقة|مدينه|مدينة|حي|street|address)/iu.test(normalized) ? normalized.trim() : null);
  const firstLine = normalized.split(/\n+/).map((line) => line.trim()).find(Boolean) ?? "";
  const leading = (firstLine && !looksLikeRestaurantDeliveryContact(firstLine) ? firstLine : normalized)
    .split(/(?:\+?\d[\d\s-]{8,}\d|شارع|عنوان|عمارة|عماره|الدور|building|floor|street|address|نفس الرقم)/iu)[0]
    ?.replace(/(?:اسمي|انا|أنا|اسم)\s*/giu, " ")
    .replace(/\s+/g, " ")
    .trim() ?? "";
  const nameCandidate = (!address && !building && !floor && !phoneMatch ? firstLine || normalized : leading)
    .replace(/(?:اسمي|انا|أنا|اسم)\s*/giu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const nameWords = nameCandidate.split(" ").filter(Boolean);
  const name = !looksLikeCheckoutPhrase(nameCandidate)
    && nameWords.length >= 1
    && nameWords.length <= 4
    && nameCandidate.length <= 80
    && !/\d/.test(nameCandidate)
    && !/(?:توصيل|لوكيشن|كاش|اونلاين|فيزا|اه|أيوه|ايوه|تمام|ماشي|نفس الرقم)/iu.test(nameCandidate)
    ? nameCandidate
    : null;
  return {
    name,
    phone: phoneMatch?.[0]?.replace(/[\s-]+/g, "") ?? null,
    address,
    building,
    floor,
    confirmsPhone,
  };
}

function mergeDeliveryDetails(messages: RuntimeGatewayChatRequest["messages"]): {
  name: string | null;
  phone: string | null;
  address: string | null;
  building: string | null;
  floor: string | null;
  confirmsPhone: boolean;
} {
  const merged = { name: null as string | null, phone: null as string | null, address: null as string | null, building: null as string | null, floor: null as string | null, confirmsPhone: false };
  for (const text of recentUserTexts(messages).slice(-8)) {
    if (looksLikeCheckoutPhrase(text) && !looksLikeRestaurantDeliveryContact(text)) continue;
    if (/(?:توصيل|دليفري|delivery|lieferung)/iu.test(text) && !/(?:شارع|عنوان|عمارة|دور|اسمي)/iu.test(text)) continue;
    const parsed = parseDeliveryDetails(text);
    if (parsed.name) merged.name = parsed.name;
    if (parsed.phone) merged.phone = parsed.phone;
    if (parsed.address) merged.address = parsed.address;
    if (parsed.building) merged.building = parsed.building;
    if (parsed.floor) merged.floor = parsed.floor;
    if (parsed.confirmsPhone) merged.confirmsPhone = true;
  }
  return merged;
}

function composedDeliveryAddress(details: { address: string | null; building: string | null; floor: string | null }): string | null {
  const parts = [
    details.address,
    details.building && !details.address?.includes("عمارة") && !details.address?.includes("عماره") ? `عمارة ${details.building}` : null,
    details.floor && !details.address?.includes("الدور") && !details.address?.includes("دور") ? `الدور ${details.floor}` : null,
  ].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join("، ") : null;
}

function formatDeliveryAsk(language: RestaurantTurnUnderstanding["language"], channel: string, phone: string | null, missing: string[]): string {
  if (language === "en") {
    if (channel === "whatsapp") {
      return `For delivery I need your name, and confirmation of the phone you are messaging from${phone ? `: ${phone}` : ""}. Then send the detailed address, building, and floor, and share your WhatsApp location. Still missing: ${missing.join(", ")}.`;
    }
    return `For delivery I need your full name, mobile number, detailed address, building, and floor. Please also share a map location. Still missing: ${missing.join(", ")}.`;
  }
  if (language === "de") {
    return `Für die Lieferung brauche ich Name, Telefon, genaue Adresse, Gebäude und Etage. Bitte senden Sie auch Ihren WhatsApp-Standort. Noch offen: ${missing.join(", ")}.`;
  }
  if (channel === "whatsapp") {
    return [
      "للتوصيل محتاج البيانات دي:",
      "- الاسم",
      phone ? `- تأكيد رقم الموبايل اللي بتكلم منه: ${phone}` : "- تأكيد رقم الموبايل اللي بتكلم منه",
      "- العنوان بالتفصيل",
      "- العمارة",
      "- الدور",
      "ابعت لوكيشن واتساب عشان نحدد نطاق التوصيل.",
      missing.length > 0 ? `لسه ناقص: ${missing.join("، ")}.` : "",
    ].filter(Boolean).join("\n");
  }
  return [
    "للتوصيل محتاج البيانات دي:",
    "- الاسم ثنائي",
    "- رقم الموبايل",
    "- العنوان بالتفصيل",
    "- العمارة",
    "- الدور",
    "ابعت لوكيشن واتساب عشان نحدد نطاق التوصيل.",
    missing.length > 0 ? `لسه ناقص: ${missing.join("، ")}.` : "",
  ].filter(Boolean).join("\n");
}

function pickupHoursLabel(hours: unknown): string {
  if (!hours || typeof hours !== "object" || Array.isArray(hours)) return "";
  const days = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
  const row = hours as Record<string, { closed?: boolean; open?: string | null; close?: string | null }>;
  const first = days.map((day) => row[day]).find((day) => day && day.closed !== true && day.open && day.close);
  return first?.open && first.close ? `${first.open}-${first.close}` : "";
}

export async function ensureRestaurantPickupChoice(input: {
  tools: RuntimeToolPort | null | undefined;
  ctx: ServiceContext;
  conversationId: string;
  allowedToolKeys: readonly string[];
  toolsOffered: readonly unknown[] | null | undefined;
  messages: RuntimeGatewayChatRequest["messages"];
  toolExecutions: ToolExecution[];
  understanding?: RestaurantTurnUnderstanding | null;
}): Promise<string | null> {
  if (!input.tools) return null;
  if (!restaurantRuntimeContextAvailable({
    allowedToolKeys: input.allowedToolKeys,
    tools: input.toolsOffered,
    messages: input.messages,
  })) {
    return null;
  }
  const latest = latestUserText(input.messages);
  const understanding = understandingFor(input.messages, input.understanding);
  const pickupAsked = understanding.fulfillment === "pickup" || /(?:استلام|هستلم|pickup|abholung)/iu.test(latest);
  if (!pickupAsked && understanding.intent !== "fulfillment") return null;
  if (!input.allowedToolKeys.includes("restaurant_list_branches")) return null;
  if (pickupAsked && !lastSucceeded(input.toolExecutions, ["restaurant_list_branches"])) {
    await routeRestaurantTool({
      tools: input.tools,
      ctx: input.ctx,
      conversationId: input.conversationId,
      toolKey: "restaurant_list_branches",
      toolInput: {},
      toolExecutions: input.toolExecutions,
    });
  }
  const listed = lastSucceeded(input.toolExecutions, ["restaurant_list_branches"])?.output;
  const branches = Array.isArray(listed?.branches) ? listed.branches as Array<{ number?: number; name?: string; address?: string | null; openNow?: boolean; hours?: unknown }> : [];
  if (branches.length === 0) {
    if (!pickupAsked) return null;
    if (understanding.language === "en") return "No pickup branch is available right now. The cart is kept.";
    if (understanding.language === "de") return "Derzeit ist keine Abholfiliale verfügbar. Der Warenkorb bleibt erhalten.";
    return "مفيش فرع استلام متاح دلوقتي. السلة زي ما هي.";
  }
  const folded = foldRestaurantSpeech(latest);
  const numbered = folded.match(/^(?:فرع\s*)?(\d{1,2})$/);
  const chosen = branches.find((branch) =>
    (numbered && branch.number === Number(numbered[1]))
    || (branch.name && folded.includes(foldRestaurantSpeech(branch.name))),
  );
  if (chosen && input.allowedToolKeys.includes("restaurant_select_branch")) {
    await routeRestaurantTool({
      tools: input.tools,
      ctx: input.ctx,
      conversationId: input.conversationId,
      toolKey: "restaurant_select_branch",
      toolInput: { branchNumber: chosen.number, branchName: chosen.name, customerConfirmedSwitch: true },
      toolExecutions: input.toolExecutions,
    });
    const selected = [...input.toolExecutions].reverse().find((row) => row.toolKey === "restaurant_select_branch");
    if (selected?.output?.success === true) {
      if (understanding.language === "en") return `Pickup branch: ${String(selected.output.branchName ?? chosen.name)}. Do you want to pay online or at the branch?`;
      if (understanding.language === "de") return `Abholfiliale: ${String(selected.output.branchName ?? chosen.name)}. Online oder in der Filiale zahlen?`;
      return `فرع الاستلام: ${String(selected.output.branchName ?? chosen.name)}. الدفع أونلاين ولا في الفرع؟`;
    }
    if (understanding.language === "en") return "That branch cannot take this pickup order. The cart is kept. Choose another branch.";
    if (understanding.language === "de") return "Diese Filiale kann die Abholung nicht annehmen. Der Warenkorb bleibt erhalten. Wählen Sie eine andere Filiale.";
    return "الفرع ده مش متاح للاستلام. السلة زي ما هي. اختار فرع تاني.";
  }
  if (!pickupAsked) return null;
  const lines = branches.map((branch) => {
    const availability = branch.openNow === false
      ? understanding.language === "en" ? "closed" : understanding.language === "de" ? "geschlossen" : "مغلق"
      : understanding.language === "en" ? "open" : understanding.language === "de" ? "geöffnet" : "مفتوح";
    const hours = pickupHoursLabel(branch.hours);
    return `${branch.number ?? ""}. ${branch.name ?? ""}${branch.address ? ` — ${branch.address}` : ""} — ${availability}${hours ? ` — ${hours}` : ""}`;
  });
  if (understanding.language === "en") return ["Choose a pickup branch:", ...lines].join("\n");
  if (understanding.language === "de") return ["Bitte wählen Sie eine Abholfiliale:", ...lines].join("\n");
  return ["اختار فرع الاستلام:", ...lines].join("\n");
}

export async function ensureRestaurantDeliveryDetails(input: {
  tools: RuntimeToolPort | null | undefined;
  ctx: ServiceContext;
  conversationId: string;
  allowedToolKeys: readonly string[];
  toolsOffered: readonly unknown[] | null | undefined;
  messages: RuntimeGatewayChatRequest["messages"];
  toolExecutions: ToolExecution[];
  understanding?: RestaurantTurnUnderstanding | null;
}): Promise<string | null> {
  if (!input.tools) return null;
  if (!restaurantRuntimeContextAvailable({
    allowedToolKeys: input.allowedToolKeys,
    tools: input.toolsOffered,
    messages: input.messages,
  })) {
    return null;
  }
  const latest = latestUserText(input.messages);
  const understanding = understandingFor(input.messages, input.understanding);
  if (!latest || !deliveryCollectionActive(input.messages, understanding)) return null;
  const locationDecision = /^(?:yes|نعم|أيوه|ايوه|اه|تمام|صح|صحيح|ja|richtig|no|لا|لأ|مش صح|غلط|nein|falsch)$/iu.test(latest.trim());
  const contactTurn = looksLikeRestaurantDeliveryContact(latest) || looksLikeRestaurantLocationPin(latest) || understanding.intent === "contact" || locationDecision;
  if (understanding.intent === "cart_inspect" || understanding.intent === "cart_update" || understanding.intent === "menu" || understanding.intent === "offers" || (understanding.intent === "dish" && !contactTurn) || (understanding.intent === "location" && !looksLikeRestaurantLocationPin(latest))) {
    return null;
  }
  if (!input.allowedToolKeys.includes("restaurant_get_ordering_context") || !input.allowedToolKeys.includes("restaurant_set_guest_contact")) {
    return null;
  }
  if (!lastSucceeded(input.toolExecutions, ["restaurant_get_ordering_context"])) {
    await routeRestaurantTool({
      tools: input.tools,
      ctx: input.ctx,
      conversationId: input.conversationId,
      toolKey: "restaurant_get_ordering_context",
      toolInput: {},
      toolExecutions: input.toolExecutions,
    });
  }
  const context = lastSucceeded(input.toolExecutions, ["restaurant_get_ordering_context"])?.output ?? {};
  const channel = String(context.channel ?? "whatsapp");
  const channelPhone = typeof context.channelPhone === "string" ? context.channelPhone : null;
  const cart = context.cart && typeof context.cart === "object"
    ? context.cart as { guestContact?: { name?: string | null; phone?: string | null }; deliveryAddress?: { line1?: string | null; locationReceived?: boolean; locationConfirmed?: boolean; locationRejected?: boolean } | string | null; lines?: unknown[] }
    : null;
  if (!cart || !Array.isArray(cart.lines) || cart.lines.length === 0) {
    if (understanding.language === "en") return "The previous cart expired or is empty. Send the dishes again to start a new cart.";
    if (understanding.language === "de") return "Der vorherige Warenkorb ist abgelaufen oder leer. Senden Sie die Gerichte erneut, um einen neuen Warenkorb zu beginnen.";
    return "السلة السابقة انتهت أو فاضية. ابعت الأصناف تاني عشان نبدأ سلة جديدة.";
  }
  const merged = mergeDeliveryDetails(input.messages);
  let name = merged.name || cart?.guestContact?.name?.trim() || null;
  let phone = merged.phone || cart?.guestContact?.phone?.trim() || null;
  const returning = context.returningCustomer && typeof context.returningCustomer === "object"
    ? context.returningCustomer as { known?: boolean; name?: string | null; phoneVerified?: boolean }
    : null;
  if (!name && returning?.known && returning.name) name = returning.name;
  const askingOnly = understanding.intent === "fulfillment" && understanding.fulfillment === "delivery";
  if (!phone && channel === "whatsapp" && channelPhone && (returning?.phoneVerified || merged.confirmsPhone || !merged.phone)) {
    phone = channelPhone;
  }
  if (!askingOnly && merged.confirmsPhone && channelPhone && !merged.phone) phone = channelPhone;
  const cartAddress = typeof cart?.deliveryAddress === "string"
    ? cart.deliveryAddress
    : typeof cart?.deliveryAddress?.line1 === "string"
      ? cart.deliveryAddress.line1
      : null;
  const deliveryAddress = composedDeliveryAddress(merged) || (cartAddress && cartAddress !== "map_pin" ? cartAddress : null);
  const addressComplete = Boolean(merged.address && merged.building && merged.floor) || Boolean(cartAddress && /عمارة/u.test(cartAddress) && /الدور/u.test(cartAddress));
  const latestParsed = parseDeliveryDetails(latest);
  const latestAddsDetails = Boolean(latestParsed.name || latestParsed.phone || latestParsed.address || latestParsed.building || latestParsed.floor || latestParsed.confirmsPhone);
  const nameReady = Boolean(name && (channel === "whatsapp" || name.split(/\s+/).filter(Boolean).length >= 2));
  if (!askingOnly && !latestAddsDetails && nameReady && phone && addressComplete && (understanding.intent === "payment" || understanding.intent === "confirm")) {
    return null;
  }
  if (!askingOnly && (merged.name || merged.phone || merged.confirmsPhone || deliveryAddress)) {
    await routeRestaurantTool({
      tools: input.tools,
      ctx: input.ctx,
      conversationId: input.conversationId,
      toolKey: "restaurant_set_guest_contact",
      toolInput: {
        ...(name ? { name } : {}),
        ...(phone ? { phone } : {}),
        ...(deliveryAddress ? { deliveryAddress } : {}),
      },
      toolExecutions: input.toolExecutions,
    });
  }
  const saved = lastSucceeded(input.toolExecutions, ["restaurant_set_guest_contact"])?.output;
  const savedContact = saved?.guestContact && typeof saved.guestContact === "object" ? saved.guestContact as { name?: string | null; phone?: string | null } : null;
  name = savedContact?.name?.trim() || name;
  phone = savedContact?.phone?.trim() || phone;
  const savedAddress = typeof saved?.deliveryAddress === "string" ? saved.deliveryAddress : deliveryAddress;
  const missing: string[] = [];
  if (!name || (channel !== "whatsapp" && name.split(/\s+/).filter(Boolean).length < 2)) missing.push(understanding.language === "en" ? "full name" : channel === "whatsapp" ? "الاسم" : "الاسم ثنائي");
  if (!phone) missing.push(understanding.language === "en" ? "phone" : channel === "whatsapp" ? "تأكيد رقم الموبايل" : "رقم الموبايل");
  if (!addressComplete) missing.push(understanding.language === "en" ? "address, building, and floor" : "العنوان والعمارة والدور");
  const cartLocation = cart?.deliveryAddress && typeof cart.deliveryAddress === "object"
    ? cart.deliveryAddress as { locationReceived?: boolean; locationConfirmed?: boolean; locationRejected?: boolean; latitude?: number; longitude?: number }
    : null;
  const confirmingLocation = /^(?:yes|نعم|أيوه|ايوه|اه|تمام|صح|صحيح|ja|richtig)$/iu.test(latest.trim());
  const rejectingLocation = /^(?:no|لا|لأ|مش صح|غلط|nein|falsch)$/iu.test(latest.trim());
  if ((confirmingLocation || rejectingLocation) && cartLocation?.locationReceived === true && cartLocation.locationConfirmed !== true && input.allowedToolKeys.includes("restaurant_collect_location")) {
    await routeRestaurantTool({
      tools: input.tools,
      ctx: input.ctx,
      conversationId: input.conversationId,
      toolKey: "restaurant_collect_location",
      toolInput: rejectingLocation ? { rejectLocation: true } : { confirmLocation: true },
      toolExecutions: input.toolExecutions,
    });
    const settled = [...input.toolExecutions].reverse().find((row) => row.toolKey === "restaurant_collect_location")?.output;
    if (rejectingLocation || settled?.code === "restaurant_location_rejected") {
      if (understanding.language === "en") return "That location will not be used. Please share another WhatsApp location, or send a different supported address.";
      if (understanding.language === "de") return "Dieser Standort wird nicht verwendet. Bitte senden Sie einen anderen WhatsApp-Standort.";
      return "اللوكيشن ده مش هيتستخدم. ابعت لوكيشن واتساب تاني، أو عنوان تاني.";
    }
    if (settled?.locationConfirmed === true) {
      const fee = typeof settled.deliveryFee === "number" ? settled.deliveryFee : null;
      if (understanding.language === "en") return `The location is confirmed.${fee != null ? ` Delivery fee: ${fee}.` : ""} Do you want to pay cash or online?`;
      if (understanding.language === "de") return `Der Standort ist bestätigt.${fee != null ? ` Liefergebühr: ${fee}.` : ""} Bar oder online zahlen?`;
      return `اللوكيشن اتأكد.${fee != null ? ` رسوم التوصيل: ${fee}.` : ""} الدفع كاش ولا أونلاين؟`;
    }
    if (understanding.language === "en") return "I could not confirm that location. Please share the WhatsApp location again.";
    if (understanding.language === "de") return "Der Standort konnte nicht bestätigt werden. Bitte senden Sie ihn erneut.";
    return "ما قدرتش أكد اللوكيشن. ابعت لوكيشن واتساب تاني.";
  }
  const pin = looksLikeRestaurantLocationPin(latest)
    ? latest.match(/(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/)
    : null;
  if (pin && (input.allowedToolKeys.includes("restaurant_collect_location") || input.allowedToolKeys.includes("restaurant_set_fulfillment"))) {
    const latitude = Number(pin[1]);
    const longitude = Number(pin[2]);
    const toolKey = input.allowedToolKeys.includes("restaurant_collect_location")
      ? "restaurant_collect_location"
      : "restaurant_set_fulfillment";
    await routeRestaurantTool({
      tools: input.tools,
      ctx: input.ctx,
      conversationId: input.conversationId,
      toolKey,
      toolInput: toolKey === "restaurant_collect_location"
        ? { latitude, longitude, ...(savedAddress ? { address: savedAddress } : {}) }
        : { method: "delivery", deliveryLatitude: latitude, deliveryLongitude: longitude, ...(savedAddress ? { deliveryAddress: savedAddress } : {}) },
      toolExecutions: input.toolExecutions,
    });
    const located = [...input.toolExecutions].reverse().find((row) => row.toolKey === toolKey);
    if (located?.output?.code === "cart_expired") {
      if (understanding.language === "en") return "The previous cart expired. Send the dishes again to start a new order. The location was not attached to the expired cart.";
      if (understanding.language === "de") return "Der vorherige Warenkorb ist abgelaufen. Senden Sie die Gerichte erneut. Der Standort wurde nicht dem abgelaufenen Warenkorb zugeordnet.";
      return "السلة السابقة انتهت. ابعت الأصناف تاني عشان نبدأ أوردر جديد. اللوكيشن ما اتحطش على السلة المنتهية.";
    }
    if (located?.output?.locationSaved !== true && located?.output?.success !== true && located?.output?.code !== "restaurant_out_of_coverage") {
      if (understanding.language === "en") return "I received the location, but it was not saved. Please share your WhatsApp location again.";
      if (understanding.language === "de") return "Der Standort ist angekommen, wurde aber nicht gespeichert. Bitte senden Sie den WhatsApp-Standort erneut.";
      return "استلمت اللوكيشن، لكن الحفظ ما تمّش. ابعت لوكيشن واتساب تاني.";
    }
    const interpreted = [
      savedAddress,
      `${latitude}, ${longitude}`,
    ].filter(Boolean).join(" — ");
    if (located?.output?.code === "restaurant_out_of_coverage" || located?.output?.status === "OUT_OF_COVERAGE") {
      if (understanding.language === "en") return `I received the location ${interpreted}. Delivery is not available to that location. The cart is kept.`;
      if (understanding.language === "de") return `Der Standort ${interpreted} ist angekommen. Eine Lieferung dorthin ist nicht möglich. Der Warenkorb bleibt erhalten.`;
      return `استلمت اللوكيشن ${interpreted}. التوصيل مش متاح للموقع ده. السلة زي ما هي.`;
    }
    if (located?.output?.locationSaved === true) {
      if (understanding.language === "en") return `I received the location ${interpreted}. Please confirm this location before I use it for delivery.`;
      if (understanding.language === "de") return `Der Standort ${interpreted} ist angekommen. Bitte bestätigen Sie ihn, bevor ich ihn für die Lieferung verwende.`;
      return `استلمت اللوكيشن ${interpreted}. أكد اللوكيشن ده قبل ما أستخدمه في التوصيل.`;
    }
    if (understanding.language === "en") return `I received the location ${interpreted}, but it was not saved. Please share your WhatsApp location again.`;
    if (understanding.language === "de") return `Der Standort ${interpreted} ist angekommen, wurde aber nicht gespeichert. Bitte senden Sie ihn erneut.`;
    return `استلمت اللوكيشن ${interpreted}، لكن الحفظ ما تمّش. ابعت لوكيشن واتساب تاني.`;
  }
  if (missing.length === 0) {
    if (savedAddress && input.allowedToolKeys.includes("restaurant_set_fulfillment")) {
      await routeRestaurantTool({
        tools: input.tools,
        ctx: input.ctx,
        conversationId: input.conversationId,
        toolKey: "restaurant_set_fulfillment",
        toolInput: {
          method: "delivery",
          deliveryAddress: savedAddress,
        },
        toolExecutions: input.toolExecutions,
      });
      const routed = [...input.toolExecutions].reverse().find((row) => row.toolKey === "restaurant_set_fulfillment");
      if (routed?.output?.success === true) {
        const fee = typeof routed.output.deliveryFee === "number" ? routed.output.deliveryFee : null;
        if (understanding.language === "en") return `The saved location is inside the delivery area.${fee != null ? ` Delivery fee: ${fee}.` : ""} Is the location correct? Do you want to pay cash or online?`;
        if (understanding.language === "de") return `Der gespeicherte Standort liegt im Liefergebiet.${fee != null ? ` Liefergebühr: ${fee}.` : ""} Ist der Standort richtig? Bar oder online zahlen?`;
        return `اللوكيشن المحفوظ داخل نطاق التوصيل.${fee != null ? ` رسوم التوصيل: ${fee}.` : ""} تمام كده؟ الدفع كاش ولا أونلاين؟`;
      }
      if (routed?.output?.code === "restaurant_out_of_coverage") {
        const areas = Array.isArray(routed.output.allowedAreas) ? routed.output.allowedAreas.map((area) => String(area)).filter(Boolean) : [];
        const areaText = areas.length > 0 ? areas.join("، ") : "";
        if (understanding.language === "en") return `Delivery is not available to that location.${areaText ? ` We deliver to: ${areaText}.` : ""} The cart is kept. Share another WhatsApp location, or choose pickup.`;
        if (understanding.language === "de") return `Eine Lieferung an diesen Standort ist nicht möglich.${areaText ? ` Wir liefern nach: ${areaText}.` : ""} Der Warenkorb bleibt erhalten.`;
        return `التوصيل مش متاح للموقع ده.${areaText ? ` النطاق المتاح: ${areaText}.` : ""} السلة زي ما هي. ابعت لوكيشن واتساب تاني، أو اختار الاستلام من الفرع.`;
      }
      if (routed?.output?.code === "restaurant_precise_location_required") {
        if (understanding.language === "en") return "I saved the delivery details. Please share your WhatsApp location so I can check delivery coverage.";
        if (understanding.language === "de") return "Die Lieferdaten sind gespeichert. Bitte senden Sie Ihren WhatsApp-Standort, damit ich das Liefergebiet prüfen kann.";
        return "سجلت بيانات التوصيل. ابعت لوكيشن واتساب عشان أتأكد إن الموقع داخل نطاق التوصيل.";
      }
    }
    if (saved?.success === true) {
      if (understanding.language === "en") return "I saved the delivery name, phone, address, building, and floor. Please share your WhatsApp location so I can check delivery coverage.";
      if (understanding.language === "de") return "Name, Telefon, Adresse, Gebäude und Etage sind gespeichert. Bitte senden Sie Ihren WhatsApp-Standort.";
      return "سجلت الاسم والموبايل والعنوان والعمارة والدور. ابعت لوكيشن واتساب عشان أتأكد إن الموقع داخل نطاق التوصيل.";
    }
    if (understanding.language === "en") return "I could not save the delivery details. Please send the name, phone, address, building, and floor again.";
    if (understanding.language === "de") return "Die Lieferdaten konnten nicht gespeichert werden. Bitte senden Sie Name, Telefon, Adresse, Gebäude und Etage erneut.";
    return "ما قدرتش أحفظ بيانات التوصيل. ابعت الاسم والموبايل والعنوان والعمارة والدور تاني.";
  }
  return formatDeliveryAsk(understanding.language, channel, channelPhone, missing);
}
