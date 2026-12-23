import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildFallbackReply } from "./fallback-reply";

describe("buildFallbackReply", () => {
  it("summarizes dishes found in English and Hinglish", () => {
    const outcomes = [
      {
        toolName: "search_restaurants",
        args: { q: "biryani" },
        result: {
          count: 3,
          results: [
            { dish_id: "D1", name: "Veg Biryani", match_type: "dish", price: 220 },
            { dish_id: "D2", name: "Paneer Biryani", match_type: "dish", price: 250 },
            { dish_id: "D3", name: "Hyderabadi Biryani", match_type: "dish", price: 280 },
          ],
        },
      },
    ];

    assert.equal(buildFallbackReply(outcomes, "english"), "Here are 3 options.");
    assert.equal(buildFallbackReply(outcomes, "hinglish"), "Yahan 3 options hain.");
  });

  it("follows rule 1 when no dish matched, naming what was searched and suggesting alternatives only when related", () => {
    const relatedOutcomes = [
      {
        toolName: "search_restaurants",
        args: { q: "sweet" },
        result: {
          count: 0,
          no_match: true,
          no_match_query: "sweet",
          related_alternatives: true,
          no_match_alternatives: [
            { name: "Rasmalai", restaurant_name: "Sweet House", cuisine: "Desserts" },
            { name: "Gulab Jamun", restaurant_name: "Sweet House", cuisine: "Desserts" },
          ],
          results: [],
        },
      },
    ];

    const enRelated = buildFallbackReply(relatedOutcomes, "english", "Mumbai");
    assert.equal(
      enRelated,
      "I couldn't find any sweet dishes in Mumbai. You could try: Rasmalai (Desserts), Gulab Jamun (Desserts).",
    );

    const unrelatedOutcomes = [
      {
        toolName: "search_restaurants",
        args: { q: "drink" },
        result: {
          count: 0,
          no_match: true,
          no_match_query: "drink",
          related_alternatives: false,
          no_match_alternatives: [
            { name: "Masala Dosa", restaurant_name: "Udupi", cuisine: "South Indian" },
          ],
          results: [],
        },
      },
    ];

    const enUnrelated = buildFallbackReply(unrelatedOutcomes, "english", "Mumbai");
    assert.match(enUnrelated, /I couldn't find any drink dishes in Mumbai\./);
    assert.doesNotMatch(enUnrelated, /Masala Dosa/);

    const hi = buildFallbackReply(unrelatedOutcomes, "hinglish", "Mumbai");
    assert.match(hi, /Mujhe drink dishes Mumbai mein nahi mili/i);
    assert.doesNotMatch(hi, /Masala Dosa/);
  });

  it("handles unmatched q without alternatives cleanly without claiming cards exist", () => {
    const outcomes = [
      {
        toolName: "search_restaurants",
        args: { q: "sushi" },
        result: {
          count: 1,
          results: [
            { dish_id: "D1", name: "Masala Dosa", match_type: "restaurant", price: 150 },
          ],
        },
      },
    ];

    const en = buildFallbackReply(outcomes, "english", "Delhi");
    assert.match(en, /I couldn't find any sushi dishes in Delhi/i);
    assert.doesNotMatch(en, /Here are some alternatives/i);

    const hi = buildFallbackReply(outcomes, "hinglish", "Delhi");
    assert.match(hi, /Mujhe sushi dishes Delhi mein nahi mili/i);
  });

  it("handles zero results without claiming closures", () => {
    const outcomes = [
      {
        toolName: "search_restaurants",
        args: { q: "pizza" },
        result: { count: 0, results: [] },
      },
    ];

    const en = buildFallbackReply(outcomes, "english");
    assert.match(en, /I couldn't find any pizza dishes/i);
    assert.doesNotMatch(en, /closed/i);

    const hi = buildFallbackReply(outcomes, "hinglish");
    assert.match(hi, /pizza dishes/i);
  });

  it("says 'Your cart is empty.' for an empty cart", () => {
    assert.equal(
      buildFallbackReply(
        [{ toolName: "view_cart", result: { restaurant_count: 0, grand_total: 0 } }],
        "english",
      ),
      "Your cart is empty.",
    );
    assert.equal(
      buildFallbackReply(
        [{ toolName: "view_cart", result: { restaurant_count: 0, grand_total: 0 } }],
        "hinglish",
      ),
      "Aapka cart abhi khaali hai.",
    );
  });

  it("names the cheapest over-budget option for relaxed_price results", () => {
    const outcomes = [
      {
        toolName: "search_restaurants",
        args: { q: "biryani", maxPrice: 300 },
        result: {
          count: 2,
          relaxed_price: true,
          budget_limit: 300,
          query: "biryani",
          results: [
            { dish_id: "D2", name: "Royal Biryani", match_type: "dish", price: 420, over_budget: true },
            { dish_id: "D1", name: "Veg Dum Biryani", match_type: "dish", price: 340, over_budget: true },
          ],
        },
      },
    ];

    const en = buildFallbackReply(outcomes, "english");
    assert.match(en, /within ₹300/i);
    assert.match(en, /Veg Dum Biryani/);
    assert.match(en, /₹340/);
    assert.match(en, /₹40 over your limit/i);
    assert.match(en, /add it/i);

    const hi = buildFallbackReply(outcomes, "hinglish");
    assert.match(hi, /₹300 ke andar/i);
    assert.match(hi, /Veg Dum Biryani/);
    assert.match(hi, /₹40 zyada/i);
  });

  it("returns friendly blocked reason without raw parameter names", () => {
    const outcomes = [
      {
        toolName: "place_order",
        args: {},
        result: {
          error: {
            code: "HIGH_VALUE_CONFIRMATION_REQUIRED",
            message: "Grand total is above 2000, set confirm_high_value",
          },
        },
      },
    ];

    const en = buildFallbackReply(outcomes, "english");
    assert.equal(
      en,
      "This order is above ₹2,000. You will be asked to confirm before it is placed.",
    );
    assert.doesNotMatch(en, /confirm_high_value/);

    const hi = buildFallbackReply(outcomes, "hinglish");
    assert.match(hi, /nahi ho saka/i);
    assert.doesNotMatch(hi, /confirm_high_value/);
  });

  it("returns one-line confirmations for cart and order changes", () => {
    assert.match(
      buildFallbackReply(
        [{ toolName: "add_to_cart", result: { restaurant_count: 1, grand_total: 250 } }],
        "english",
      ),
      /Updated your cart.*₹250/,
    );
    assert.match(
      buildFallbackReply(
        [{ toolName: "place_order", result: { grand_total: 499 } }],
        "english",
      ),
      /order has been placed.*₹499/i,
    );
    assert.match(
      buildFallbackReply(
        [{ toolName: "cancel_order", result: { restaurant_name: "Spice Hub" } }],
        "hinglish",
      ),
      /Spice Hub.*cancel/i,
    );
  });

  it("skips a trailing search_limit_reached note when an earlier real result exists", () => {
    const outcomes = [
      {
        toolName: "search_restaurants",
        args: { q: "dosa" },
        result: {
          count: 2,
          results: [
            { dish_id: "D1", name: "Masala Dosa", match_type: "dish", price: 120 },
            { dish_id: "D2", name: "Rava Dosa", match_type: "dish", price: 140 },
          ],
        },
      },
      {
        toolName: "search_restaurants",
        args: { q: "idli" },
        result: {
          count: 0,
          results: [],
          search_limit_reached: true,
          note: "Search limit reached for this message. Answer using the results you already have",
        },
      },
    ];

    assert.equal(buildFallbackReply(outcomes, "english"), "Here are 2 options.");
  });
});
