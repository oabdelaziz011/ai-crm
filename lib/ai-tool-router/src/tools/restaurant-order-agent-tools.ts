import type { ConversationState } from "@workspace/ai-conversation";
import type { Tool, ToolExecutionContext } from "./tool-contract.js";
import type { RestaurantOrderToolPorts } from "./restaurant-order-ports.js";
import {
  RESTAURANT_BROWSE_MENU_TOOL_KEY,
  RESTAURANT_CART_ADD_ITEM_TOOL_KEY,
  RESTAURANT_CART_REMOVE_ITEM_TOOL_KEY,
  RESTAURANT_CART_SUMMARY_TOOL_KEY,
  RESTAURANT_CART_UPDATE_ITEM_TOOL_KEY,
  RESTAURANT_CONFIRM_ORDER_TOOL_KEY,
  RESTAURANT_GET_MENU_ITEM_TOOL_KEY,
  RESTAURANT_GET_ORDERING_CONTEXT_TOOL_KEY,
  RESTAURANT_LIST_BRANCHES_TOOL_KEY,
  RESTAURANT_MAX_LINE_QUANTITY,
  RESTAURANT_SELECT_BRANCH_TOOL_KEY,
  RESTAURANT_SET_FULFILLMENT_TOOL_KEY,
  RESTAURANT_SET_GUEST_CONTACT_TOOL_KEY,
  RESTAURANT_SET_LANGUAGE_TOOL_KEY,
} from "./restaurant-order-tool-definitions.js";
import {
  addRestaurantCartItem,
  browseRestaurantMenu,
  confirmRestaurantOrder,
  getRestaurantMenuItem,
  getRestaurantOrderingContext,
  listRestaurantBranches,
  removeRestaurantCartItem,
  selectRestaurantBranch,
  setRestaurantFulfillment,
  setRestaurantGuestContact,
  setRestaurantLanguage,
  summarizeRestaurantCart,
  updateRestaurantCartItem,
  type RestaurantConversationRef,
  type RestaurantToolResult,
} from "./restaurant-order-from-conversation.js";
import { ToolInputValidationError } from "../errors.js";
import { validateAgainstSchema } from "../utils/tool-utils.js";

const ACTIVE_STATES: ConversationState[] = [
  "idle",
  "greeting",
  "collecting_information",
  "waiting_user",
  "waiting_api",
  "transferred_to_human",
];

type Input = Record<string, unknown>;

function conversationRef(context: ToolExecutionContext): RestaurantConversationRef {
  const companyId = context.companyId?.trim();
  if (!companyId) throw new Error("Trusted company context is required for restaurant order tools.");
  const conversationId = context.conversationId?.trim();
  if (!conversationId) throw new Error("Conversation context is required for restaurant order tools.");
  return { companyId, conversationId, conversationTexts: context.trustedConversationTexts };
}

/** Models often send null for an omitted argument. */
function withoutNulls(input: Input): Input {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== null));
}

function optionalText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function text(value: unknown): string {
  return optionalText(value) ?? "";
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(text).filter(Boolean) : [];
}

function validateLineFields(input: Input): void {
  const { quantity, modifierIds } = input;
  if (
    quantity !== undefined &&
    !(
      typeof quantity === "number" &&
      Number.isInteger(quantity) &&
      quantity >= 1 &&
      quantity <= RESTAURANT_MAX_LINE_QUANTITY
    )
  ) {
    throw new ToolInputValidationError(
      `quantity must be a whole number from 1 to ${RESTAURANT_MAX_LINE_QUANTITY}.`,
    );
  }
  if (
    Array.isArray(modifierIds) &&
    !modifierIds.every((id) => typeof id === "string" && id.trim().length > 0)
  ) {
    throw new ToolInputValidationError("modifierIds must be a list of add-on ids.");
  }
}

function restaurantTool(
  properties: Record<string, { type: string }>,
  required: string[],
  run: (ref: RestaurantConversationRef, input: Input) => Promise<RestaurantToolResult>,
): Tool {
  return {
    supports: (state) => ACTIVE_STATES.includes(state),
    validate(input) {
      const provided = withoutNulls(input);
      validateAgainstSchema({ type: "object", properties, required }, provided);
      for (const field of required) {
        if (typeof provided[field] === "string" && !text(provided[field])) {
          throw new ToolInputValidationError(`Missing required field: ${field}`);
        }
      }
      validateLineFields(provided);
    },
    async execute(context, input) {
      return run(conversationRef(context), withoutNulls(input));
    },
  };
}

const lineProperties = {
  quantity: { type: "number" },
  variantId: { type: "string" },
  modifierIds: { type: "array" },
  specialInstructions: { type: "string" },
};

