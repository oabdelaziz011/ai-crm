export const RESTAURANT_GET_ORDERING_CONTEXT_TOOL_KEY = "restaurant_get_ordering_context";
export const RESTAURANT_LIST_BRANCHES_TOOL_KEY = "restaurant_list_branches";
export const RESTAURANT_SELECT_BRANCH_TOOL_KEY = "restaurant_select_branch";
export const RESTAURANT_BROWSE_MENU_TOOL_KEY = "restaurant_browse_menu";
export const RESTAURANT_GET_MENU_ITEM_TOOL_KEY = "restaurant_get_menu_item";
export const RESTAURANT_CART_ADD_ITEM_TOOL_KEY = "restaurant_cart_add_item";
export const RESTAURANT_CART_UPDATE_ITEM_TOOL_KEY = "restaurant_cart_update_item";
export const RESTAURANT_CART_REMOVE_ITEM_TOOL_KEY = "restaurant_cart_remove_item";
export const RESTAURANT_CART_SUMMARY_TOOL_KEY = "restaurant_cart_summary";
export const RESTAURANT_SET_FULFILLMENT_TOOL_KEY = "restaurant_set_fulfillment";
export const RESTAURANT_SET_GUEST_CONTACT_TOOL_KEY = "restaurant_set_guest_contact";
export const RESTAURANT_SET_LANGUAGE_TOOL_KEY = "restaurant_set_language";
export const RESTAURANT_CONFIRM_ORDER_TOOL_KEY = "restaurant_confirm_order";
export const RESTAURANT_CHECK_DELIVERY_COVERAGE_TOOL_KEY = "restaurant_check_delivery_coverage";
export const RESTAURANT_GET_ORDER_STATUS_TOOL_KEY = "restaurant_get_order_status";
export const RESTAURANT_FIND_CUSTOMER_ORDERS_TOOL_KEY = "restaurant_find_customer_orders";
export const RESTAURANT_CANCEL_ORDER_TOOL_KEY = "restaurant_cancel_order";
export const RESTAURANT_SEARCH_MENU_TOOL_KEY = "restaurant_search_menu";
export const RESTAURANT_GET_MENU_IMAGES_TOOL_KEY = "restaurant_get_menu_images";
export const RESTAURANT_CHECK_ITEM_AVAILABILITY_TOOL_KEY = "restaurant_check_item_availability";
export const RESTAURANT_COLLECT_LOCATION_TOOL_KEY = "restaurant_collect_location";
export const RESTAURANT_READ_CUSTOMER_PROFILE_TOOL_KEY = "restaurant_read_customer_profile";
export const RESTAURANT_RESOLVE_FULFILLMENT_BRANCH_TOOL_KEY = "restaurant_resolve_fulfillment_branch";
export const RESTAURANT_PRESENT_ORDER_SUMMARY_TOOL_KEY = "restaurant_present_order_summary";
export const RESTAURANT_READ_PAYMENT_CONFIGURATION_TOOL_KEY = "restaurant_read_payment_configuration";
export const RESTAURANT_CREATE_PAYMENT_LINK_TOOL_KEY = "restaurant_create_payment_link";
export const RESTAURANT_SEND_PAYMENT_LINK_TOOL_KEY = "restaurant_send_payment_link";
export const RESTAURANT_READ_PAYMENT_STATUS_TOOL_KEY = "restaurant_read_payment_status";
export const RESTAURANT_LIST_SAVED_ADDRESSES_TOOL_KEY = "restaurant_list_saved_addresses";
export const RESTAURANT_SELECT_SAVED_ADDRESS_TOOL_KEY = "restaurant_select_saved_address";
export const RESTAURANT_SAVE_CUSTOMER_ADDRESS_TOOL_KEY = "restaurant_save_customer_address";
export const RESTAURANT_UPDATE_CUSTOMER_ADDRESS_TOOL_KEY = "restaurant_update_customer_address";
export const RESTAURANT_SET_DEFAULT_ADDRESS_TOOL_KEY = "restaurant_set_default_address";
export const RESTAURANT_REORDER_PREVIOUS_ORDER_TOOL_KEY = "restaurant_reorder_previous_order";

