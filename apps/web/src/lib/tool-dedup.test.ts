import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createDuplicateToolGuard,
  DUPLICATE_CALL_NOTE,
  groupConsecutiveToolCalls,
} from "./tool-dedup";

describe("duplicate tool-call guard", () => {
  it("deduplicates identical search_restaurants and get_menu calls with the note", () => {
    const guard = createDuplicateToolGuard();
    assert.equal(guard.check("search_restaurants", { q: "biryani", maxPrice: 300 }).hit, false);

    guard.record("search_restaurants", { q: "biryani", maxPrice: 300 }, { count: 0, results: [] });

    // Key order shouldn't matter
    const second = guard.check("search_restaurants", { maxPrice: 300, q: "biryani" });
    assert.equal(second.hit, true);
    assert.deepEqual(second.result, {
      count: 0,
      results: [],
      note: DUPLICATE_CALL_NOTE,
    });

    // Different args -> not a hit
    assert.equal(guard.check("search_restaurants", { q: "biryani" }).hit, false);

    // get_menu also deduped
    guard.record("get_menu", { restaurant_id: "R001" }, { dishes: [] });
    assert.equal(guard.check("get_menu", { restaurant_id: "R001" }).hit, true);
  });

  it("clears cache when add_to_cart, preview_order, place_order, or cancel_order runs", () => {
    for (const clearingTool of [
      "add_to_cart",
      "preview_order",
      "place_order",
      "cancel_order",
    ]) {
      const guard = createDuplicateToolGuard();
      guard.record("search_restaurants", { q: "dosa" }, { count: 1, results: [] });
      assert.equal(guard.check("search_restaurants", { q: "dosa" }).hit, true);

      guard.onToolExecuted(clearingTool);
      assert.equal(guard.size(), 0);
      assert.equal(
        guard.check("search_restaurants", { q: "dosa" }).hit,
        false,
        `Expected cache cleared after ${clearingTool}`,
      );
    }
  });

  it("never caches view_cart or track_order (view_cart -> add_to_cart -> view_cart stays fresh)", () => {
    const guard = createDuplicateToolGuard();
    const backendCart = { grand_total: 0, restaurant_count: 0 };

    // First view_cart
    assert.equal(guard.check("view_cart", {}).hit, false);
    guard.record("view_cart", {}, { ...backendCart });
    assert.equal(guard.check("view_cart", {}).hit, false);

    // add_to_cart updates cart
    guard.onToolExecuted("add_to_cart");
    backendCart.grand_total = 200;
    backendCart.restaurant_count = 1;

    // Second view_cart also misses cache -> always fresh
    assert.equal(guard.check("view_cart", {}).hit, false);

    // track_order never cached
    guard.record("track_order", {}, { orders: [{ status: "PLACED" }] });
    assert.equal(guard.check("track_order", {}).hit, false);
  });

  it("groups identical consecutive tool activity calls with a count", () => {
    const grouped = groupConsecutiveToolCalls([
      {
        toolName: "search_restaurants",
        label: "Searched dishes",
        summary: "Searched dishes (8 found)",
        badge: "done",
        details: {},
      },
      {
        toolName: "search_restaurants",
        label: "Searched dishes",
        summary: "Searched dishes (8 found)",
        badge: "done",
        details: {},
      },
      {
        toolName: "add_to_cart",
        label: "Added to cart",
        summary: "Added to cart (₹200)",
        badge: "done",
        details: {},
      },
    ]);

    assert.equal(grouped.length, 2);
    assert.equal(grouped[0].count, 2);
    assert.equal(grouped[1].count, 1);
  });
});