export function createRestaurantOrderAgentTools(
  ports: RestaurantOrderToolPorts,
): Record<string, Tool> {
  return {
    [RESTAURANT_GET_ORDERING_CONTEXT_TOOL_KEY]: restaurantTool({}, [], (ref) =>
      getRestaurantOrderingContext(ports, ref),
    ),
    [RESTAURANT_LIST_BRANCHES_TOOL_KEY]: restaurantTool({}, [], (ref) =>
      listRestaurantBranches(ports, ref),
    ),
    [RESTAURANT_SELECT_BRANCH_TOOL_KEY]: restaurantTool(
      { branchId: { type: "string" }, customerConfirmedSwitch: { type: "boolean" } },
      ["branchId"],
      (ref, input) =>
        selectRestaurantBranch(ports, {
          ...ref,
          branchId: text(input.branchId),
          customerConfirmedSwitch: input.customerConfirmedSwitch === true,
        }),
    ),
    [RESTAURANT_BROWSE_MENU_TOOL_KEY]: restaurantTool(
      { categoryId: { type: "string" }, query: { type: "string" } },
      [],
      (ref, input) =>
        browseRestaurantMenu(ports, {
          ...ref,
          categoryId: optionalText(input.categoryId),
          query: optionalText(input.query),
        }),
    ),
    [RESTAURANT_GET_MENU_ITEM_TOOL_KEY]: restaurantTool(
      { productId: { type: "string" } },
      ["productId"],
      (ref, input) => getRestaurantMenuItem(ports, { ...ref, productId: text(input.productId) }),
    ),
    [RESTAURANT_CART_ADD_ITEM_TOOL_KEY]: restaurantTool(
      { productId: { type: "string" }, ...lineProperties },
      ["productId"],
      (ref, input) =>
        addRestaurantCartItem(ports, {
          ...ref,
          productId: text(input.productId),
          quantity: typeof input.quantity === "number" ? input.quantity : 1,
          variantId: optionalText(input.variantId),
          modifierIds: stringList(input.modifierIds),
          specialInstructions: optionalText(input.specialInstructions),
        }),
    ),
    [RESTAURANT_CART_UPDATE_ITEM_TOOL_KEY]: restaurantTool(
      { itemId: { type: "string" }, ...lineProperties },
      ["itemId"],
      (ref, input) =>
        updateRestaurantCartItem(ports, {
          ...ref,
          itemId: text(input.itemId),
          ...(typeof input.quantity === "number" ? { quantity: input.quantity } : {}),
          ...(input.variantId !== undefined ? { variantId: optionalText(input.variantId) } : {}),
          ...(input.modifierIds !== undefined
            ? { modifierIds: stringList(input.modifierIds) }
            : {}),
          ...(input.specialInstructions !== undefined
            ? { specialInstructions: optionalText(input.specialInstructions) }
            : {}),
        }),
    ),
    [RESTAURANT_CART_REMOVE_ITEM_TOOL_KEY]: restaurantTool(
      { itemId: { type: "string" } },
      ["itemId"],
      (ref, input) => removeRestaurantCartItem(ports, { ...ref, itemId: text(input.itemId) }),
    ),
    [RESTAURANT_CART_SUMMARY_TOOL_KEY]: restaurantTool({}, [], (ref) =>
      summarizeRestaurantCart(ports, ref),
    ),
    [RESTAURANT_SET_FULFILLMENT_TOOL_KEY]: restaurantTool(
      {
        method: { type: "string" },
        deliveryZoneId: { type: "string" },
        deliveryAddress: { type: "string" },
        deliveryCity: { type: "string" },
      },
      ["method"],
      (ref, input) => {
        const method = text(input.method);
        if (method !== "pickup" && method !== "delivery") {
          throw new ToolInputValidationError("method must be pickup or delivery.");
        }
        return setRestaurantFulfillment(ports, {
          ...ref,
          method,
          deliveryZoneId: optionalText(input.deliveryZoneId),
          deliveryAddress: optionalText(input.deliveryAddress),
          deliveryCity: optionalText(input.deliveryCity),
        });
      },
    ),
    [RESTAURANT_SET_GUEST_CONTACT_TOOL_KEY]: restaurantTool(
      { name: { type: "string" }, phone: { type: "string" }, email: { type: "string" } },
      [],
      (ref, input) =>
        setRestaurantGuestContact(ports, {
          ...ref,
          name: optionalText(input.name),
          phone: optionalText(input.phone),
          email: optionalText(input.email),
        }),
    ),
    [RESTAURANT_SET_LANGUAGE_TOOL_KEY]: restaurantTool(
      { language: { type: "string" } },
      ["language"],
      (ref, input) => setRestaurantLanguage(ports, { ...ref, language: text(input.language) }),
    ),
    [RESTAURANT_CONFIRM_ORDER_TOOL_KEY]: restaurantTool(
      {
        customerConfirmed: { type: "boolean" },
        paymentMethod: { type: "string" },
      },
      ["customerConfirmed"],
      (ref, input) =>
        confirmRestaurantOrder(ports, {
          ...ref,
          customerConfirmed: input.customerConfirmed === true,
          paymentMethod: input.paymentMethod === "online" ? "online" : "cash",
        }),
    ),
  };
}