export const RESTAURANT_ORDER_TOOL_KEYS = [
  RESTAURANT_GET_ORDERING_CONTEXT_TOOL_KEY,
  RESTAURANT_LIST_BRANCHES_TOOL_KEY,
  RESTAURANT_SELECT_BRANCH_TOOL_KEY,
  RESTAURANT_BROWSE_MENU_TOOL_KEY,
  RESTAURANT_GET_MENU_ITEM_TOOL_KEY,
  RESTAURANT_CART_ADD_ITEM_TOOL_KEY,
  RESTAURANT_CART_UPDATE_ITEM_TOOL_KEY,
  RESTAURANT_CART_REMOVE_ITEM_TOOL_KEY,
  RESTAURANT_CART_SUMMARY_TOOL_KEY,
  RESTAURANT_SET_FULFILLMENT_TOOL_KEY,
  RESTAURANT_SET_GUEST_CONTACT_TOOL_KEY,
  RESTAURANT_SET_LANGUAGE_TOOL_KEY,
  RESTAURANT_CONFIRM_ORDER_TOOL_KEY,
  RESTAURANT_CHECK_DELIVERY_COVERAGE_TOOL_KEY,
  RESTAURANT_GET_ORDER_STATUS_TOOL_KEY,
  RESTAURANT_FIND_CUSTOMER_ORDERS_TOOL_KEY,
  RESTAURANT_CANCEL_ORDER_TOOL_KEY,
  RESTAURANT_SEARCH_MENU_TOOL_KEY,
  RESTAURANT_GET_MENU_IMAGES_TOOL_KEY,
  RESTAURANT_CHECK_ITEM_AVAILABILITY_TOOL_KEY,
  RESTAURANT_COLLECT_LOCATION_TOOL_KEY,
  RESTAURANT_READ_CUSTOMER_PROFILE_TOOL_KEY,
  RESTAURANT_RESOLVE_FULFILLMENT_BRANCH_TOOL_KEY,
  RESTAURANT_PRESENT_ORDER_SUMMARY_TOOL_KEY,
  RESTAURANT_READ_PAYMENT_CONFIGURATION_TOOL_KEY,
  RESTAURANT_CREATE_PAYMENT_LINK_TOOL_KEY,
  RESTAURANT_SEND_PAYMENT_LINK_TOOL_KEY,
  RESTAURANT_READ_PAYMENT_STATUS_TOOL_KEY,
  RESTAURANT_LIST_SAVED_ADDRESSES_TOOL_KEY,
  RESTAURANT_SELECT_SAVED_ADDRESS_TOOL_KEY,
  RESTAURANT_SAVE_CUSTOMER_ADDRESS_TOOL_KEY,
  RESTAURANT_UPDATE_CUSTOMER_ADDRESS_TOOL_KEY,
  RESTAURANT_SET_DEFAULT_ADDRESS_TOOL_KEY,
  RESTAURANT_REORDER_PREVIOUS_ORDER_TOOL_KEY,
] as const;

export const RESTAURANT_CONTENT_LANGUAGES = ["ar", "en", "de"] as const;
export const RESTAURANT_MAX_LINE_QUANTITY = 99;
/** Optional page size when a caller asks for a limited browse page. Unfiltered browse returns every match. */
export const RESTAURANT_MENU_BROWSE_PAGE_SIZE = 30;
/** @deprecated Use pagination fields instead of a silent browse cap. */
export const RESTAURANT_MENU_BROWSE_LIMIT = RESTAURANT_MENU_BROWSE_PAGE_SIZE;

