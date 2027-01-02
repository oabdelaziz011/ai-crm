import { CREATE_CUSTOMER_LLM_TOOL_DEFINITION, CREATE_CUSTOMER_TOOL_KEY } from "./tools/create-customer-tool-definition.js";
import {
  ADD_TICKET_COMMENT_LLM,
  ASSIGN_TICKET_LLM,
  CHANGE_TICKET_PRIORITY_LLM,
  CHANGE_TICKET_STATUS_LLM,
  CLOSE_TICKET_LLM,
  CREATE_TICKET_LLM,
  SEARCH_TICKET_LLM,
  UPDATE_TICKET_LLM,
} from "./tools/ticket-tool-definitions.js";
import {
  ASSIGN_LEAD_LLM,
  CONVERT_LEAD_LLM,
  CREATE_LEAD_LLM,
  CREATE_LEAD_TOOL_KEY,
  MERGE_LEAD_LLM,
  QUALIFY_LEAD_LLM,
  SCORE_LEAD_LLM,
  SEARCH_LEAD_LLM,
  SUGGEST_NEXT_ACTION_LLM,
  UPDATE_LEAD_LLM,
} from "./tools/lead-tool-definitions.js";
import {
  RESTAURANT_BROWSE_MENU_LLM,
  RESTAURANT_CART_ADD_ITEM_LLM,
  RESTAURANT_CART_REMOVE_ITEM_LLM,
  RESTAURANT_CART_SUMMARY_LLM,
  RESTAURANT_CART_UPDATE_ITEM_LLM,
  RESTAURANT_CANCEL_ORDER_LLM,
  RESTAURANT_CHECK_DELIVERY_COVERAGE_LLM,
  RESTAURANT_CHECK_ITEM_AVAILABILITY_LLM,
  RESTAURANT_COLLECT_LOCATION_LLM,
  RESTAURANT_CONFIRM_ORDER_LLM,
  RESTAURANT_FIND_CUSTOMER_ORDERS_LLM,
  RESTAURANT_GET_MENU_IMAGES_LLM,
  RESTAURANT_GET_MENU_ITEM_LLM,
  RESTAURANT_GET_ORDER_STATUS_LLM,
  RESTAURANT_GET_ORDERING_CONTEXT_LLM,
  RESTAURANT_LIST_BRANCHES_LLM,
  RESTAURANT_READ_CUSTOMER_PROFILE_LLM,
  RESTAURANT_READ_PAYMENT_CONFIGURATION_LLM,
  RESTAURANT_READ_PAYMENT_STATUS_LLM,
  RESTAURANT_LIST_SAVED_ADDRESSES_LLM,
  RESTAURANT_SELECT_SAVED_ADDRESS_LLM,
  RESTAURANT_SAVE_CUSTOMER_ADDRESS_LLM,
  RESTAURANT_UPDATE_CUSTOMER_ADDRESS_LLM,
  RESTAURANT_SET_DEFAULT_ADDRESS_LLM,
  RESTAURANT_REORDER_PREVIOUS_ORDER_LLM,
  RESTAURANT_RESOLVE_FULFILLMENT_BRANCH_LLM,
  RESTAURANT_PRESENT_ORDER_SUMMARY_LLM,
  RESTAURANT_CREATE_PAYMENT_LINK_LLM,
  RESTAURANT_SEND_PAYMENT_LINK_LLM,
  RESTAURANT_SEARCH_MENU_LLM,
  RESTAURANT_SELECT_BRANCH_LLM,
  RESTAURANT_SET_FULFILLMENT_LLM,
  RESTAURANT_SET_GUEST_CONTACT_LLM,
  RESTAURANT_SET_LANGUAGE_LLM,
  type RestaurantLlmToolDefinition,
} from "./tools/restaurant-order-tool-definitions.js";

export type ToolClassification =
  | "production_ready"
  | "read_only"
  | "mock"
  | "requires_confirmation";

export type LlmFunctionToolDefinition = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

export type ToolRegistryEntry = {
  key: string;
  displayName: string;
  category: string;
  classification: ToolClassification;
  handlerSource: "builtin_mock" | "create_customer" | "crm_agent" | "scheduling_agent" | "ticket_agent" | "lead_agent" | "handoff_agent" | "workflow_transfer" | "product_agent" | "quote_agent" | "sales_order_agent" | "restaurant_order_agent";
  description: string;
  requiredPermissions: string[];
  llmDefinition?: LlmFunctionToolDefinition;
  exclusionReason?: string;
};

const SEARCH_CUSTOMER_LLM: LlmFunctionToolDefinition = {
  type: "function",
  function: {
    name: "search_customer",
    description:
      "Search CRM customers by name, email, phone, or inactivity window. Read-only — never creates or updates records.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Name, email, or phone search term" },
        inactiveDays: { type: "number", description: "Optional: customers inactive for this many days" },
      },
      additionalProperties: false,
    },
  },
};

const UPDATE_CUSTOMER_LLM: LlmFunctionToolDefinition = {
  type: "function",
  function: {
    name: "update_customer",
    description:
      "Update a single field on an existing CRM customer. Requires customerId, field name, and new value. For phone updates, prefer E.164 (+...) or supply ISO-2 region for local numbers — never invent country from company/locale.",
    parameters: {
      type: "object",
      properties: {
        customerId: { type: "string" },
        field: { type: "string", description: "Field to update (e.g. name, phone, email)" },
        value: { type: "string", description: "New value for the field" },
        region: {
          type: "string",
          description: "Optional ISO-3166-1 alpha-2 when field=phone and value is a local/national number",
        },
      },
      required: ["customerId", "field", "value"],
      additionalProperties: false,
    },
  },
};

const KNOWLEDGE_SEARCH_LLM: LlmFunctionToolDefinition = {
  type: "function",
  function: {
    name: "knowledge_search",
    description:
      "Search company knowledge base for policies, FAQs, and procedures. Read-only hybrid/keyword retrieval.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Natural language search query" },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
};

const INVOICE_SEARCH_LLM: LlmFunctionToolDefinition = {
  type: "function",
  function: {
    name: "invoice_search",
    description: "Search customer invoices. Read-only. Optionally filter by status or overdue only.",
    parameters: {
      type: "object",
      properties: {
        status: { type: "string", description: "Invoice status filter" },
        overdueOnly: { type: "boolean", description: "When true, return only overdue invoices" },
      },
      additionalProperties: false,
    },
  },
};

const BOOKING_SEARCH_LLM: LlmFunctionToolDefinition = {
  type: "function",
  function: {
    name: "booking_search",
    description:
      "CRM booking history for the trusted conversation customer only (read-only). Use for سجل الحجوزات / booking history / CRM history / past appointments overview. Do NOT use for cancel, reschedule, check-in, check-out, or phone-based operational lookup — those use search_bookings. Requires the conversation to already have a trusted customer (after phone lookup / search_customer).",
    parameters: {
      type: "object",
      properties: {
        customerId: {
          type: "string",
          description: "Ignored for authorization — trusted conversation customer only",
        },
        daysBack: { type: "number", description: "How many days back to search (default 30)" },
      },
      additionalProperties: false,
    },
  },
};

