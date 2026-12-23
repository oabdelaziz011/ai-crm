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
] as const;

export const RESTAURANT_CONTENT_LANGUAGES = ["ar", "en", "de"] as const;
export const RESTAURANT_MAX_LINE_QUANTITY = 99;
export const RESTAURANT_MENU_BROWSE_LIMIT = 30;

export const RESTAURANT_ORDER_INSTRUCTION =
  "Never invent menu items, prices, availability, delivery fees, totals, or order status; use only values returned by the restaurant tools. " +
  "If success is false, explain the problem and do not claim anything was added or ordered. " +
  "Reply in the customer's language: Arabic (Egyptian Arabic is fine), English, or German. " +
  "If the customer asks for a person or you cannot resolve the request, call escalate_to_human.";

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
  "Start here for any restaurant food order or food order status question. Returns whether ordering is enabled on this channel, the selected branch, the branches that can take orders, the current cart, and the last restaurant order. Restaurant orders are separate from sales orders.",
);

export const RESTAURANT_LIST_BRANCHES_LLM = llmTool(
  RESTAURANT_LIST_BRANCHES_TOOL_KEY,
  "List restaurant branches that can take an order, with pickup and delivery options and delivery zone fees.",
);

export const RESTAURANT_SELECT_BRANCH_LLM = llmTool(
  RESTAURANT_SELECT_BRANCH_TOOL_KEY,
  "Set the branch the customer explicitly chose. Never pick a branch for the customer and never infer it from an address. Changing an already selected branch empties the cart and needs customerConfirmedSwitch=true.",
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
  "Browse the published menu of the selected restaurant branch, optionally filtered by category or a short dish name. Only offer returned dishes.",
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
  "Choose pickup or delivery. Delivery needs a delivery zone of the selected branch and the customer's address.",
  {
    method: { type: "string", enum: ["pickup", "delivery"] },
    deliveryZoneId: { type: "string", description: "zoneId of the selected branch" },
    deliveryAddress: { type: "string", description: "Street, building and apartment given by the customer" },
    deliveryCity: { type: "string", description: "City or area of the address" },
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
  "Place the restaurant order ONLY after the customer saw the server summary and explicitly confirmed it (customerConfirmed=true). paymentMethod cash uses cash when the branch allows it. paymentMethod online creates an unpaid order and returns a hosted payment link for this same conversation. Never claim the order is paid, prepared or delivered. A payment link is not proof of payment.",
  {
    customerConfirmed: { type: "boolean" },
    paymentMethod: { type: "string", enum: ["cash", "online"] },
  },
  ["customerConfirmed"],
);
