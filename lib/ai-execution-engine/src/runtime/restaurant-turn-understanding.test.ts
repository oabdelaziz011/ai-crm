import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  mergeRestaurantTurnUnderstanding,
  planRestaurantTurn,
  understandRestaurantTurn,
  validateRestaurantTurnUnderstanding,
} from "./restaurant-turn-understanding.js";
import {
  formatRestaurantCheckoutAsk,
  nextRestaurantCheckoutField,
  readRestaurantCheckoutSnapshot,
} from "./restaurant-order-progress.js";

describe("restaurant turn understanding", () => {
  it("reads the live failed turns as structured order intents", () => {
    const orderStart = understandRestaurantTurn("عايز اطلب اوردر");
    assert.equal(orderStart.intent, "order_start");
    assert.equal(orderStart.language, "ar");
    assert.deepEqual(orderStart.missing, ["dish"]);
    assert.equal(orderStart.dishQuery, null);

    const dish = understandRestaurantTurn("عايز واحد validation burger اضافه تشيز و صوص");
    assert.equal(dish.intent, "dish");
    assert.equal(dish.quantity, 1);
    assert.deepEqual(dish.addons, ["تشيز", "صوص"]);
    assert.deepEqual(dish.missing, ["size"]);

    const named = understandRestaurantTurn("ممكن برجر فالديشن ؟");
    assert.equal(named.intent, "dish");
    assert.equal(named.dishQuery, "ممكن برجر فالديشن ؟");
    const published = understandRestaurantTurn("عايز اطلب شوربة كريمة القطر");
    assert.equal(published.intent, "dish");
    assert.equal(published.dishQuery, "عايز اطلب شوربة كريمة القطر");
  });

  it("understands the same order start in English and German", () => {
    assert.equal(understandRestaurantTurn("I want to order").intent, "order_start");
    assert.equal(understandRestaurantTurn("عايز اعمل اوردر").intent, "order_start");
    assert.equal(understandRestaurantTurn("عايزعايز اعمل اوردر").intent, "order_start");
    const pin = understandRestaurantTurn("30.037214279174805, 31.346052169799805");
    assert.equal(pin.intent, "location");
    assert.notEqual(understandRestaurantTurn("201011404109").intent, "location");
    assert.equal(understandRestaurantTurn("يلا نبداء ؟").intent, "order_start");
    assert.equal(understandRestaurantTurn("عايز اعمل  اوردو").intent, "order_start");
    assert.equal(understandRestaurantTurn("تمام").intent, "confirm");
    assert.equal(understandRestaurantTurn("ماشي").intent, "confirm");
    assert.equal(understandRestaurantTurn("انت مين ؟").intent, "other");
    assert.equal(understandRestaurantTurn("ازيك").intent, "greeting");
    assert.equal(understandRestaurantTurn("شكرا").intent, "greeting");
    assert.equal(understandRestaurantTurn("مش فاهم").intent, "other");
    assert.equal(understandRestaurantTurn("وضحلي الطلب").intent, "other");
    assert.equal(understandRestaurantTurn("ممكن تعيد").intent, "other");
    assert.equal(understandRestaurantTurn("ابعت المنيو").intent, "menu");
    assert.equal(understandRestaurantTurn("اسمك ايه").intent, "other");
    assert.equal(understandRestaurantTurn("عايز فالديشن برجر").intent, "dish");
    assert.equal(understandRestaurantTurn("What products do you have?").intent, "other");
    assert.equal(understandRestaurantTurn("Do you have discounts?").intent, "other");
    assert.equal(understandRestaurantTurn("How much is this product VALUEOR-CLIN-YNS9?").intent, "other");
    assert.equal(understandRestaurantTurn("I want to book an appointment.").intent, "other");
    assert.equal(understandRestaurantTurn("عايز ألغي حجز").intent, "other");
    assert.equal(understandRestaurantTurn("المفروض اني اخترت الميعاد 21:30").intent, "other");
    assert.equal(understandRestaurantTurn("عايزة أعرف حالة الحجز BK-000088").intent, "other");
    assert.equal(understandRestaurantTurn("How much?").intent, "other");
    assert.equal(understandRestaurantTurn("كده الحساب كام ؟").intent, "cart_inspect");
    assert.equal(understandRestaurantTurn("كده السله فيها ايه ؟").intent, "cart_inspect");
    assert.equal(understandRestaurantTurn("الإجمالي كام").intent, "cart_inspect");
    assert.equal(understandRestaurantTurn("عندي إيه في الأوردر").intent, "cart_inspect");
    assert.equal(understandRestaurantTurn("لسه عايز شربه عدس").intent, "dish");
    assert.equal(understandRestaurantTurn("توصيل").intent, "fulfillment");
    assert.equal(understandRestaurantTurn("تمام عايز توصيل").intent, "fulfillment");
    assert.equal(understandRestaurantTurn("عندكم عروض؟").intent, "offers");
    assert.equal(understandRestaurantTurn("What offers do you have?").intent, "offers");
    assert.equal(understandRestaurantTurn("استلام").intent, "fulfillment");
    assert.equal(understandRestaurantTurn("كاش").intent, "payment");
    assert.equal(understandRestaurantTurn("دفع فيزا").intent, "payment");
    assert.equal(understandRestaurantTurn("نفس الرقم اللي بتكلم منه").intent, "contact");
    assert.equal(
      understandRestaurantTurn("عمر عبدالعزير\nنفس الرقم اللي بتكلم منه\n١٦ ش شارع النصر مدينه نصر\nعماره ١٦\nالدور الخامس").intent,
      "contact",
    );
    assert.equal(understandRestaurantTurn("30.120290756225586, 31.31806755065918").intent, "location");
    assert.equal(understandRestaurantTurn("في الفرع").intent, "payment");
    assert.equal(formatRestaurantCheckoutAsk("ar", "payment", "pickup"), "الدفع أونلاين ولا في الفرع؟");
    assert.equal(understandRestaurantTurn("لا بلاش حجم تربل").intent, "cart_update");
    assert.equal(understandRestaurantTurn("بدل شربه الدجاج بالعدس بشربه دجاج فقط").intent, "cart_update");
    assert.equal(understandRestaurantTurn("عايزك تبدل شربه العدس بالدجاج بشربه دجاج فقط").intent, "cart_update");
    assert.equal(understandRestaurantTurn("وربني المنيو تاني").intent, "menu");
    assert.equal(understandRestaurantTurn("حجم تربل و واحد حجم دبل و اتنين اضافه جبنه").intent, "dish");
    assert.equal(
      understandRestaurantTurn("حجم تربل و واحد حجم دبل و اتنين اضافه جبنه", [
        { role: "assistant", content: "اختار الحجم عشان أضيف الصنف." },
      ]).intent,
      "size",
    );
    assert.equal(understandRestaurantTurn("I want to order").language, "en");
    assert.equal(understandRestaurantTurn("ich möchte bestellen").intent, "order_start");
    assert.equal(understandRestaurantTurn("ich möchte bestellen").language, "de");
    const englishDish = understandRestaurantTurn("I want one validation burger with cheese and sauce");
    assert.equal(englishDish.intent, "dish");
    assert.equal(englishDish.quantity, 1);
    assert.deepEqual(englishDish.missing, ["size"]);
  });

  it("does not let the model reuse a previous dish for a generic order request", () => {
    const rules = understandRestaurantTurn("عايز اطلب اوردر");
    const model = validateRestaurantTurnUnderstanding({
      language: "ar",
      intent: "dish",
      dishQuery: "Validation Burger",
      quantity: 1,
      size: null,
      addons: [],
      fulfillment: null,
      missing: ["size"],
      confidence: 0.96,
    });
    const merged = mergeRestaurantTurnUnderstanding(rules, model, "عايز اطلب اوردر");
    assert.equal(merged.intent, "order_start");
    assert.equal(merged.source, "rules");
  });

  it("keeps a named multi-dish order when the model calls it a menu turn", () => {
    const latest = "عايز اطلب شوربه عدس و شوربه دجاج و برجر validation";
    const rules = understandRestaurantTurn(latest);
    const model = validateRestaurantTurnUnderstanding({
      language: "ar",
      intent: "menu",
      dishQuery: null,
      quantity: null,
      size: null,
      addons: [],
      fulfillment: null,
      missing: ["dish"],
      confidence: 0.95,
    });
    assert.equal(rules.intent, "dish");
    assert.equal(mergeRestaurantTurnUnderstanding(rules, model, latest).intent, "dish");
  });

  it("falls back to rules when the planner reply is not valid JSON", async () => {
    const planned = await planRestaurantTurn({
      gateway: {
        async chatCompletion() {
          return {
            text: "Validation Burger",
            model: "mock",
            providerKey: "mock",
            finishReason: "stop",
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            latencyMs: 1,
          };
        },
      },
      utterance: "عايز اطلب اوردر",
      recentMessages: [],
      companyId: "company-1",
      conversationId: "conversation-1",
    });
    assert.equal(planned.intent, "order_start");
    assert.equal(planned.source, "rules");
  });
});

describe("restaurant checkout progress", () => {
  it("asks for the next missing checkout field only", () => {
    const snapshot = readRestaurantCheckoutSnapshot({
      cart: {
        lines: [{ name: "Validation Burger" }],
        fulfillmentMethod: null,
        deliveryZoneId: null,
        deliveryAddress: null,
        guestContact: { phone: null },
      },
    });
    assert.equal(nextRestaurantCheckoutField(snapshot!), "fulfillment");
    assert.equal(formatRestaurantCheckoutAsk("ar", "fulfillment"), "تحب الاستلام من الفرع ولا التوصيل؟");
    assert.equal(
      nextRestaurantCheckoutField({
        itemCount: 1,
        fulfillmentMethod: "delivery",
        locationResolved: true,
        deliveryAddress: null,
        guestPhone: "201011404109",
        paymentMethod: null,
      }),
      "address",
    );
  });
});