const SEARCH_AVAILABILITY_LLM: LlmFunctionToolDefinition = {
  type: "function",
  function: {
    name: "search_availability",
    description:
      "Search real bookable appointment availability for a service and return a list of open dates/time slots (المواعيد المتاحة). Use when the customer asks what times are open on a date or across several days. Do NOT use for أقرب موعد / earliest / next available — call find_next_available for that intent. Read-only.",
    parameters: {
      type: "object",
      properties: {
        serviceId: { type: "string", description: "Scheduling service UUID" },
        resourceId: { type: "string", description: "Optional specific resource UUID" },
        branchId: { type: "string", description: "Optional branch UUID filter" },
        date: { type: "string", description: "Optional YYYY-MM-DD date for slot results" },
        daysAhead: {
          type: "number",
          description:
            "Days to scan when date is omitted (default 7, min 1, max 90). Omit when date is set. Never pass 0.",
        },
      },
      required: ["serviceId"],
      additionalProperties: false,
    },
  },
};

const FIND_NEXT_AVAILABLE_LLM: LlmFunctionToolDefinition = {
  type: "function",
  function: {
    name: "find_next_available",
    description:
      "Find the single earliest/next real bookable appointment slot for a service (أقرب موعد / earliest available / next available). Skips unavailable dates and returns one slot with resource, date, and time. Read-only. Prefer this over search_availability when the customer asks for the nearest appointment rather than a date list.",
    parameters: {
      type: "object",
      properties: {
        serviceId: { type: "string", description: "Scheduling service UUID" },
        resourceId: { type: "string", description: "Optional specific resource UUID" },
        branchId: { type: "string", description: "Optional branch UUID filter" },
        daysAhead: { type: "number", description: "Days to scan (default 7, min 1, max 90)" },
      },
      required: ["serviceId"],
      additionalProperties: false,
    },
  },
};

const RECOMMEND_APPOINTMENT_LLM: LlmFunctionToolDefinition = {
  type: "function",
  function: {
    name: "recommend_appointment",
    description:
      "Recommend ranked appointment options for a service using scheduling intelligence. Supports preferred resource, branch, date, and time. Returns top recommendations plus alternatives when the preferred choice is unavailable. Read-only.",
    parameters: {
      type: "object",
      properties: {
        serviceId: { type: "string", description: "Scheduling service UUID" },
        preferredResourceId: { type: "string", description: "Optional preferred resource UUID" },
        preferredBranchId: { type: "string", description: "Optional preferred branch UUID" },
        preferredDate: { type: "string", description: "Optional preferred date YYYY-MM-DD" },
        preferredTime: { type: "string", description: "Optional preferred local time HH:mm" },
        daysAhead: { type: "number", description: "Days to scan (default 7, min 1, max 90)" },
      },
      required: ["serviceId"],
      additionalProperties: false,
    },
  },
};

const CREATE_BOOKING_LLM: LlmFunctionToolDefinition = {
  type: "function",
  function: {
    name: "create_booking",
    description:
      "Create a confirmed scheduling booking for a customer, service, resource, and slot. Persists to canonical scheduling tables only. For sales product demos use create_demo_booking instead.",
    parameters: {
      type: "object",
      properties: {
        customerId: { type: "string", description: "CRM customer UUID" },
        serviceId: { type: "string", description: "Scheduling service UUID" },
        resourceId: { type: "string", description: "Scheduling resource UUID" },
        date: { type: "string", description: "Appointment date YYYY-MM-DD" },
        slotStart: { type: "string", description: "Local start time HH:mm" },
        branchId: { type: "string", description: "Optional branch UUID" },
        notes: { type: "string", description: "Optional booking notes" },
      },
      required: ["customerId", "serviceId", "resourceId", "date", "slotStart"],
      additionalProperties: false,
    },
  },
};