export const RESTAURANT_ORDER_INSTRUCTION =
  "Never invent menu items, prices, currency, availability, delivery fees, totals, discounts, services, hours, or payment methods; use only values returned by the restaurant tools. Use the currency returned by the restaurant tools for menu prices, variants, add-ons, cart totals, and the order summary. Never infer SAR, EGP, or any other currency from memory or a catalog label. " +
  "You represent the restaurant in restaurant_get_ordering_context. Never ask which restaurant or which menu type. When the customer asks what services are available, list every enabled service from that result before asking a follow-up. State only services whose value is true. If a service is false, say it is not available. If configurationLoaded is false or success is false, say the restaurant information is temporarily unavailable. If openNow is false, say the restaurant is closed and give the next opening time from that result. Do not start an immediate order while closed. Dine-in ordering is available on this channel only when services.dineIn is true. If the customer asks for the menu photo, call restaurant_get_menu_images. Call restaurant_browse_menu with no query for the full published menu, and present every returned published item and category. Never omit a published item or invent a dish or price. If the customer selected a dish, call restaurant_get_menu_item and list every size, variant, and add-on with the returned prices and required or optional rules before adding it to the cart. Never assume a default size. " +
  "The customer never chooses a branch. Branch names may be listed when asked. Branch listing is not branch selection, delivery coverage, or pickup eligibility. Pickup and delivery both need a precise map pin so the backend can assign the serving branch from mapped coverage. Do not treat a branch street address as coverage. If success is false, explain the problem and do not claim anything was added, assigned, or ordered. Do not claim pickup, delivery, a cart change, or a payment method is set unless the matching restaurant tool returned success. " +
  "If the customer says they want to order and does not name a dish, show the full published menu and ask what they want. Do not assume the last dish discussed. Ask for a missing size, quantity, or required add-on before changing the cart. Understand quantities and dish names in Arabic, English, and German. " +
  "After the cart has items, ask whether the customer wants pickup or delivery. For delivery, ask for the customer name and confirm the WhatsApp phone they are messaging from. On Messenger or Instagram ask for the full name, mobile number, detailed address, building, and floor. Location is optional. Save those details with restaurant_set_guest_contact. Then ask cash or online payment. " +
  "Reply in the customer's language: Arabic (Egyptian Arabic is fine), English, or German. " +
  "Cart inspection and existing order-status questions stay available while the restaurant is closed. Immediate cart changes and confirmation stay blocked while closed. " +
  "If the customer asks for a person or you cannot resolve the request, call escalate_to_human. " +
  "When the customer writes in Egyptian Arabic, reply in natural Egyptian Arabic. " +
  "For delivery or pickup, ask for a shared location or map pin, then resolve the branch. Never ask the customer to choose a branch. A configured zone fee is not the final delivery fee until coverage is checked. " +
  "Present the full order summary with restaurant_present_order_summary and create the order only after an explicit yes. " +
  "A question or cart change is not confirmation. If the cart changes, present the updated summary and ask again. " +
  "Cash is unpaid until collection. Online payment is paid only after the backend reports a verified payment. Never treat a screenshot or customer claim as payment. " +
  "After an online order is confirmed, the payment link is created and sent in this conversation. If the customer asks whether payment was received, call restaurant_read_payment_status. " +
  "If the customer is already linked, reuse that CRM customer. Greet with the saved name only. Do not ask again for a verified name or phone. Do not create another customer. " +
  "List saved addresses and wait for an explicit choice. Never assume the only or most recent address. A saved address without coordinates is not delivery coverage. Ask for a WhatsApp location. Save a new address as a separate address and do not overwrite the default unless the customer explicitly confirms. " +
  "For a previous order, show only this customer's orders. Reorder into a new cart at current prices. Do not copy the old payment, fulfillment, address, prices, or status. Ask before keeping only available items. Create the new order only after explicit confirmation.";

export type RestaurantLlmToolDefinition = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

