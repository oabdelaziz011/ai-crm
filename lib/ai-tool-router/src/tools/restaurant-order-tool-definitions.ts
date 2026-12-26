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
export const RESTAURANT_CHECK_ITEM_AVAILABILITY_TOOL_KEY = "restaurant_check_item_availability";
export const RESTAURANT_COLLECT_LOCATION_TOOL_KEY = "restaurant_collect_location";
export const RESTAURANT_READ_CUSTOMER_PROFILE_TOOL_KEY = "restaurant_read_customer_profile";
export const RESTAURANT_RESOLVE_FULFILLMENT_BRANCH_TOOL_KEY = "restaurant_resolve_fulfillment_branch";
export const RESTAURANT_PRESENT_ORDER_SUMMARY_TOOL_KEY = "restaurant_present_order_summary";
export const RESTAURANT_READ_PAYMENT_CONFIGURATION_TOOL_KEY = "restaurant_read_payment_configuration";
export const RESTAURANT_CREATE_PAYMENT_LINK_TOOL_KEY = "restaurant_create_payment_link";
export const RESTAURANT_SEND_PAYMENT_LINK_TOOL_KEY = "restaurant_send_payment_link";
export const RESTAURANT_READ_PAYMENT_STATUS_TOOL_KEY = "restaurant_read_payment_status";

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
  RESTAURANT_CHECK_ITEM_AVAILABILITY_TOOL_KEY,
  RESTAURANT_COLLECT_LOCATION_TOOL_KEY,
  RESTAURANT_READ_CUSTOMER_PROFILE_TOOL_KEY,
  RESTAURANT_RESOLVE_FULFILLMENT_BRANCH_TOOL_KEY,
  RESTAURANT_PRESENT_ORDER_SUMMARY_TOOL_KEY,
  RESTAURANT_READ_PAYMENT_CONFIGURATION_TOOL_KEY,
  RESTAURANT_CREATE_PAYMENT_LINK_TOOL_KEY,
  RESTAURANT_SEND_PAYMENT_LINK_TOOL_KEY,
  RESTAURANT_READ_PAYMENT_STATUS_TOOL_KEY,
] as const;

export const RESTAURANT_CONTENT_LANGUAGES = ["ar", "en", "de"] as const;
export const RESTAURANT_MAX_LINE_QUANTITY = 99;
export const RESTAURANT_MENU_BROWSE_LIMIT = 30;

export const RESTAURANT_ORDER_INSTRUCTION =
  "Never invent menu items, prices, availability, delivery fees, totals, or discounts; use only values returned by the restaurant tools. " +
  "The customer never chooses a branch. If success is false, explain the problem and do not claim anything was added or ordered. " +
  "Ask for a missing size, quantity, or required add-on before changing the cart. " +
  "Reply in the customer's language: Arabic (Egyptian Arabic is fine), English, or German. " +
  "If the customer asks for a person or you cannot resolve the request, call escalate_to_human. " +
  "For delivery or pickup, ask for a shared location or map pin, then resolve the branch. Never ask the customer to choose a branch. " +
  "Present the full order summary with restaurant_present_order_summary and create the order only after an explicit yes. " +
  "A question or cart change is not confirmation. If the cart changes, present the updated summary and ask again. " +
  "Cash is unpaid until collection. Online payment is paid only after the backend reports a verified payment. Never treat a screenshot or customer claim as payment.";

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
  "Start here for any restaurant food question. Returns whether ordering is enabled, the current cart, and the last restaurant order. The customer never chooses a branch.",
);

export const RESTAURANT_LIST_BRANCHES_LLM = llmTool(
  RESTAURANT_LIST_BRANCHES_TOOL_KEY,
  "Do not use this to ask the customer to choose a branch. Branch assignment is internal.",
);

export const RESTAURANT_SELECT_BRANCH_LLM = llmTool(
  RESTAURANT_SELECT_BRANCH_TOOL_KEY,
  "Disabled. The customer does not choose a branch. Delivery uses a precise location instead.",
  {
    branchId: { type: "string", description: "branchId from restaurant_list_branches" },
    customerConfirmedSwitch: {
      type: "boolean",
      description: "True only after the customer agreed to switch branch and lose the current cart",
    },
  },
  ["branchId"],
);

export const RESTAURANT_BROWSE_MENU_LLM = llmTool(
  RESTAURANT_BROWSE_MENU_TOOL_KEY,
  "Read the published and active restaurant menu, optionally filtered by category or a short dish name. Draft and unpublished dishes are never returned.",
  {
    categoryId: { type: "string", description: "categoryId from a previous browse result" },
    query: { type: "string", description: "Short dish name or keyword in the menu language" },
  },
);

export const RESTAURANT_GET_MENU_ITEM_LLM = llmTool(
  RESTAURANT_GET_MENU_ITEM_TOOL_KEY,
  "Get one dish with its variants, add-ons, selection rules and server prices. Call before adding a dish that has variants or add-ons.",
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
  "Save the contact details the customer gave for this order. Ask for name and phone before confirming. This does not look up or change CRM customers.",
  {
    name: { type: "string" },
    phone: { type: "string" },
    email: { type: "string" },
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
  "Collect a shared location or map pin for delivery. A typed address alone is not enough.",
  {
    latitude: { type: "number" },
    longitude: { type: "number" },
    address: { type: "string" },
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
  "Create a hosted checkout link for a confirmed unpaid online order. Does not mark the order paid.",
  { orderId: { type: "string" } },
);

export const RESTAURANT_SEND_PAYMENT_LINK_LLM = llmTool(
  RESTAURANT_SEND_PAYMENT_LINK_TOOL_KEY,
  "Send the hosted checkout link in this conversation. Does not mark the order paid.",
  { orderId: { type: "string" } },
);

export const RESTAURANT_READ_PAYMENT_STATUS_LLM = llmTool(
  RESTAURANT_READ_PAYMENT_STATUS_TOOL_KEY,
  "Read verified payment status from the backend. Never infer payment from a customer message or screenshot.",
  { orderId: { type: "string" } },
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