const LIST_DEMO_TYPES_LLM: LlmFunctionToolDefinition = {
  type: "function",
  function: {
    name: "list_demo_types",
    description:
      "List sales demo types. Call this when the customer wants a demo and the demo service id is unknown. Never ask the customer for a UUID. Never use clinic services for product demos.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
};

const SEARCH_DEMO_AVAILABILITY_LLM: LlmFunctionToolDefinition = {
  type: "function",
  function: {
    name: "search_demo_availability",
    description:
      "Search availability for a sales demo service only. Rejects clinic/operational service IDs.",
    parameters: {
      type: "object",
      properties: {
        serviceId: { type: "string", description: "Sales demo service UUID" },
        resourceId: { type: "string" },
        branchId: { type: "string" },
        date: { type: "string" },
        daysAhead: { type: "number" },
      },
      required: ["serviceId"],
      additionalProperties: false,
    },
  },
};

const FIND_NEXT_DEMO_LLM: LlmFunctionToolDefinition = {
  type: "function",
  function: {
    name: "find_next_demo",
    description: "Find the earliest available sales demo slot for a demo service.",
    parameters: {
      type: "object",
      properties: {
        serviceId: { type: "string" },
        resourceId: { type: "string" },
        branchId: { type: "string" },
        daysAhead: { type: "number" },
      },
      required: ["serviceId"],
      additionalProperties: false,
    },
  },
};

const CREATE_DEMO_BOOKING_LLM: LlmFunctionToolDefinition = {
  type: "function",
  function: {
    name: "create_demo_booking",
    description:
      "Book a sales demo once the demo service, date, and start time are known. Do not ask for or invent a customer id, lead id, time, or confirmation number — the server uses the trusted conversation customer, or the conversation's CRM lead when no customer exists yet. Never call create_customer just to book a demo. resourceId is optional. Call once. After success, a human continues and you stop selling. If booking or handoff is unconfirmed, say so and do not book again. Do not use create_booking for demos.",
    parameters: {
      type: "object",
      properties: {
        customerId: { type: "string", description: "Omit. The server uses the trusted conversation customer." },
        leadId: { type: "string", description: "Omit. The server uses the trusted conversation lead when there is no customer." },
        serviceId: { type: "string", description: "Sales demo service id from list_demo_types" },
        resourceId: { type: "string", description: "Optional; auto-assigned when omitted" },
        date: { type: "string", description: "Calendar date YYYY-MM-DD resolved from the supplied current date. Ask if missing. Do not guess a year." },
        slotStart: { type: "string", description: "Requested start time. Ask the customer if missing." },
        branchId: { type: "string" },
        notes: { type: "string" },
        clientRequestId: { type: "string" },
      },
      required: ["serviceId", "date", "slotStart"],
      additionalProperties: false,
    },
  },
};

const SEARCH_BOOKINGS_LLM: LlmFunctionToolDefinition = {
  type: "function",
  function: {
    name: "search_bookings",
    description:
      "Operational scheduling booking lookup by patient phone or trusted conversation customer. REQUIRED when the customer sends a phone to look up bookings, or wants to cancel/reschedule/check-in/check-out and needs a selectable booking list. Pass purpose=\"cancel\" for cancellation flows. Never stay silent — use customerFacingMessage. When purpose is cancel and multiple bookings exist, ask which one; do NOT cancel yet. Do NOT use for CRM booking-history / سجل الحجوزات — that is booking_search.",
    parameters: {
      type: "object",
      properties: {
        customerId: { type: "string", description: "Ignored — do not use for ownership" },
        phone: {
          type: "string",
          description: "Patient mobile number to look up bookings for (preferred when the customer sends a phone)",
        },
        daysBack: { type: "number", description: "Days of history to include (default 30, or 90 with phone)" },
        purpose: {
          type: "string",
          description: 'Use "cancel" when helping cancel an appointment; otherwise omit or "list".',
        },
      },
      additionalProperties: false,
    },
  },
};

const RESCHEDULE_BOOKING_LLM: LlmFunctionToolDefinition = {
  type: "function",
  function: {
    name: "reschedule_booking",
    description: "Reschedule an existing booking to a new date and time slot.",
    parameters: {
      type: "object",
      properties: {
        bookingId: { type: "string", description: "Booking UUID" },
        date: { type: "string", description: "New appointment date YYYY-MM-DD" },
        slotStart: { type: "string", description: "New local start time HH:mm" },
        reason: { type: "string", description: "Optional reschedule reason" },
      },
      required: ["bookingId", "date", "slotStart"],
      additionalProperties: false,
    },
  },
};

const CANCEL_BOOKING_LLM: LlmFunctionToolDefinition = {
  type: "function",
  function: {
    name: "cancel_booking",
    description:
      "Cancel one existing booking AFTER the customer clearly selected it (list number or BK- reference from search_bookings). Prefer bookingReference (BK-…) when that is what the customer sent. Never cancel without a selection.",
    parameters: {
      type: "object",
      properties: {
        bookingId: { type: "string", description: "Booking UUID of the selected appointment" },
        bookingReference: {
          type: "string",
          description: "Customer-facing booking number like BK-000025",
        },
        reason: { type: "string", description: "Optional cancellation reason" },
        phone: {
          type: "string",
          description: "Patient mobile used to authorize cancel when needed",
        },
      },
      additionalProperties: false,
    },
  },
};

const CHECK_IN_LLM: LlmFunctionToolDefinition = {
  type: "function",
  function: {
    name: "check_in",
    description:
      "Check in a customer for their scheduled booking. Prefer bookingId UUID, or bookingReference (BK-…) with patient phone when trusted customer is not yet linked.",
    parameters: {
      type: "object",
      properties: {
        bookingId: { type: "string", description: "Booking UUID" },
        bookingReference: { type: "string", description: "Booking confirmation like BK-000035" },
        phone: { type: "string", description: "Patient mobile used to prove ownership when needed" },
        roomId: { type: "string", description: "Optional room UUID" },
      },
      additionalProperties: false,
    },
  },
};

const CHECK_OUT_LLM: LlmFunctionToolDefinition = {
  type: "function",
  function: {
    name: "check_out",
    description:
      "Check out a customer after their appointment. Prefer bookingId UUID, or bookingReference (BK-…) with patient phone when trusted customer is not yet linked.",
    parameters: {
      type: "object",
      properties: {
        bookingId: { type: "string", description: "Booking UUID" },
        bookingReference: { type: "string", description: "Booking confirmation like BK-000035" },
        phone: { type: "string", description: "Patient mobile used to prove ownership when needed" },
      },
      additionalProperties: false,
    },
  },
};

const RETURN_TO_AI_LLM: LlmFunctionToolDefinition = {
  type: "function",
  function: {
    name: "return_to_ai",
    description: "Return a human-handled conversation back to the AI employee after resolution.",
    parameters: {
      type: "object",
      properties: {
        reason: { type: "string", description: "Why the conversation is returning to AI" },
      },
      required: ["reason"],
      additionalProperties: false,
    },
  },
};

const ESCALATE_TO_HUMAN_LLM: LlmFunctionToolDefinition = {
  type: "function",
  function: {
    name: "escalate_to_human",
    description: "Escalate the active conversation to a human agent using the handoff platform.",
    parameters: {
      type: "object",
      properties: {
        reason: { type: "string" },
        triggerCode: { type: "string" },
        targetQueueId: { type: "string" },
      },
      required: ["reason"],
      additionalProperties: false,
    },
  },
};

const QUEUE_HANDOFF_LLM: LlmFunctionToolDefinition = {
  type: "function",
  function: {
    name: "queue_handoff",
    description: "Place the active conversation into a human handoff queue.",
    parameters: {
      type: "object",
      properties: {
        queueId: { type: "string" },
        reason: { type: "string" },
      },
      required: ["queueId", "reason"],
      additionalProperties: false,
    },
  },
};

const TRANSFER_TO_WORKFLOW_LLM: LlmFunctionToolDefinition = {
  type: "function",
  function: {
    name: "transfer_to_workflow",
    description:
      "Hand this messaging thread to the configured automation workflow (for example booking). Call when the customer asks for a structured flow such as booking, choosing from lists, or completing a multi-step process. After success, reply using customerFacingMessage from the tool result.",
    parameters: {
      type: "object",
      properties: {
        reason: {
          type: "string",
          description: "Why the customer needs the workflow, in short form",
        },
        flowId: {
          type: "string",
          description: "Optional flow id; defaults to the employee transferable flow",
        },
      },
      required: ["reason"],
      additionalProperties: false,
    },
  },
};

const FIND_DUPLICATES_LLM: LlmFunctionToolDefinition = {
  type: "function",
  function: {
    name: "find_duplicate_customers",
    description:
      "Detect duplicate CRM profiles grouped by matching phone or email. Read-only — does not merge records.",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
};

const SEARCH_PRODUCTS_LLM = {
  type: "function",
  function: {
    name: "search_products",
    description:
      "REQUIRED before stating a published price, exact specification, availability, or comparison. Read-only search of this company's active catalog. Do not answer those facts from earlier prompt text. General company knowledge that is not a current catalog fact does not need this tool. Returns at most 5 matches. Only describe returned products. If price.status is not_listed, tell the customer the price is not confirmed — never show not_listed or the words Not listed, and never call it free. Never claim stock, variants, warranty, delivery, or discounts. Pass a short product query (name, brand, SKU, or product type). Strip buying filler (عايز/اشتري/want/buy). If nothing matches, say it is not in the catalog — never invent products.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Short product name, brand, SKU, or type from the customer — not the full chat sentence",
        },
        categoryId: { type: "string", description: "Optional category id returned by a previous search_products result" },
        limit: { type: "number", description: "Maximum results (1-5, default 5)" },
      },
      additionalProperties: false,
    },
  },
} as const;

const GET_PRODUCT_DETAILS_LLM = {
  type: "function",
  function: {
    name: "get_product_details",
    description:
      "REQUIRED for exact specifications or a comparison once productIds are known from search_products. Read-only, 1 to 3 products. Only state fields in the result. If price.status is not_listed, say the price is not confirmed. Never show not_listed or Not listed. Do not invent variants, warranty, delivery, or stock.",
    parameters: {
      type: "object",
      properties: {
        productIds: {
          type: "array",
          items: { type: "string" },
          maxItems: 3,
          description: "1 to 3 productId values returned by search_products",
        },
      },
      required: ["productIds"],
      additionalProperties: false,
    },
  },
} as const;

const CREATE_DRAFT_QUOTE_LLM = {
  type: "function",
  function: {
    name: "create_draft_quote",
    description:
      "Create an INTERNAL draft quote when the customer explicitly asks for a quotation and the product is known from search_products. Quantity defaults to 1; ask only if they want more than one. Draft only: never sends, approves, orders, or takes payment. Do not invent prices. On success, say only that a draft was prepared for the team, then call request_send_quote.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Optional draft title" },
        quantity: { type: "number", description: "Optional quantity (1-100, default 1). No discounts." },
        productId: {
          type: "string",
          description: "Optional productId; must match verified product interest on the lead",
        },
      },
      additionalProperties: false,
    },
  },
} as const;

const REQUEST_SEND_QUOTE_LLM = {
  type: "function",
  function: {
    name: "request_send_quote",
    description:
      "Queue human approval to send a draft quote. Does NOT send it. Call after create_draft_quote when the customer asked for a quotation. Human approval is the default. Never say the quote was approved or sent unless a later delivery status says sent.",
    parameters: {
      type: "object",
      properties: {
        quoteId: { type: "string", description: "Optional quote id; defaults to the conversation draft" },
        channel: {
          type: "string",
          enum: ["email", "whatsapp"],
          description: "Preferred delivery channel for the human approver (default email)",
        },
      },
      additionalProperties: false,
    },
  },
} as const;