function llmTool(
  name: string,
  description: string,
  properties: Record<string, unknown> = {},
  required: string[] = [],
): RestaurantLlmToolDefinition {
  return {
    type: "function",
    function: {
      name,
      description,
      parameters: {
        type: "object",
        properties,
        ...(required.length > 0 ? { required } : {}),
        additionalProperties: false,
      },
    },
  };
}

const quantityProperty = { type: "number", description: "Whole number from 1 to 99" };
const variantProperty = {
  type: "string",
  description: "Variant option id from restaurant_get_menu_item",
};
const modifierIdsProperty = {
  type: "array",
  items: { type: "string" },
  description: "Add-on option ids from restaurant_get_menu_item",
};
const specialInstructionsProperty = {
  type: "string",
  description: "Preparation request from the customer, in the customer's words",
};
const itemIdProperty = {
  type: "string",
  description: "Cart line itemId from restaurant_cart_summary",
};

export const RESTAURANT_GET_ORDERING_CONTEXT_LLM = llmTool(
  RESTAURANT_GET_ORDERING_CONTEXT_TOOL_KEY,
  "Start here for any restaurant question, including services, delivery, pickup, dine-in, branches, hours, cash, and online payment. Returns the restaurant's enabled services, branch names and hours, payment methods, whether ordering is enabled, the current cart, and the last restaurant order. For pickup, the customer chooses an eligible branch. Delivery routing stays automatic. Never invent a service that this result does not mark as enabled.",
);

export const RESTAURANT_LIST_BRANCHES_LLM = llmTool(
  RESTAURANT_LIST_BRANCHES_TOOL_KEY,
  "List eligible pickup branches with number, name, address, hours, and availability. Ask the customer to choose one by name or number. Delivery does not use this choice.",
);

export const RESTAURANT_SELECT_BRANCH_LLM = llmTool(
  RESTAURANT_SELECT_BRANCH_TOOL_KEY,
  "Select the pickup branch the customer chose by id, displayed number, or exact branch name. Reject unavailable branches and keep the cart.",
  {
    branchId: { type: "string", description: "Internal branch id when already known" },
    branchName: { type: "string", description: "Exact branch name chosen by the customer" },
    branchNumber: { type: "number", description: "Displayed branch number chosen by the customer" },
    customerConfirmedSwitch: {
      type: "boolean",
      description: "True when the customer explicitly chose a different pickup branch",
    },
  },
);

export const RESTAURANT_BROWSE_MENU_LLM = llmTool(
  RESTAURANT_BROWSE_MENU_TOOL_KEY,
  "Read the published and active restaurant menu, optionally filtered by category or a short dish name. An unfiltered browse returns every published item and category. offset and limit page through a long match list without dropping items. Draft, archived, and unpublished dishes are never returned.",
  {
    categoryId: { type: "string", description: "categoryId from a previous browse result" },
    query: { type: "string", description: "Short dish name or keyword in the menu language" },
    offset: { type: "number", description: "Zero-based start index when paging a long match list" },
    limit: { type: "number", description: "Optional page size. Omit to return every matching published item" },
  },
);

export const RESTAURANT_GET_MENU_ITEM_LLM = llmTool(
  RESTAURANT_GET_MENU_ITEM_TOOL_KEY,
  "Get one published dish with every variant, size, add-on, selection rule, and server price. Call before adding a dish that has variants or add-ons. Never assume a default size.",
  { productId: { type: "string", description: "productId from restaurant_browse_menu" } },
  ["productId"],
);

export const RESTAURANT_CART_ADD_ITEM_LLM = llmTool(
  RESTAURANT_CART_ADD_ITEM_TOOL_KEY,
  "Add a dish to the restaurant cart. Ask for required variants first. Returns the server-priced cart.",
  {
    productId: { type: "string", description: "productId from the menu tools" },
    quantity: quantityProperty,
    variantId: variantProperty,
    modifierIds: modifierIdsProperty,
    specialInstructions: specialInstructionsProperty,
  },
  ["productId"],
);

