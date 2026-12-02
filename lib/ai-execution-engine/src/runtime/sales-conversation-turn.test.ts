import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  looksLikeDemoRequest,
  looksLikeDemoSlotFollowUp,
  trySalesConversationTurn,
} from "./sales-conversation-turn.js";

describe("sales conversation demo routing", () => {
  it("recognizes Arabic and English demo intents", () => {
    for (const utterance of [
      "عايز ديمو",
      "محتاج أشوف ديمو",
      "ممكن أحجز عرض توضيحي؟",
      "عايز أجرب المنتج ديمو",
      "عاملين ديمو امتى؟",
      "الديمو بكره الساعة 11 الصبح",
      "I want a demo.",
      "Can I book a product demonstration?",
      "book a product demo",
    ]) {
      assert.equal(looksLikeDemoRequest(utterance), true, utterance);
    }
    assert.equal(looksLikeDemoRequest("بكام الكرسي؟"), false);
    assert.equal(looksLikeDemoRequest("ابعتلي عرض سعر"), false);
  });

  it("treats day/time-only replies after a demo prompt as demo follow-ups", () => {
    assert.equal(
      looksLikeDemoSlotFollowUp("بكره الساعة 11 الصبح", "حجز العرض مش متاح دلوقتي."),
      true,
    );
    assert.equal(
      looksLikeDemoSlotFollowUp("tomorrow at 11:00", "To book the demo, I need the day and the start time."),
      true,
    );
    assert.equal(
      looksLikeDemoSlotFollowUp("بكره الساعة 11", "سعر الكرسي 1500 EGP"),
      false,
    );
  });

  it("never routes demo turns into create_sales_order when demo tools are missing", async () => {
    const routed: string[] = [];
    const route = async (toolKey: string) => {
      routed.push(toolKey);
      return { status: "failed", output: null, errorMessage: "denied" };
    };

    for (const utterance of [
      "عايز ديمو",
      "الديمو بكره الساعة 11 الصبح",
      "I want a demo tomorrow at 11:00",
    ]) {
      routed.length = 0;
      const reply = await trySalesConversationTurn({
        text: utterance,
        allowedToolKeys: ["create_sales_order", "preview_sales_order", "search_products"],
        route,
      });
      assert.ok(reply, utterance);
      assert.match(reply!, /حجز العرض مش متاح|Demo booking is not available/i, utterance);
      assert.deepEqual(routed, [], `order tools must not run for: ${utterance}`);
    }
  });

  it("keeps slot-only follow-up on the demo route after demoUnavailable", async () => {
    const routed: string[] = [];
    const reply = await trySalesConversationTurn({
      text: "بكره الساعة 11 الصبح",
      allowedToolKeys: ["create_sales_order", "preview_sales_order"],
      previousAssistantText: "حجز العرض مش متاح دلوقتي.",
      route: async (toolKey) => {
        routed.push(toolKey);
        return { status: "failed", output: null };
      },
    });
    assert.match(String(reply), /حجز العرض مش متاح/);
    assert.deepEqual(routed, []);
  });

  it("books without any customer/lead id in tool args (server resolves the conversation lead)", async () => {
    const calls: Array<{ toolKey: string; input: Record<string, unknown> }> = [];
    const reply = await trySalesConversationTurn({
      text: "I want to book a product demo tomorrow at 11:00",
      allowedToolKeys: ["list_demo_types", "create_demo_booking"],
      route: async (toolKey, input) => {
        calls.push({ toolKey, input });
        if (toolKey === "list_demo_types") {
          return {
            status: "succeeded",
            output: { demos: [{ serviceId: "demo-1", name: "Walkthrough" }] },
          };
        }
        return {
          status: "succeeded",
          output: {
            success: true,
            bookingPersisted: true,
            confirmationNumber: "BK-000601",
            handoffSucceeded: true,
          },
        };
      },
    });
    assert.match(String(reply), /BK-000601/);
    const booking = calls.find((call) => call.toolKey === "create_demo_booking");
    assert.ok(booking);
    assert.equal("customerId" in booking.input, false);
    assert.equal("leadId" in booking.input, false);
  });

  it("asks for contact details (no create_customer, no fake booking) when neither customer nor lead exists", async () => {
    const routed: string[] = [];
    const reply = await trySalesConversationTurn({
      text: "I want to book a product demo tomorrow at 11:00",
      allowedToolKeys: ["list_demo_types", "create_demo_booking", "create_customer"],
      route: async (toolKey) => {
        routed.push(toolKey);
        if (toolKey === "list_demo_types") {
          return {
            status: "succeeded",
            output: { demos: [{ serviceId: "demo-1", name: "Walkthrough" }] },
          };
        }
        return {
          status: "succeeded",
          output: { success: false, errors: ["customer_or_lead_required"], bookingPersisted: false },
        };
      },
    });
    assert.match(String(reply), /contact details/i);
    assert.doesNotMatch(String(reply), /BK-/);
    assert.equal(routed.includes("create_customer"), false);
  });
});