const GET_QUOTE_DELIVERY_STATUS_LLM = {
  type: "function",
  function: {
    name: "get_quote_delivery_status",
    description:
      "Read the real delivery state of a quote from platform records (draft, pending_human_approval, sending, sent, failed). Never invent sent. Use when the customer asks whether the quote was sent.",
    parameters: {
      type: "object",
      properties: {
        quoteId: { type: "string", description: "Optional quote id; defaults to the conversation quote" },
      },
      additionalProperties: false,
    },
  },
} as const;

const VALIDATE_DELIVERY_ZONE_LLM = {
  type: "function",
  function: {
    name: "validate_delivery_zone",
    description:
      "Check whether an enabled company delivery zone covers the customer's governorate and city/area. Returns fee and ETA only from saved zones. Never invent fees or ETAs. Call before previewing or creating a sales order.",
    parameters: {
      type: "object",
      properties: {
        governorate: { type: "string", description: "Customer governorate" },
        zoneName: { type: "string", description: "City or area / delivery zone name" },
      },
      required: ["governorate", "zoneName"],
      additionalProperties: false,
    },
  },
} as const;

const PREVIEW_SALES_ORDER_LLM = {
  type: "function",
  function: {
    name: "preview_sales_order",
    description:
      "Compute subtotal, delivery fee, and total from catalog prices and an enabled delivery zone. Does NOT create an order. Use only when AI order collection is enabled. After preview, summarize and ask the customer to explicitly confirm before create_sales_order.",
    parameters: {
      type: "object",
      properties: {
        items: {
          type: "array",
          description: "Catalog lines [{productId, quantity}]. productId may be catalog UUID or SKU from search_products.",
          items: {
            type: "object",
            properties: {
              productId: {
                type: "string",
                description: "Catalog product UUID or SKU returned by search_products / get_product_details",
              },
              quantity: { type: "number" },
            },
            required: ["productId", "quantity"],
          },
        },
        governorate: { type: "string" },
        zoneName: { type: "string" },
        customerName: { type: "string" },
        customerPhone: { type: "string" },
        deliveryAddress: { type: "string" },
      },
      required: ["items", "governorate", "zoneName", "customerName", "customerPhone"],
      additionalProperties: false,
    },
  },
} as const;

const CREATE_SALES_ORDER_LLM = {
  type: "function",
  function: {
    name: "create_sales_order",
    description:
      "Create a COD sales order ONLY after the customer explicitly confirmed the preview (customerConfirmed=true). Requires AI order collection enabled. Defaults to pending_approval when human approval is required. Include delivery location when required and optional secondary phone. Response includes ETA — tell the customer that window. Never claim paid, shipped, or delivered. Distinct from quote tools.",
    parameters: {
      type: "object",
      properties: {
        customerConfirmed: {
          type: "boolean",
          description: "Must be true only after the customer explicitly confirmed the order summary",
        },
        items: {
          type: "array",
          items: {
            type: "object",
            properties: {
              productId: {
                type: "string",
                description: "Catalog product UUID or SKU returned by search_products / get_product_details",
              },
              quantity: { type: "number" },
            },
            required: ["productId", "quantity"],
          },
        },
        customerName: { type: "string" },
        customerPhone: { type: "string" },
        customerEmail: { type: "string" },
        preferredLanguage: { type: "string" },
        governorate: { type: "string" },
        zoneName: { type: "string" },
        deliveryAddress: { type: "string" },
        deliveryNotes: { type: "string" },
        deliveryLocationUrl: {
          type: "string",
          description: "Maps/share location URL when the customer provided one",
        },
        deliveryLat: { type: "number" },
        deliveryLng: { type: "number" },
        customerSecondaryPhone: {
          type: "string",
          description: "Optional second phone; omit or empty if the customer skipped",
        },
      },
      required: [
        "customerConfirmed",
        "items",
        "customerName",
        "customerPhone",
        "governorate",
        "zoneName",
        "deliveryAddress",
      ],
      additionalProperties: false,
    },
  },
} as const;

const LIST_CUSTOMER_ORDERS_LLM = {
  type: "function",
  function: {
    name: "list_customer_orders",
    description:
      "List this customer's sales orders with current backend statuses (ownership verified by phone/conversation). Use for status questions. Never invent orders or statuses.",
    parameters: {
      type: "object",
      properties: {
        customerPhone: { type: "string" },
        orderNumber: { type: "string" },
      },
      additionalProperties: false,
    },
  },
} as const;

const GET_CUSTOMER_ORDER_STATUS_LLM = {
  type: "function",
  function: {
    name: "get_customer_order_status",
    description:
      "Get the current status of one owned sales order from backend data. Use when the customer asks about a specific order. Never invent status.",
    parameters: {
      type: "object",
      properties: {
        orderId: { type: "string" },
        orderNumber: { type: "string" },
        customerPhone: { type: "string" },
      },
      additionalProperties: false,
    },
  },
} as const;

const LIST_CUSTOMER_ORDERS_FOR_CANCELLATION_LLM = {
  type: "function",
  function: {
    name: "list_customer_orders_for_cancellation",
    description:
      "List this customer's orders for cancellation (ownership verified by phone/conversation). Use when the customer wants to cancel. Never invent orders.",
    parameters: {
      type: "object",
      properties: {
        customerPhone: { type: "string" },
        orderNumber: { type: "string" },
      },
      additionalProperties: false,
    },
  },
} as const;

const GET_ORDER_CANCELLATION_ELIGIBILITY_LLM = {
  type: "function",
  function: {
    name: "get_order_cancellation_eligibility",
    description:
      "Check whether an owned order can be cancelled directly, needs an employee-approved request, is already cancelled, or cannot be cancelled (e.g. delivered).",
    parameters: {
      type: "object",
      properties: {
        orderId: { type: "string" },
        orderNumber: { type: "string" },
        customerPhone: { type: "string" },
      },
      additionalProperties: false,
    },
  },
} as const;

const CONFIRM_ORDER_CANCELLATION_LLM = {
  type: "function",
  function: {
    name: "confirm_order_cancellation",
    description:
      "After explicit customer confirmation only (customerConfirmed=true): directly cancel pending_approval/confirmed orders, or create a pending cancellation request for processing/out_for_delivery. Reason optional. Never claim cancelled unless the tool returns cancellation_completed.",
    parameters: {
      type: "object",
      properties: {
        orderId: { type: "string" },
        customerConfirmed: { type: "boolean" },
        customerPhone: { type: "string" },
        reason: { type: "string", description: "Optional; omit or empty if customer declined to give a reason" },
      },
      required: ["orderId", "customerConfirmed"],
      additionalProperties: false,
    },
  },
} as const;