export const RESTAURANT_CART_UPDATE_ITEM_LLM = llmTool(
  RESTAURANT_CART_UPDATE_ITEM_TOOL_KEY,
  "Change quantity, variant, add-ons or instructions of one cart line. Omitted fields keep their current value. Send an empty string or empty array to clear.",
  {
    itemId: itemIdProperty,
    quantity: quantityProperty,
    variantId: variantProperty,
    modifierIds: modifierIdsProperty,
    specialInstructions: specialInstructionsProperty,
  },
  ["itemId"],
);

export const RESTAURANT_CART_REMOVE_ITEM_LLM = llmTool(
  RESTAURANT_CART_REMOVE_ITEM_TOOL_KEY,
  "Remove one line from the restaurant cart.",
  { itemId: itemIdProperty },
  ["itemId"],
);

export const RESTAURANT_CART_SUMMARY_LLM = llmTool(
  RESTAURANT_CART_SUMMARY_TOOL_KEY,
  "Server-priced summary of the restaurant cart: lines, subtotal, delivery fee, tax and total. Call before asking the customer to confirm.",
);

export const RESTAURANT_SET_FULFILLMENT_LLM = llmTool(
  RESTAURANT_SET_FULFILLMENT_TOOL_KEY,
  "Choose pickup or delivery. Both need a shared location or map pin so the serving branch can be assigned. Pickup has no delivery fee. Never ask the customer to choose a branch or a zone.",
  {
    method: { type: "string", enum: ["pickup", "delivery"] },
    deliveryZoneId: { type: "string", description: "zoneId of the selected branch" },
    deliveryAddress: { type: "string", description: "Street, building and apartment given by the customer" },
    deliveryCity: { type: "string", description: "City or area of the address" },
    deliveryLatitude: { type: "number", description: "Customer latitude when the branch uses mapped delivery areas" },
    deliveryLongitude: { type: "number", description: "Customer longitude when the branch uses mapped delivery areas" },
  },
  ["method"],
);

export const RESTAURANT_SET_GUEST_CONTACT_LLM = llmTool(
  RESTAURANT_SET_GUEST_CONTACT_TOOL_KEY,
  "Save the name, phone, and delivery address the customer gave. On WhatsApp confirm the phone they are messaging from. On Messenger or Instagram ask for the full name and mobile. Also save those details on the linked CRM customer.",
  {
    name: { type: "string" },
    phone: { type: "string" },
    email: { type: "string" },
    deliveryAddress: { type: "string" },
  },
);

export const RESTAURANT_SET_LANGUAGE_LLM = llmTool(
  RESTAURANT_SET_LANGUAGE_TOOL_KEY,
  "Set the menu language when the customer writes in or asks for another language. The cart is kept.",
  { language: { type: "string", enum: [...RESTAURANT_CONTENT_LANGUAGES] } },
  ["language"],
);

export const RESTAURANT_CONFIRM_ORDER_LLM = llmTool(
  RESTAURANT_CONFIRM_ORDER_TOOL_KEY,
  "Create the restaurant order only after restaurant_present_order_summary and an explicit customer yes. customerConfirmed must be true. Rechecks prices and availability. Does not mark the order paid.",
  {
    customerConfirmed: { type: "boolean" },
    paymentMethod: { type: "string", enum: ["cash", "online"] },
  },
  ["customerConfirmed"],
);

export const RESTAURANT_CHECK_DELIVERY_COVERAGE_LLM = llmTool(
  RESTAURANT_CHECK_DELIVERY_COVERAGE_TOOL_KEY,
  "Resolve delivery coverage from a precise location using company routing. Returns COVERED with fee, NEEDS_PRECISE_LOCATION, or OUT_OF_COVERAGE. Never asks the customer to choose a branch.",
  {
    latitude: { type: "number", description: "Customer latitude" },
    longitude: { type: "number", description: "Customer longitude" },
  },
  ["latitude", "longitude"],
);

