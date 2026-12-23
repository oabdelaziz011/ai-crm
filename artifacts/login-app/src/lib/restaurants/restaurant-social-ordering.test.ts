import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isRestaurantBranchMode,
  isRestaurantSocialChannelKey,
  readRestaurantChannelOrderingRows,
  restaurantChannelOrderingDraft,
  restaurantChannelOrderingErrorCode,
  restaurantChannelOrderingSaveArgs,
  validateRestaurantChannelOrdering,
  type RestaurantChannelOrderingRow,
} from "./restaurant-social-ordering.ts";

const row: RestaurantChannelOrderingRow = {
  company_channel_id: "channel-1",
  channel_key: "whatsapp",
  display_name: "Main line",
  channel_enabled: true,
  enabled: null,
  branch_mode: null,
  dedicated_branch_id: null,
};

describe("restaurant social ordering phase 6", () => {
  it("accepts only the three social channels and two branch modes", () => {
    for (const key of ["whatsapp", "messenger", "instagram"]) assert.equal(isRestaurantSocialChannelKey(key), true, key);
    assert.equal(isRestaurantSocialChannelKey("email"), false);
    assert.equal(isRestaurantSocialChannelKey(null), false);
    assert.equal(isRestaurantBranchMode("dedicated"), true);
    assert.equal(isRestaurantBranchMode("shared"), true);
    assert.equal(isRestaurantBranchMode("nearest"), false);
  });

  it("reads list rows and drops other channels and unexpected fields", () => {
    const rows = readRestaurantChannelOrderingRows([
      { ...row, access_token: "secret" },
      { ...row, company_channel_id: "channel-2", channel_key: "email" },
      { channel_key: "messenger" },
      null,
    ]);
    assert.deepEqual(rows, [row]);
    assert.deepEqual(readRestaurantChannelOrderingRows(null), []);
  });

  it("starts an unconfigured channel disabled and shared", () => {
    assert.deepEqual(restaurantChannelOrderingDraft(row), { enabled: false, branchMode: "shared", dedicatedBranchId: "" });
    assert.deepEqual(
      restaurantChannelOrderingDraft({ ...row, enabled: true, branch_mode: "dedicated", dedicated_branch_id: "branch-1" }),
      { enabled: true, branchMode: "dedicated", dedicatedBranchId: "branch-1" },
    );
  });

  it("requires an accessible branch for dedicated mode only", () => {
    assert.equal(validateRestaurantChannelOrdering({ branchMode: "shared", dedicatedBranchId: "" }, []), null);
    assert.equal(
      validateRestaurantChannelOrdering({ branchMode: "dedicated", dedicatedBranchId: "" }, ["branch-1"]),
      "dedicated_branch_required",
    );
    assert.equal(
      validateRestaurantChannelOrdering({ branchMode: "dedicated", dedicatedBranchId: "branch-2" }, ["branch-1"]),
      "branch_forbidden",
    );
    assert.equal(validateRestaurantChannelOrdering({ branchMode: "dedicated", dedicatedBranchId: "branch-1" }, ["branch-1"]), null);
    assert.equal(validateRestaurantChannelOrdering({ branchMode: "dedicated", dedicatedBranchId: "branch-1" }, null), null);
    assert.equal(validateRestaurantChannelOrdering({ branchMode: "nearest", dedicatedBranchId: "" }, null), "invalid_branch_mode");
  });

  it("never sends a branch for a shared channel", () => {
    assert.deepEqual(
      restaurantChannelOrderingSaveArgs("channel-1", { enabled: true, branchMode: "shared", dedicatedBranchId: "branch-1" }),
      { p_company_channel_id: "channel-1", p_enabled: true, p_branch_mode: "shared", p_dedicated_branch_id: null },
    );
    assert.deepEqual(
      restaurantChannelOrderingSaveArgs("channel-1", { enabled: false, branchMode: "dedicated", dedicatedBranchId: "branch-1" }),
      { p_company_channel_id: "channel-1", p_enabled: false, p_branch_mode: "dedicated", p_dedicated_branch_id: "branch-1" },
    );
  });

  it("maps server errors to known codes", () => {
    assert.equal(restaurantChannelOrderingErrorCode("branch_not_accepting"), "branch_not_accepting");
    assert.equal(restaurantChannelOrderingErrorCode("P0001: module_disabled"), "module_disabled");
    assert.equal(restaurantChannelOrderingErrorCode("network error"), null);
  });
});
