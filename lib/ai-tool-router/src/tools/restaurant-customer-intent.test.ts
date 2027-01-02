import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifyRestaurantCustomerIntent,
  isExplicitRestaurantOrderConfirmation,
  looksLikeRestaurantCartQuestion,
} from "./restaurant-customer-intent.js";

describe("restaurant customer intent", () => {
  it("classifies Egyptian Arabic greetings, services, ordering, and handoff", () => {
    assert.equal(classifyRestaurantCustomerIntent("السلام عليكم"), "greeting");
    assert.equal(classifyRestaurantCustomerIntent("إيه الخدمات اللي عندكم؟"), "service_discovery");
    assert.equal(classifyRestaurantCustomerIntent("بتوصلوا؟"), "service_discovery");
    assert.equal(classifyRestaurantCustomerIntent("عايز أطلب"), "order_request");
    assert.equal(classifyRestaurantCustomerIntent("عايز اطلب اوردر"), "order_request");
    assert.equal(classifyRestaurantCustomerIntent("عايز اعمل اوردر"), "order_request");
    assert.equal(classifyRestaurantCustomerIntent("ابعتلي صورة المنيو"), "menu_image");
    assert.equal(classifyRestaurantCustomerIntent("وريني المنيو"), "menu_browse");
    assert.equal(classifyRestaurantCustomerIntent("ممكن أشوف المنيو؟"), "menu_browse");
    assert.equal(classifyRestaurantCustomerIntent("ضيف رقم 5"), "item_selection");
    assert.equal(classifyRestaurantCustomerIntent("زود الكمية"), "cart_update");
    assert.equal(classifyRestaurantCustomerIntent("هستلم ولا توصيل؟"), "fulfillment");
    assert.equal(classifyRestaurantCustomerIntent("فاتحين دلوقتي؟"), "hours");
    assert.equal(classifyRestaurantCustomerIntent("المطعم مفتوح دلوقتي؟"), "hours");
    assert.equal(classifyRestaurantCustomerIntent("What services do you have?"), "service_discovery");
    assert.equal(classifyRestaurantCustomerIntent("الأوردر بتاعي فين؟"), "order_status");
    assert.equal(classifyRestaurantCustomerIntent("عايز أكلم حد"), "human_handoff");
  });

  it("detects cart questions and explicit order confirmation", () => {
    for (const phrase of ["كده الحساب كام؟", "كده السله فيها ايه؟", "السلة", "السله", "العربة", "الكارت", "الحساب كام", "الإجمالي كام", "عندي إيه في الأوردر", "الطلب فيه إيه", "what is in my cart", "how much is the total"]) {
      assert.equal(looksLikeRestaurantCartQuestion(phrase), true, phrase);
    }
    assert.equal(looksLikeRestaurantCartQuestion("عايز فالديشن برجر"), false);
    assert.equal(isExplicitRestaurantOrderConfirmation("أيوه"), true);
    assert.equal(isExplicitRestaurantOrderConfirmation("ايوه"), true);
    assert.equal(isExplicitRestaurantOrderConfirmation("أكد الطلب"), true);
    assert.equal(isExplicitRestaurantOrderConfirmation("تمام أكد"), true);
    assert.equal(isExplicitRestaurantOrderConfirmation("Yes"), true);
    assert.equal(isExplicitRestaurantOrderConfirmation("Confirm"), true);
    assert.equal(isExplicitRestaurantOrderConfirmation("تمام"), false);
    assert.equal(isExplicitRestaurantOrderConfirmation("لا"), false);
    assert.equal(isExplicitRestaurantOrderConfirmation("كاش"), false);
    assert.equal(isExplicitRestaurantOrderConfirmation("عايز كشري"), false);
  });
});