export const TOOL_REGISTRY: ToolRegistryEntry[] = [
  {
    key: "knowledge_lookup",
    displayName: "Knowledge Lookup",
    category: "knowledge",
    classification: "mock",
    handlerSource: "builtin_mock",
    description: "Returns placeholder knowledge articles.",
    requiredPermissions: ["tools.execute"],
    exclusionReason: "Mock handler — no real retrieval",
  },
  {
    key: "crm_lookup",
    displayName: "CRM Lookup",
    category: "crm",
    classification: "mock",
    handlerSource: "builtin_mock",
    description: "Returns placeholder CRM records.",
    requiredPermissions: ["tools.execute"],
    exclusionReason: "Mock handler — superseded by search_customer",
  },
  {
    key: "customer_profile",
    displayName: "Customer Profile",
    category: "crm",
    classification: "mock",
    handlerSource: "builtin_mock",
    description: "Returns a fake customer profile snapshot.",
    requiredPermissions: ["tools.execute"],
    exclusionReason: "Mock handler — use search_customer instead",
  },
  {
    key: "search_availability",
    displayName: "Search Availability",
    category: "scheduling",
    classification: "read_only",
    handlerSource: "scheduling_agent",
    description: "Production availability search via slot and availability engines.",
    requiredPermissions: ["tools.execute", "availability.search"],
    llmDefinition: SEARCH_AVAILABILITY_LLM,
  },
  {
    key: "find_next_available",
    displayName: "Find Next Available",
    category: "scheduling",
    classification: "read_only",
    handlerSource: "scheduling_agent",
    description: "Returns the first bookable appointment slot within a configurable search window.",
    requiredPermissions: ["tools.execute", "availability.search"],
    llmDefinition: FIND_NEXT_AVAILABLE_LLM,
  },
  {
    key: "recommend_appointment",
    displayName: "Recommend Appointment",
    category: "scheduling",
    classification: "read_only",
    handlerSource: "scheduling_agent",
    description: "Intelligent ranked appointment recommendations with alternative resource and branch suggestions.",
    requiredPermissions: ["tools.execute", "availability.search"],
    llmDefinition: RECOMMEND_APPOINTMENT_LLM,
  },
  {
    key: "create_booking",
    displayName: "Create Booking",
    category: "scheduling",
    classification: "production_ready",
    handlerSource: "scheduling_agent",
    description: "Production booking creation via BookingDomainService.",
    requiredPermissions: ["tools.execute", "bookings.create"],
    llmDefinition: CREATE_BOOKING_LLM,
  },
  {
    key: "list_demo_types",
    displayName: "List Demo Types",
    category: "scheduling",
    classification: "read_only",
    handlerSource: "scheduling_agent",
    description: "List sales_demo scheduling services for product demos.",
    requiredPermissions: ["tools.execute", "availability.search"],
    llmDefinition: LIST_DEMO_TYPES_LLM,
  },
  {
    key: "search_demo_availability",
    displayName: "Search Demo Availability",
    category: "scheduling",
    classification: "read_only",
    handlerSource: "scheduling_agent",
    description: "Availability search restricted to sales_demo services.",
    requiredPermissions: ["tools.execute", "availability.search"],
    llmDefinition: SEARCH_DEMO_AVAILABILITY_LLM,
  },
  {
    key: "find_next_demo",
    displayName: "Find Next Demo",
    category: "scheduling",
    classification: "read_only",
    handlerSource: "scheduling_agent",
    description: "Earliest sales demo slot for a demo service.",
    requiredPermissions: ["tools.execute", "availability.search"],
    llmDefinition: FIND_NEXT_DEMO_LLM,
  },
  {
    key: "create_demo_booking",
    displayName: "Create Demo Booking",
    category: "scheduling",
    classification: "production_ready",
    handlerSource: "scheduling_agent",
    description: "Create sales demo booking with optional auto-assign and idempotency.",
    requiredPermissions: ["tools.execute", "bookings.create"],
    llmDefinition: CREATE_DEMO_BOOKING_LLM,
  },
  {
    key: "search_bookings",
    displayName: "Search Bookings",
    category: "scheduling",
    classification: "read_only",
    handlerSource: "scheduling_agent",
    description: "Search recent bookings via BookingApplicationService.",
    requiredPermissions: ["tools.execute", "bookings.view"],
    llmDefinition: SEARCH_BOOKINGS_LLM,
  },
  {
    key: "reschedule_booking",
    displayName: "Reschedule Booking",
    category: "scheduling",
    classification: "production_ready",
    handlerSource: "scheduling_agent",
    description: "Reschedule an existing booking via BookingApplicationService.",
    requiredPermissions: ["tools.execute", "bookings.edit"],
    llmDefinition: RESCHEDULE_BOOKING_LLM,
  },
  {
    key: "cancel_booking",
    displayName: "Cancel Booking",
    category: "scheduling",
    classification: "production_ready",
    handlerSource: "scheduling_agent",
    description: "Cancel a booking via BookingApplicationService.",
    requiredPermissions: ["tools.execute", "bookings.edit"],
    llmDefinition: CANCEL_BOOKING_LLM,
  },
  {
    key: "check_in",
    displayName: "Check In",
    category: "scheduling",
    classification: "production_ready",
    handlerSource: "scheduling_agent",
    description: "Check in a booking via BookingApplicationService.",
    requiredPermissions: ["tools.execute", "bookings.edit"],
    llmDefinition: CHECK_IN_LLM,
  },
  {
    key: "check_out",
    displayName: "Check Out",
    category: "scheduling",
    classification: "production_ready",
    handlerSource: "scheduling_agent",
    description: "Check out a booking via BookingApplicationService.",
    requiredPermissions: ["tools.execute", "bookings.edit"],
    llmDefinition: CHECK_OUT_LLM,
  },
  {
    key: "booking",
    displayName: "Booking",
    category: "scheduling",
    classification: "mock",
    handlerSource: "builtin_mock",
    description: "Deprecated mock booking handler.",
    requiredPermissions: ["tools.execute"],
    exclusionReason: "Mock write — replaced by create_booking",
  },
  {
    key: "faq",
    displayName: "FAQ",
    category: "knowledge",
    classification: "mock",
    handlerSource: "builtin_mock",
    description: "Returns canned FAQ text.",
    requiredPermissions: ["tools.execute"],
    exclusionReason: "Mock handler — use knowledge_search instead",
  },
  {
    key: "notification",
    displayName: "Notification",
    category: "control",
    classification: "mock",
    handlerSource: "builtin_mock",
    description: "Fake delivered flag — does not send WhatsApp or email.",
    requiredPermissions: ["tools.execute"],
    exclusionReason: "Mock handler — no channel delivery",
  },
  {
    key: "escalation",
    displayName: "Escalation",
    category: "control",
    classification: "mock",
    handlerSource: "builtin_mock",
    description: "Deprecated mock escalation handler.",
    requiredPermissions: ["tools.execute"],
    exclusionReason: "Mock handler — use escalate_to_human instead",
  },
  {
    key: "escalate_to_human",
    displayName: "Escalate To Human",
    category: "handoff",
    classification: "production_ready",
    handlerSource: "handoff_agent",
    description: "Production human handoff escalation via Human Handoff Platform.",
    requiredPermissions: ["tools.execute", "handoff.escalate"],
    llmDefinition: ESCALATE_TO_HUMAN_LLM,
  },
  {
    key: "queue_handoff",
    displayName: "Queue Handoff",
    category: "handoff",
    classification: "production_ready",
    handlerSource: "handoff_agent",
    description: "Queue conversation for human pickup.",
    requiredPermissions: ["tools.execute", "handoff.queue"],
    llmDefinition: QUEUE_HANDOFF_LLM,
  },
  {
    key: "transfer_to_workflow",
    displayName: "Transfer To Workflow",
    category: "automation",
    classification: "production_ready",
    handlerSource: "workflow_transfer",
    description:
      "Hand the messaging thread to a configured automation workflow (AI-first → workflow).",
    requiredPermissions: ["tools.execute"],
    llmDefinition: TRANSFER_TO_WORKFLOW_LLM,
  },
  {
    key: "return_to_ai",
    displayName: "Return To AI",
    category: "handoff",
    classification: "production_ready",
    handlerSource: "handoff_agent",
    description: "Return a human-handled conversation to the AI employee.",
    requiredPermissions: ["tools.execute", "handoff.return_to_ai"],
    llmDefinition: RETURN_TO_AI_LLM,
  },
  {
    key: CREATE_CUSTOMER_TOOL_KEY,
    displayName: "Create Customer",
    category: "crm",
    classification: "production_ready",
    handlerSource: "create_customer",
    description: "Creates a CRM customer with name and phone.",
    requiredPermissions: ["tools.execute", "customers.create"],
    llmDefinition: CREATE_CUSTOMER_LLM_TOOL_DEFINITION,
  },
  {
    key: "search_customer",
    displayName: "Search Customers",
    category: "crm",
    classification: "read_only",
    handlerSource: "crm_agent",
    description: "Search CRM customers by query or inactivity.",
    requiredPermissions: ["tools.execute", "customers.view"],
    llmDefinition: SEARCH_CUSTOMER_LLM,
  },
  {
    key: "update_customer",
    displayName: "Update Customer",
    category: "crm",
    classification: "production_ready",
    handlerSource: "crm_agent",
    description: "Updates one field on an existing customer.",
    requiredPermissions: ["tools.execute", "customers.edit"],
    llmDefinition: UPDATE_CUSTOMER_LLM,
  },
  {
    key: "merge_customers",
    displayName: "Merge Customers",
    category: "crm",
    classification: "requires_confirmation",
    handlerSource: "crm_agent",
    description: "Merges duplicate customers after explicit confirmation.",
    requiredPermissions: ["tools.execute", "customers.edit", "customers.delete"],
    exclusionReason: "Requires explicit user confirmation — agent workflow only",
  },
  {
    key: "import_customers",
    displayName: "Import Customers",
    category: "crm",
    classification: "requires_confirmation",
    handlerSource: "crm_agent",
    description:
      "Bulk imports customers after explicit confirmation. Supports optional defaultRegion (ISO-2) and per-row region; local phones without region are manual_review. Dry-run returns phonePreview.",
    requiredPermissions: ["tools.execute", "customers.create"],
    exclusionReason: "Requires explicit user confirmation — agent workflow only",
  },
  {
    key: "knowledge_search",
    displayName: "Knowledge Search",
    category: "knowledge",
    classification: "read_only",
    handlerSource: "crm_agent",
    description: "Semantic knowledge retrieval (RAG) over the company knowledge base.",
    requiredPermissions: ["tools.execute", "knowledge.view"],
    llmDefinition: KNOWLEDGE_SEARCH_LLM,
  },
  {
    key: "invoice_search",
    displayName: "Invoice Search",
    category: "billing",
    classification: "read_only",
    handlerSource: "crm_agent",
    description: "Reads customer invoices from billing tables.",
    requiredPermissions: ["tools.execute", "invoices.view"],
    llmDefinition: INVOICE_SEARCH_LLM,
  },
  {
    key: "booking_search",
    displayName: "Booking Search",
    category: "scheduling",
    classification: "read_only",
    handlerSource: "crm_agent",
    description: "Reads bookings from scheduling tables.",
    requiredPermissions: ["tools.execute", "bookings.view"],
    llmDefinition: BOOKING_SEARCH_LLM,
  },
  {
    key: "find_duplicate_customers",
    displayName: "Find Duplicate Customers",
    category: "crm",
    classification: "read_only",
    handlerSource: "crm_agent",
    description: "Groups duplicate CRM profiles by phone/email.",
    requiredPermissions: ["tools.execute", "customers.view"],
    llmDefinition: FIND_DUPLICATES_LLM,
  },
  {
    key: "create_ticket",
    displayName: "Create Ticket",
    category: "support",
    classification: "production_ready",
    handlerSource: "ticket_agent",
    description: "Creates a support ticket with subject, description, and priority.",
    requiredPermissions: ["tools.execute", "tickets.create"],
    llmDefinition: CREATE_TICKET_LLM,
  },
  {
    key: "update_ticket",
    displayName: "Update Ticket",
    category: "support",
    classification: "production_ready",
    handlerSource: "ticket_agent",
    description: "Updates subject or description on an existing support ticket.",
    requiredPermissions: ["tools.execute", "tickets.edit"],
    llmDefinition: UPDATE_TICKET_LLM,
  },
  {
    key: "close_ticket",
    displayName: "Close Ticket",
    category: "support",
    classification: "production_ready",
    handlerSource: "ticket_agent",
    description: "Closes or resolves a support ticket.",
    requiredPermissions: ["tools.execute", "tickets.close"],
    llmDefinition: CLOSE_TICKET_LLM,
  },
  {
    key: "assign_ticket",
    displayName: "Assign Ticket",
    category: "support",
    classification: "production_ready",
    handlerSource: "ticket_agent",
    description: "Assigns a support ticket to a human agent.",
    requiredPermissions: ["tools.execute", "tickets.assign"],
    llmDefinition: ASSIGN_TICKET_LLM,
  },
  {
    key: "add_ticket_comment",
    displayName: "Add Ticket Comment",
    category: "support",
    classification: "production_ready",
    handlerSource: "ticket_agent",
    description: "Adds a public or internal comment to a support ticket.",
    requiredPermissions: ["tools.execute", "tickets.comment"],
    llmDefinition: ADD_TICKET_COMMENT_LLM,
  },
  {
    key: "change_ticket_priority",
    displayName: "Change Ticket Priority",
    category: "support",
    classification: "production_ready",
    handlerSource: "ticket_agent",
    description: "Changes support ticket priority.",
    requiredPermissions: ["tools.execute", "tickets.edit"],
    llmDefinition: CHANGE_TICKET_PRIORITY_LLM,
  },
  {
    key: "change_ticket_status",
    displayName: "Change Ticket Status",
    category: "support",
    classification: "production_ready",
    handlerSource: "ticket_agent",
    description: "Changes support ticket workflow status.",
    requiredPermissions: ["tools.execute", "tickets.edit"],
    llmDefinition: CHANGE_TICKET_STATUS_LLM,
  },
  {
    key: "search_ticket",
    displayName: "Search Tickets",
    category: "support",
    classification: "read_only",
    handlerSource: "ticket_agent",
    description: "Searches support tickets by keyword, status, priority, or assignee.",
    requiredPermissions: ["tools.execute", "tickets.view"],
    llmDefinition: SEARCH_TICKET_LLM,
  },
  {
    key: CREATE_LEAD_TOOL_KEY,
    displayName: "Create Lead",
    category: "sales",
    classification: "production_ready",
    handlerSource: "lead_agent",
    description: "Creates a sales lead for unknown or prospective contacts.",
    requiredPermissions: ["tools.execute", "leads.create"],
    llmDefinition: CREATE_LEAD_LLM,
  },
  {
    key: "update_lead",
    displayName: "Update Lead",
    category: "sales",
    classification: "production_ready",
    handlerSource: "lead_agent",
    description: "Updates lead contact fields or score.",
    requiredPermissions: ["tools.execute", "leads.edit"],
    llmDefinition: UPDATE_LEAD_LLM,
  },
  {
    key: "qualify_lead",
    displayName: "Qualify Lead",
    category: "sales",
    classification: "production_ready",
    handlerSource: "lead_agent",
    description: "Qualifies a lead for the sales pipeline.",
    requiredPermissions: ["tools.execute", "leads.qualify"],
    llmDefinition: QUALIFY_LEAD_LLM,
  },
  {
    key: "convert_lead",
    displayName: "Convert Lead",
    category: "sales",
    classification: "production_ready",
    handlerSource: "lead_agent",
    description: "Converts a lead into a CRM customer.",
    requiredPermissions: ["tools.execute", "leads.convert"],
    llmDefinition: CONVERT_LEAD_LLM,
  },
  {
    key: "assign_lead",
    displayName: "Assign Lead",
    category: "sales",
    classification: "production_ready",
    handlerSource: "lead_agent",
    description: "Assigns a lead to a sales agent.",
    requiredPermissions: ["tools.execute", "leads.assign"],
    llmDefinition: ASSIGN_LEAD_LLM,
  },
  {
    key: "search_lead",
    displayName: "Search Leads",
    category: "sales",
    classification: "read_only",
    handlerSource: "lead_agent",
    description: "Searches leads by contact details or lifecycle status.",
    requiredPermissions: ["tools.execute", "leads.view"],
    llmDefinition: SEARCH_LEAD_LLM,
  },
  {
    key: "merge_lead",
    displayName: "Merge Leads",
    category: "sales",
    classification: "production_ready",
    handlerSource: "lead_agent",
    description: "Merges duplicate leads into a primary lead.",
    requiredPermissions: ["tools.execute", "leads.merge"],
    llmDefinition: MERGE_LEAD_LLM,
  },
  {
    key: "score_lead",
    displayName: "Score Lead",
    category: "sales",
    classification: "production_ready",
    handlerSource: "lead_agent",
    description: "Updates lead score.",
    requiredPermissions: ["tools.execute", "leads.edit"],
    llmDefinition: SCORE_LEAD_LLM,
  },
  {
    key: "suggest_next_action",
    displayName: "Suggest Next Action",
    category: "sales",
    classification: "read_only",
    handlerSource: "lead_agent",
    description: "Suggests the next best sales action for a lead.",
    requiredPermissions: ["tools.execute", "leads.view"],
    llmDefinition: SUGGEST_NEXT_ACTION_LLM,
  },
  {
    key: "search_products",
    displayName: "Search Products",
    category: "products",
    classification: "read_only",
    handlerSource: "product_agent",
    description: "Searches the company's active product catalog (catalog_products) without internal cost data.",
    requiredPermissions: ["tools.execute", "products.view"],
    llmDefinition: SEARCH_PRODUCTS_LLM,
  },
  {
    key: "get_product_details",
    displayName: "Get Product Details",
    category: "products",
    classification: "read_only",
    handlerSource: "product_agent",
    description: "Returns customer-facing details for up to 3 active company products.",
    requiredPermissions: ["tools.execute", "products.view"],
    llmDefinition: GET_PRODUCT_DETAILS_LLM,
  },
  {
    key: "create_draft_quote",
    displayName: "Create Draft Quote",
    category: "sales",
    classification: "production_ready",
    handlerSource: "quote_agent",
    description:
      "Creates an internal draft quote from verified product interest and an open opportunity. Never sends or approves.",
    requiredPermissions: ["tools.execute", "quotes.create"],
    llmDefinition: CREATE_DRAFT_QUOTE_LLM,
  },
  {
    key: "request_send_quote",
    displayName: "Request Send Quote",
    category: "sales",
    classification: "production_ready",
    handlerSource: "quote_agent",
    description:
      "Queues a human send-approval request for a draft quote. Never sends; delivery requires quotes.send via QuoteSendService.",
    requiredPermissions: ["tools.execute", "quotes.edit"],
    llmDefinition: REQUEST_SEND_QUOTE_LLM,
  },
  {
    key: "get_quote_delivery_status",
    displayName: "Get Quote Delivery Status",
    category: "sales",
    classification: "read_only",
    handlerSource: "quote_agent",
    description:
      "Reads real quote delivery state from quote status, send attempts, and AI send-request metadata.",
    requiredPermissions: ["tools.execute", "quotes.view"],
    llmDefinition: GET_QUOTE_DELIVERY_STATUS_LLM,
  },
  {
    key: "validate_delivery_zone",
    displayName: "Validate Delivery Zone",
    category: "sales",
    classification: "read_only",
    handlerSource: "sales_order_agent",
    description: "Looks up an enabled company delivery zone for fee/ETA. Fail-closed when unsupported.",
    requiredPermissions: ["tools.execute", "orders.view"],
    llmDefinition: VALIDATE_DELIVERY_ZONE_LLM,
  },
  {
    key: "preview_sales_order",
    displayName: "Preview Sales Order",
    category: "sales",
    classification: "read_only",
    handlerSource: "sales_order_agent",
    description:
      "Computes order totals from catalog prices and delivery zones without writing. Requires AI order collection.",
    requiredPermissions: ["tools.execute", "orders.view"],
    llmDefinition: PREVIEW_SALES_ORDER_LLM,
  },
  {
    key: "create_sales_order",
    displayName: "Create Sales Order",
    category: "sales",
    classification: "production_ready",
    handlerSource: "sales_order_agent",
    description:
      "Creates a COD sales order after explicit customer confirmation when AI order collection is enabled.",
    requiredPermissions: ["tools.execute", "orders.create"],
    llmDefinition: CREATE_SALES_ORDER_LLM,
  },
  {
    key: "list_customer_orders",
    displayName: "List Customer Orders",
    category: "sales",
    classification: "read_only",
    handlerSource: "sales_order_agent",
    description:
      "Lists ownership-verified customer sales orders with backend statuses for Q&A. Never invents orders.",
    requiredPermissions: ["tools.execute", "orders.view"],
    llmDefinition: LIST_CUSTOMER_ORDERS_LLM,
  },
  {
    key: "get_customer_order_status",
    displayName: "Get Customer Order Status",
    category: "sales",
    classification: "read_only",
    handlerSource: "sales_order_agent",
    description:
      "Returns the current backend status for one ownership-verified sales order. Never invents status.",
    requiredPermissions: ["tools.execute", "orders.view"],
    llmDefinition: GET_CUSTOMER_ORDER_STATUS_LLM,
  },
  {
    key: "list_customer_orders_for_cancellation",
    displayName: "List Customer Orders For Cancellation",
    category: "sales",
    classification: "read_only",
    handlerSource: "sales_order_agent",
    description: "Lists customer-owned orders for the cancellation workflow.",
    requiredPermissions: ["tools.execute", "orders.view"],
    llmDefinition: LIST_CUSTOMER_ORDERS_FOR_CANCELLATION_LLM,
  },
  {
    key: "get_order_cancellation_eligibility",
    displayName: "Get Order Cancellation Eligibility",
    category: "sales",
    classification: "read_only",
    handlerSource: "sales_order_agent",
    description: "Returns direct-cancel vs request-required vs not-allowed for an owned order.",
    requiredPermissions: ["tools.execute", "orders.view"],
    llmDefinition: GET_ORDER_CANCELLATION_ELIGIBILITY_LLM,
  },
  {
    key: "confirm_order_cancellation",
    displayName: "Confirm Order Cancellation",
    category: "sales",
    classification: "production_ready",
    handlerSource: "sales_order_agent",
    description:
      "Executes direct customer cancellation or creates a pending cancellation request after explicit confirmation.",
    requiredPermissions: ["tools.execute", "orders.edit"],
    llmDefinition: CONFIRM_ORDER_CANCELLATION_LLM,
  },
  restaurantTool("Restaurant Ordering Context", "read_only", RESTAURANT_GET_ORDERING_CONTEXT_LLM),
  restaurantTool("Restaurant Branches", "read_only", RESTAURANT_LIST_BRANCHES_LLM),
  restaurantTool("Select Restaurant Branch", "production_ready", RESTAURANT_SELECT_BRANCH_LLM),
  restaurantTool("Browse Restaurant Menu", "read_only", RESTAURANT_BROWSE_MENU_LLM),
  restaurantTool("Restaurant Menu Images", "read_only", RESTAURANT_GET_MENU_IMAGES_LLM),
  restaurantTool("Get Menu Item", "read_only", RESTAURANT_GET_MENU_ITEM_LLM),
  restaurantTool("Add Restaurant Cart Item", "production_ready", RESTAURANT_CART_ADD_ITEM_LLM),
  restaurantTool("Update Restaurant Cart Item", "production_ready", RESTAURANT_CART_UPDATE_ITEM_LLM),
  restaurantTool("Remove Restaurant Cart Item", "production_ready", RESTAURANT_CART_REMOVE_ITEM_LLM),
  restaurantTool("Restaurant Cart Summary", "read_only", RESTAURANT_CART_SUMMARY_LLM),
  restaurantTool("Set Restaurant Fulfillment", "production_ready", RESTAURANT_SET_FULFILLMENT_LLM),
  restaurantTool("Set Restaurant Guest Contact", "production_ready", RESTAURANT_SET_GUEST_CONTACT_LLM),
  restaurantTool("Set Restaurant Menu Language", "production_ready", RESTAURANT_SET_LANGUAGE_LLM),
  restaurantTool("Confirm Restaurant Order", "production_ready", RESTAURANT_CONFIRM_ORDER_LLM),
  restaurantTool("Check Restaurant Delivery Coverage", "read_only", RESTAURANT_CHECK_DELIVERY_COVERAGE_LLM),
  restaurantTool("Restaurant Order Status", "read_only", RESTAURANT_GET_ORDER_STATUS_LLM),
  restaurantTool("Find Restaurant Customer Orders", "read_only", RESTAURANT_FIND_CUSTOMER_ORDERS_LLM),
  restaurantTool("Cancel Restaurant Order", "production_ready", RESTAURANT_CANCEL_ORDER_LLM),
  restaurantTool("Search Restaurant Menu", "read_only", RESTAURANT_SEARCH_MENU_LLM),
  restaurantTool("Check Restaurant Item Availability", "read_only", RESTAURANT_CHECK_ITEM_AVAILABILITY_LLM),
  restaurantTool("Collect Restaurant Delivery Location", "production_ready", RESTAURANT_COLLECT_LOCATION_LLM),
  restaurantTool("Read Restaurant Customer Profile", "read_only", RESTAURANT_READ_CUSTOMER_PROFILE_LLM),
  restaurantTool("Resolve Restaurant Fulfillment Branch", "production_ready", RESTAURANT_RESOLVE_FULFILLMENT_BRANCH_LLM),
  restaurantTool("Present Restaurant Order Summary", "read_only", RESTAURANT_PRESENT_ORDER_SUMMARY_LLM),
  restaurantTool("Read Restaurant Payment Configuration", "read_only", RESTAURANT_READ_PAYMENT_CONFIGURATION_LLM),
  restaurantTool("Create Restaurant Payment Link", "production_ready", RESTAURANT_CREATE_PAYMENT_LINK_LLM),
  restaurantTool("Send Restaurant Payment Link", "production_ready", RESTAURANT_SEND_PAYMENT_LINK_LLM),
  restaurantTool("Read Restaurant Payment Status", "read_only", RESTAURANT_READ_PAYMENT_STATUS_LLM),
  restaurantTool("List Restaurant Saved Addresses", "read_only", RESTAURANT_LIST_SAVED_ADDRESSES_LLM),
  restaurantTool("Select Restaurant Saved Address", "production_ready", RESTAURANT_SELECT_SAVED_ADDRESS_LLM),
  restaurantTool("Save Restaurant Customer Address", "production_ready", RESTAURANT_SAVE_CUSTOMER_ADDRESS_LLM),
  restaurantTool("Update Restaurant Customer Address", "production_ready", RESTAURANT_UPDATE_CUSTOMER_ADDRESS_LLM),
  restaurantTool("Set Restaurant Default Address", "production_ready", RESTAURANT_SET_DEFAULT_ADDRESS_LLM),
  restaurantTool("Reorder Previous Restaurant Order", "production_ready", RESTAURANT_REORDER_PREVIOUS_ORDER_LLM),
];