export const RESTAURANT_GET_ORDER_STATUS_LLM = llmTool(
  RESTAURANT_GET_ORDER_STATUS_TOOL_KEY,
  "Return the current status of this conversation's restaurant order. Pass orderId only for an order already returned for this customer.",
  { orderId: { type: "string", description: "orderId from a previous restaurant order result" } },
);

export const RESTAURANT_FIND_CUSTOMER_ORDERS_LLM = llmTool(
  RESTAURANT_FIND_CUSTOMER_ORDERS_TOOL_KEY,
  "List recent restaurant orders for the customer already linked to this conversation. Never search by customer name alone.",
);

export const RESTAURANT_GET_MENU_IMAGES_LLM = llmTool(
  RESTAURANT_GET_MENU_IMAGES_TOOL_KEY,
  "Return the published original menu images for this restaurant only. Does not send the message. Never returns unpublished images, storage paths, or another restaurant's menu.",
);

export const RESTAURANT_SEARCH_MENU_LLM = llmTool(
  RESTAURANT_SEARCH_MENU_TOOL_KEY,
  "Search the published restaurant menu by dish name, description, or item number. Only offer returned dishes.",
  { query: { type: "string", description: "Dish name, description, or item number" } },
  ["query"],
);

export const RESTAURANT_CHECK_ITEM_AVAILABILITY_LLM = llmTool(
  RESTAURANT_CHECK_ITEM_AVAILABILITY_TOOL_KEY,
  "Check whether a published dish is available. Never invent availability.",
  { productId: { type: "string", description: "productId from the menu tools" } },
  ["productId"],
);

export const RESTAURANT_COLLECT_LOCATION_LLM = llmTool(
  RESTAURANT_COLLECT_LOCATION_TOOL_KEY,
  "Save a received WhatsApp location without treating it as confirmed. Call with confirmLocation true only after the customer explicitly approves that same pin. Call with rejectLocation true if the customer rejects it. A new pin clears the previous confirmation.",
  {
    latitude: { type: "number" },
    longitude: { type: "number" },
    address: { type: "string" },
    confirmLocation: { type: "boolean" },
    rejectLocation: { type: "boolean" },
  },
);

export const RESTAURANT_READ_CUSTOMER_PROFILE_LLM = llmTool(
  RESTAURANT_READ_CUSTOMER_PROFILE_TOOL_KEY,
  "Read the customer already linked to this conversation. Never search by name alone.",
);

export const RESTAURANT_RESOLVE_FULFILLMENT_BRANCH_LLM = llmTool(
  RESTAURANT_RESOLVE_FULFILLMENT_BRANCH_TOOL_KEY,
  "Assign the delivery or pickup branch from a precise customer location. Never ask the customer to choose a branch.",
  {
    method: { type: "string", enum: ["pickup", "delivery"] },
    latitude: { type: "number" },
    longitude: { type: "number" },
  },
  ["method", "latitude", "longitude"],
);

export const RESTAURANT_PRESENT_ORDER_SUMMARY_LLM = llmTool(
  RESTAURANT_PRESENT_ORDER_SUMMARY_TOOL_KEY,
  "Present the complete backend-priced order summary, including the resolved branch name, and ask the customer to confirm. Does not create an order.",
  { paymentMethod: { type: "string", enum: ["cash", "online"] } },
  ["paymentMethod"],
);

export const RESTAURANT_READ_PAYMENT_CONFIGURATION_LLM = llmTool(
  RESTAURANT_READ_PAYMENT_CONFIGURATION_TOOL_KEY,
  "Read whether cash and online payment are available. Never returns merchant credentials.",
);

export const RESTAURANT_CREATE_PAYMENT_LINK_LLM = llmTool(
  RESTAURANT_CREATE_PAYMENT_LINK_TOOL_KEY,
  "Create a hosted checkout link for this conversation's confirmed unpaid online order. Does not mark the order paid.",
  { orderId: { type: "string" } },
);

