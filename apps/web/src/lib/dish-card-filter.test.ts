import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildGenieSystemPrompt } from "./chat-prompt";
import { classifySearchCards } from "./dish-card-filter";

describe("classifySearchCards", () => {
  const dishMatch = {
    restaurant_name: "Tiffin Co",
    cuisine: "North Indian",
    match_type: "dish" as const,
  };
  const cuisineMatch = {
    restaurant_name: "Spice Corner",
    cuisine: "Biryani",
    match_type: "cuisine" as const,
  };
  const restaurantMatch = {
    restaurant_name: "Royal Biryani House",
    cuisine: "South Indian",
    match_type: "restaurant" as const,
  };

  it("caps no-q searches at 6 dish cards", () => {
    const many = Array.from({ length: 10 }, (_, idx) => ({
      restaurant_name: `Rest ${idx}`,
      cuisine: "Indian",
      match_type: "dish" as const,
    }));
    const res = classifySearchCards(many, false);
    assert.equal(res.mode, "matches");
    assert.equal(res.heading, null);
    assert.equal(res.dishes.length, 6);
  });

  it("shows only dish matches when at least one dish match exists", () => {
    const res = classifySearchCards([dishMatch, cuisineMatch, restaurantMatch], true);
    assert.equal(res.mode, "matches");
    assert.equal(res.heading, null);
    assert.deepEqual(res.dishes, [dishMatch]);
  });

  it("shows NO dish cards for cuisine-only or restaurant-only unmatched q results (Rule 1)", () => {
    assert.deepEqual(classifySearchCards([cuisineMatch], true), {
      mode: "none",
      heading: null,
      dishes: [],
    });
    assert.deepEqual(classifySearchCards([restaurantMatch], true), {
      mode: "none",
      heading: null,
      dishes: [],
    });
    assert.deepEqual(classifySearchCards([cuisineMatch, restaurantMatch], true), {
      mode: "none",
      heading: null,
      dishes: [],
    });
    assert.deepEqual(classifySearchCards([], true), {
      mode: "none",
      heading: null,
      dishes: [],
    });
  });

  it("classifies relaxed over-budget dish matches under the limit heading", () => {
    const overBudgetDish = {
      restaurant_name: "Spice Hub",
      cuisine: "Biryani",
      match_type: "dish" as const,
      over_budget: true,
      budget_limit: 300,
    };
    const res = classifySearchCards([overBudgetDish], true, {
      relaxedPrice: true,
      budgetLimit: 300,
      query: "biryani",
    });
    assert.equal(res.mode, "over_budget");
    assert.equal(res.heading, "Biryani options over your 300 limit");
    assert.equal(res.dishes.length, 1);
    assert.equal(res.dishes[0].over_budget, true);
  });
});

describe("system prompt rules for independent turns, restaurants near me, and present_dishes", () => {
  it("enforces latest-message focus, no-q grouped restaurants, no-match rules, and present_dishes", () => {
    const restoredHistory = [
      { role: "user", text: "find veg biryani under 300" },
      { role: "assistant", text: "Here are biryani options." },
      { role: "user", text: "restaurants near me" },
    ];
    assert.equal(restoredHistory.at(-1)?.text, "restaurants near me");

    const prompt = buildGenieSystemPrompt("english", new Date(), "Mumbai");
    assert.match(prompt, /latest user message/i);
    assert.match(prompt, /earlier messages are context only/i);
    assert.match(prompt, /do NOT repeat or continue an earlier search/i);
    assert.match(prompt, /Do not mention the cart, orders, or earlier topics/i);
    assert.match(prompt, /restaurants near me/i);
    assert.match(prompt, /plain no-q search_restaurants call/i);
    assert.match(prompt, /name, cuisine, nearest ETA/i);
    assert.match(prompt, /up to 6 dishes/i);
    assert.match(prompt, /present_dishes/i);
    assert.match(prompt, /highest rated/i);
    assert.match(prompt, /at most once per answer/i);
    assert.match(prompt, /relaxed_price/i);
    assert.match(prompt, /never claim it fits the limit/i);
    assert.match(prompt, /couldn't find any <q> dishes in Mumbai/i);
    assert.match(prompt, /related to the request/i);
    assert.match(prompt, /never guess reasons/i);
    assert.match(prompt, /concrete next step/i);
    assert.doesNotMatch(prompt, /restaurants may be closed/i);
  });
});