/** Function declaration so it is available while TOOL_REGISTRY is being built. */
function restaurantTool(
  displayName: string,
  classification: ToolClassification,
  llmDefinition: RestaurantLlmToolDefinition,
): ToolRegistryEntry {
  return {
    key: llmDefinition.function.name,
    displayName,
    category: "restaurants",
    classification,
    handlerSource: "restaurant_order_agent",
    description: llmDefinition.function.description,
    requiredPermissions: ["tools.execute"],
    llmDefinition,
  };
}

export function isLlmExposableClassification(classification: ToolClassification): boolean {
  return classification === "production_ready" || classification === "read_only";
}

export function resolveLlmToolExposure(registeredToolKeys: readonly string[]): {
  llmTools: LlmFunctionToolDefinition[];
  allowedToolKeys: string[];
  exposed: ToolRegistryEntry[];
  excludedMocks: ToolRegistryEntry[];
  protectedConfirmation: ToolRegistryEntry[];
  gaps: ToolRegistryEntry[];
} {
  const registered = new Set(registeredToolKeys);
  const exposed: ToolRegistryEntry[] = [];
  const excludedMocks: ToolRegistryEntry[] = [];
  const protectedConfirmation: ToolRegistryEntry[] = [];
  const gaps: ToolRegistryEntry[] = [];

  for (const entry of TOOL_REGISTRY) {
    if (entry.classification === "mock") {
      excludedMocks.push(entry);
      continue;
    }
    if (entry.classification === "requires_confirmation") {
      protectedConfirmation.push(entry);
      continue;
    }
    if (!isLlmExposableClassification(entry.classification)) {
      continue;
    }
    if (!registered.has(entry.key)) {
      gaps.push(entry);
      continue;
    }
    if (!entry.llmDefinition) {
      gaps.push(entry);
      continue;
    }
    exposed.push(entry);
  }

  return {
    llmTools: exposed.map((entry) => entry.llmDefinition!),
    allowedToolKeys: exposed.map((entry) => entry.key),
    exposed,
    excludedMocks,
    protectedConfirmation,
    gaps,
  };
}