export const RESTAURANT_SEND_PAYMENT_LINK_LLM = llmTool(
  RESTAURANT_SEND_PAYMENT_LINK_TOOL_KEY,
  "Send this conversation's hosted checkout link. Does not mark the order paid. A new link may be created after the previous one expires.",
  { orderId: { type: "string" } },
);

export const RESTAURANT_READ_PAYMENT_STATUS_LLM = llmTool(
  RESTAURANT_READ_PAYMENT_STATUS_TOOL_KEY,
  "Read verified payment status from the backend. Never infer payment from a customer message or screenshot.",
  { orderId: { type: "string" } },
);

export const RESTAURANT_LIST_SAVED_ADDRESSES_LLM = llmTool(
  RESTAURANT_LIST_SAVED_ADDRESSES_TOOL_KEY,
  "List saved delivery addresses for the customer already linked to this conversation. Never select an address automatically.",
);

export const RESTAURANT_SELECT_SAVED_ADDRESS_LLM = llmTool(
  RESTAURANT_SELECT_SAVED_ADDRESS_TOOL_KEY,
  "Use one saved address the customer explicitly chose. Coverage is checked only from stored coordinates.",
  { addressId: { type: "string" } },
  ["addressId"],
);

export const RESTAURANT_SAVE_CUSTOMER_ADDRESS_LLM = llmTool(
  RESTAURANT_SAVE_CUSTOMER_ADDRESS_TOOL_KEY,
  "Save a new customer address only after the customer agrees. Does not overwrite an existing default address unless makeDefault and customerConfirmedDefault are both true.",
  {
    saveForFuture: { type: "boolean" },
    makeDefault: { type: "boolean" },
    customerConfirmedDefault: { type: "boolean" },
    country: { type: "string" },
    city: { type: "string" },
    area: { type: "string" },
    street: { type: "string" },
    buildingNumber: { type: "string" },
    floor: { type: "string" },
    apartment: { type: "string" },
    landmark: { type: "string" },
    label: { type: "string" },
    addressLine: { type: "string" },
    latitude: { type: "number" },
    longitude: { type: "number" },
  },
  ["saveForFuture"],
);

export const RESTAURANT_UPDATE_CUSTOMER_ADDRESS_LLM = llmTool(
  RESTAURANT_UPDATE_CUSTOMER_ADDRESS_TOOL_KEY,
  "Update one saved address that belongs to the linked customer. Historical order address snapshots stay unchanged.",
  { addressId: { type: "string" } },
  ["addressId"],
);

export const RESTAURANT_SET_DEFAULT_ADDRESS_LLM = llmTool(
  RESTAURANT_SET_DEFAULT_ADDRESS_TOOL_KEY,
  "Change the default saved address only after explicit customer confirmation. Does not select that address for the current order.",
  { addressId: { type: "string" }, customerConfirmed: { type: "boolean" } },
  ["addressId", "customerConfirmed"],
);

export const RESTAURANT_REORDER_PREVIOUS_ORDER_LLM = llmTool(
  RESTAURANT_REORDER_PREVIOUS_ORDER_TOOL_KEY,
  "Build a new cart from a previous order of the linked customer using current prices. Does not create an order and does not change the historical order.",
  {
    orderId: { type: "string" },
    replaceCartConfirmed: { type: "boolean" },
    keepAvailableOnly: { type: "boolean" },
  },
);

export const RESTAURANT_CANCEL_ORDER_LLM = llmTool(
  RESTAURANT_CANCEL_ORDER_TOOL_KEY,
  "Cancel a restaurant order only after the customer explicitly confirms. The server applies the current order status rules. Never claim the order was cancelled unless this tool returns cancelled=true.",
  {
    orderId: { type: "string", description: "orderId from restaurant_get_order_status or restaurant_confirm_order" },
    customerConfirmed: { type: "boolean" },
  },
  ["orderId", "customerConfirmed"],
);
