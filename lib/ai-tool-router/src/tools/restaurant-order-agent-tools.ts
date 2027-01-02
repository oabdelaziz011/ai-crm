import type { ConversationState } from "@workspace/ai-conversation";
import type { Tool, ToolExecutionContext } from "./tool-contract.js";
import type { RestaurantOrderToolPorts } from "./restaurant-order-ports.js";
import {
  RESTAURANT_BROWSE_MENU_TOOL_KEY,
  RESTAURANT_CART_ADD_ITEM_TOOL_KEY,
  RESTAURANT_CART_REMOVE_ITEM_TOOL_KEY,
  RESTAURANT_CART_SUMMARY_TOOL_KEY,
  RESTAURANT_CART_UPDATE_ITEM_TOOL_KEY,
  RESTAURANT_CANCEL_ORDER_TOOL_KEY,
  RESTAURANT_CHECK_DELIVERY_COVERAGE_TOOL_KEY,
  RESTAURANT_CHECK_ITEM_AVAILABILITY_TOOL_KEY,
  RESTAURANT_COLLECT_LOCATION_TOOL_KEY,
  RESTAURANT_CONFIRM_ORDER_TOOL_KEY,
  RESTAURANT_FIND_CUSTOMER_ORDERS_TOOL_KEY,
  RESTAURANT_GET_MENU_IMAGES_TOOL_KEY,
  RESTAURANT_GET_MENU_ITEM_TOOL_KEY,
  RESTAURANT_GET_ORDER_STATUS_TOOL_KEY,
  RESTAURANT_GET_ORDERING_CONTEXT_TOOL_KEY,
  RESTAURANT_LIST_BRANCHES_TOOL_KEY,
  RESTAURANT_MAX_LINE_QUANTITY,
  RESTAURANT_READ_CUSTOMER_PROFILE_TOOL_KEY,
  RESTAURANT_READ_PAYMENT_CONFIGURATION_TOOL_KEY,
  RESTAURANT_READ_PAYMENT_STATUS_TOOL_KEY,
  RESTAURANT_RESOLVE_FULFILLMENT_BRANCH_TOOL_KEY,
  RESTAURANT_PRESENT_ORDER_SUMMARY_TOOL_KEY,
  RESTAURANT_CREATE_PAYMENT_LINK_TOOL_KEY,
  RESTAURANT_SEND_PAYMENT_LINK_TOOL_KEY,
  RESTAURANT_SEARCH_MENU_TOOL_KEY,
  RESTAURANT_SELECT_BRANCH_TOOL_KEY,
  RESTAURANT_SET_FULFILLMENT_TOOL_KEY,
  RESTAURANT_SET_GUEST_CONTACT_TOOL_KEY,
  RESTAURANT_SET_LANGUAGE_TOOL_KEY,
  RESTAURANT_LIST_SAVED_ADDRESSES_TOOL_KEY,
  RESTAURANT_SELECT_SAVED_ADDRESS_TOOL_KEY,
  RESTAURANT_SAVE_CUSTOMER_ADDRESS_TOOL_KEY,
  RESTAURANT_UPDATE_CUSTOMER_ADDRESS_TOOL_KEY,
  RESTAURANT_SET_DEFAULT_ADDRESS_TOOL_KEY,
  RESTAURANT_REORDER_PREVIOUS_ORDER_TOOL_KEY,
} from "./restaurant-order-tool-definitions.js";
import {
  addRestaurantCartItem,
  browseRestaurantMenu,
  cancelRestaurantOrder,
  checkRestaurantDeliveryCoverage,
  checkRestaurantItemAvailability,
  collectRestaurantLocation,
  confirmRestaurantOrder,
  createRestaurantPaymentLink,
  findRestaurantCustomerOrders,
  listRestaurantSavedAddresses,
  selectRestaurantSavedAddress,
  saveRestaurantCustomerAddress,
  updateRestaurantCustomerAddress,
  setRestaurantDefaultAddress,
  reorderRestaurantPreviousOrder,
  getRestaurantMenuImages,
  getRestaurantMenuItem,
  getRestaurantOrderStatus,
  getRestaurantOrderingContext,
  listRestaurantBranches,
  presentRestaurantOrderSummary,
  readRestaurantCustomerProfile,
  readRestaurantPaymentConfiguration,
  readRestaurantPaymentStatus,
  removeRestaurantCartItem,
  resolveRestaurantFulfillmentBranch,
  sendRestaurantPaymentLink,
  searchRestaurantMenu,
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
      const result = await run(conversationRef(context), withoutNulls(input));
      console.info("[restaurant-order] tool execution", {
        companyId: context.companyId,
        conversationId: context.conversationId,
        success: result.success !== false,
        code: result.code ?? null,
      });
      return result;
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
      { branchId: { type: "string" }, branchName: { type: "string" }, branchNumber: { type: "number" }, customerConfirmedSwitch: { type: "boolean" } },
      [],
      (ref, input) =>
        selectRestaurantBranch(ports, {
          ...ref,
          branchId: optionalText(input.branchId),
          branchName: optionalText(input.branchName),
          branchNumber: typeof input.branchNumber === "number" ? input.branchNumber : null,
          customerConfirmedSwitch: input.customerConfirmedSwitch === true,
        }),
    ),
    [RESTAURANT_BROWSE_MENU_TOOL_KEY]: restaurantTool(
      { categoryId: { type: "string" }, query: { type: "string" }, offset: { type: "number" }, limit: { type: "number" } },
      [],
      (ref, input) =>
        browseRestaurantMenu(ports, {
          ...ref,
          categoryId: optionalText(input.categoryId),
          query: optionalText(input.query),
          offset: typeof input.offset === "number" ? input.offset : null,
          limit: typeof input.limit === "number" ? input.limit : null,
        }),
    ),
    [RESTAURANT_GET_MENU_IMAGES_TOOL_KEY]: restaurantTool({}, [], (ref) =>
      getRestaurantMenuImages(ports, ref),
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
        deliveryLatitude: { type: "number" },
        deliveryLongitude: { type: "number" },
      },
      ["method"],
      (ref, input) => {
        const method = text(input.method);
        if (method !== "pickup" && method !== "delivery") {
          throw new ToolInputValidationError("method must be pickup or delivery.");
        }
        const latitude = typeof input.deliveryLatitude === "number" ? input.deliveryLatitude : null;
        const longitude = typeof input.deliveryLongitude === "number" ? input.deliveryLongitude : null;
        return setRestaurantFulfillment(ports, {
          ...ref,
          method,
          deliveryZoneId: optionalText(input.deliveryZoneId),
          deliveryAddress: optionalText(input.deliveryAddress),
          deliveryCity: optionalText(input.deliveryCity),
          deliveryLatitude: latitude,
          deliveryLongitude: longitude,
        });
      },
    ),
    [RESTAURANT_SET_GUEST_CONTACT_TOOL_KEY]: restaurantTool(
      { name: { type: "string" }, phone: { type: "string" }, email: { type: "string" }, deliveryAddress: { type: "string" } },
      [],
      (ref, input) =>
        setRestaurantGuestContact(ports, {
          ...ref,
          name: optionalText(input.name),
          phone: optionalText(input.phone),
          email: optionalText(input.email),
          deliveryAddress: optionalText(input.deliveryAddress),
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
          paymentMethod:
            input.paymentMethod === "online" ? "online" : input.paymentMethod === "cash" ? "cash" : null,
        }),
    ),
    [RESTAURANT_CHECK_DELIVERY_COVERAGE_TOOL_KEY]: restaurantTool(
      { latitude: { type: "number" }, longitude: { type: "number" } },
      ["latitude", "longitude"],
      (ref, input) => {
        if (typeof input.latitude !== "number" || typeof input.longitude !== "number") {
          throw new ToolInputValidationError("latitude and longitude are required.");
        }
        return checkRestaurantDeliveryCoverage(ports, {
          ...ref,
          latitude: input.latitude,
          longitude: input.longitude,
        });
      },
    ),
    [RESTAURANT_GET_ORDER_STATUS_TOOL_KEY]: restaurantTool(
      { orderId: { type: "string" } },
      [],
      (ref, input) => getRestaurantOrderStatus(ports, { ...ref, orderId: optionalText(input.orderId) }),
    ),
    [RESTAURANT_FIND_CUSTOMER_ORDERS_TOOL_KEY]: restaurantTool({}, [], (ref) =>
      findRestaurantCustomerOrders(ports, ref),
    ),
    [RESTAURANT_LIST_SAVED_ADDRESSES_TOOL_KEY]: restaurantTool({}, [], (ref) =>
      listRestaurantSavedAddresses(ports, ref),
    ),
    [RESTAURANT_SELECT_SAVED_ADDRESS_TOOL_KEY]: restaurantTool(
      { addressId: { type: "string" } },
      ["addressId"],
      (ref, input) => selectRestaurantSavedAddress(ports, { ...ref, addressId: text(input.addressId) }),
    ),
    [RESTAURANT_SAVE_CUSTOMER_ADDRESS_TOOL_KEY]: restaurantTool(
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
      (ref, input) => saveRestaurantCustomerAddress(ports, {
        ...ref,
        saveForFuture: input.saveForFuture === true,
        makeDefault: input.makeDefault === true,
        customerConfirmedDefault: input.customerConfirmedDefault === true,
        address: {
          country: optionalText(input.country),
          city: optionalText(input.city),
          area: optionalText(input.area),
          street: optionalText(input.street),
          buildingNumber: optionalText(input.buildingNumber),
          floor: optionalText(input.floor),
          apartment: optionalText(input.apartment),
          landmark: optionalText(input.landmark),
          label: optionalText(input.label),
          addressLine: optionalText(input.addressLine),
          latitude: typeof input.latitude === "number" ? input.latitude : null,
          longitude: typeof input.longitude === "number" ? input.longitude : null,
        },
      }),
    ),
    [RESTAURANT_UPDATE_CUSTOMER_ADDRESS_TOOL_KEY]: restaurantTool(
      { addressId: { type: "string" }, street: { type: "string" }, latitude: { type: "number" }, longitude: { type: "number" } },
      ["addressId"],
      (ref, input) => updateRestaurantCustomerAddress(ports, {
        ...ref,
        addressId: text(input.addressId),
        address: input,
      }),
    ),
    [RESTAURANT_SET_DEFAULT_ADDRESS_TOOL_KEY]: restaurantTool(
      { addressId: { type: "string" }, customerConfirmed: { type: "boolean" } },
      ["addressId", "customerConfirmed"],
      (ref, input) => setRestaurantDefaultAddress(ports, {
        ...ref,
        addressId: text(input.addressId),
        customerConfirmed: input.customerConfirmed === true,
      }),
    ),
    [RESTAURANT_REORDER_PREVIOUS_ORDER_TOOL_KEY]: restaurantTool(
      { orderId: { type: "string" }, replaceCartConfirmed: { type: "boolean" }, keepAvailableOnly: { type: "boolean" } },
      [],
      (ref, input) => reorderRestaurantPreviousOrder(ports, {
        ...ref,
        orderId: optionalText(input.orderId),
        replaceCartConfirmed: input.replaceCartConfirmed === true,
        keepAvailableOnly: input.keepAvailableOnly === true,
      }),
    ),
    [RESTAURANT_CANCEL_ORDER_TOOL_KEY]: restaurantTool(
      { orderId: { type: "string" }, customerConfirmed: { type: "boolean" } },
      ["orderId", "customerConfirmed"],
      (ref, input) =>
        cancelRestaurantOrder(ports, {
          ...ref,
          orderId: text(input.orderId),
          customerConfirmed: input.customerConfirmed === true,
        }),
    ),
    [RESTAURANT_SEARCH_MENU_TOOL_KEY]: restaurantTool(
      { query: { type: "string" } },
      ["query"],
      (ref, input) => searchRestaurantMenu(ports, { ...ref, query: text(input.query) }),
    ),
    [RESTAURANT_CHECK_ITEM_AVAILABILITY_TOOL_KEY]: restaurantTool(
      { productId: { type: "string" } },
      ["productId"],
      (ref, input) => checkRestaurantItemAvailability(ports, { ...ref, productId: text(input.productId) }),
    ),
    [RESTAURANT_COLLECT_LOCATION_TOOL_KEY]: restaurantTool(
      {
        latitude: { type: "number" },
        longitude: { type: "number" },
        address: { type: "string" },
        confirmLocation: { type: "boolean" },
        rejectLocation: { type: "boolean" },
      },
      [],
      (ref, input) =>
        collectRestaurantLocation(ports, {
          ...ref,
          latitude: typeof input.latitude === "number" ? input.latitude : null,
          longitude: typeof input.longitude === "number" ? input.longitude : null,
          address: optionalText(input.address),
          confirmLocation: input.confirmLocation === true,
          rejectLocation: input.rejectLocation === true,
        }),
    ),
    [RESTAURANT_READ_CUSTOMER_PROFILE_TOOL_KEY]: restaurantTool({}, [], (ref) =>
      readRestaurantCustomerProfile(ports, ref),
    ),
    [RESTAURANT_RESOLVE_FULFILLMENT_BRANCH_TOOL_KEY]: restaurantTool(
      { method: { type: "string" }, latitude: { type: "number" }, longitude: { type: "number" } },
      ["method", "latitude", "longitude"],
      (ref, input) => {
        const method = text(input.method);
        if (method !== "pickup" && method !== "delivery") {
          throw new ToolInputValidationError("method must be pickup or delivery.");
        }
        if (typeof input.latitude !== "number" || typeof input.longitude !== "number") {
          throw new ToolInputValidationError("latitude and longitude are required.");
        }
        return resolveRestaurantFulfillmentBranch(ports, {
          ...ref,
          method,
          latitude: input.latitude,
          longitude: input.longitude,
        });
      },
    ),
    [RESTAURANT_PRESENT_ORDER_SUMMARY_TOOL_KEY]: restaurantTool(
      { paymentMethod: { type: "string" } },
      ["paymentMethod"],
      (ref, input) =>
        presentRestaurantOrderSummary(ports, {
          ...ref,
          paymentMethod: input.paymentMethod === "online" ? "online" : input.paymentMethod === "cash" ? "cash" : null,
        }),
    ),
    [RESTAURANT_READ_PAYMENT_CONFIGURATION_TOOL_KEY]: restaurantTool({}, [], (ref) =>
      readRestaurantPaymentConfiguration(ports, ref),
    ),
    [RESTAURANT_CREATE_PAYMENT_LINK_TOOL_KEY]: restaurantTool(
      { orderId: { type: "string" } },
      [],
      (ref, input) => createRestaurantPaymentLink(ports, { ...ref, orderId: optionalText(input.orderId) }),
    ),
    [RESTAURANT_SEND_PAYMENT_LINK_TOOL_KEY]: restaurantTool(
      { orderId: { type: "string" } },
      [],
      (ref, input) => sendRestaurantPaymentLink(ports, { ...ref, orderId: optionalText(input.orderId) }),
    ),
    [RESTAURANT_READ_PAYMENT_STATUS_TOOL_KEY]: restaurantTool(
      { orderId: { type: "string" } },
      [],
      (ref, input) => readRestaurantPaymentStatus(ports, { ...ref, orderId: optionalText(input.orderId) }),
    ),
  };
}