export function buildToolRouterAuditReport(registeredToolKeys: readonly string[]) {
  const exposure = resolveLlmToolExposure(registeredToolKeys);
    const previouslyExposed: string[] = [CREATE_CUSTOMER_TOOL_KEY];
    const newlyExposed = exposure.allowedToolKeys.filter((key) => !previouslyExposed.includes(key));

  return {
    auditedAt: new Date().toISOString(),
    registeredToolCount: registeredToolKeys.length,
    registeredTools: [...registeredToolKeys].sort(),
    classifications: TOOL_REGISTRY.map((entry) => ({
      key: entry.key,
      displayName: entry.displayName,
      category: entry.category,
      classification: entry.classification,
      handlerSource: entry.handlerSource,
      llmExposed: exposure.exposed.some((e) => e.key === entry.key),
      exclusionReason: entry.exclusionReason ?? null,
    })),
    llmExposure: {
      previouslyExposed,
      newlyExposed,
      currentlyExposed: exposure.allowedToolKeys,
      exposedCount: exposure.allowedToolKeys.length,
    },
    excludedMockTools: exposure.excludedMocks.map((entry) => ({
      key: entry.key,
      reason: entry.exclusionReason,
    })),
    protectedConfirmationTools: exposure.protectedConfirmation.map((entry) => ({
      key: entry.key,
      reason: entry.exclusionReason,
    })),
    remainingGaps: exposure.gaps.map((entry) => ({
      key: entry.key,
      classification: entry.classification,
      reason: registeredToolKeys.includes(entry.key)
        ? "Missing LLM function definition"
        : "Handler not registered in runtime wiring",
    })),
    rbacNote:
      "ToolRouterService.route() still enforces tools.execute and per-tool required_permissions from tool_definitions.",
    confirmationNote:
      "merge_customers and import_customers remain callable via agent workflows (triggeredBy=agent) with in-handler confirmation gates.",
  };
}
