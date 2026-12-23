import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { selectDishGridsForTurn } from "./dish-card-filter";
import {
  createDishCatalogTracker,
  detectRequestedDietFromText,
} from "./present-dishes";
import { trimToolResult } from "./trim-tool-result";

describe("present_dishes local tool and menu safety", () => {
  const mixedMenu = {
    restaurant: { id: "R001", name: "Royal Kitchen", cuisine: "Biryani", rating: 4.5 },
    dishes: [
      {
        dish_id: "D1",
        restaurant_id: "R001",
        name: "Veg Dum Biryani",
        veg_type: "veg",
        price: 260,
        rating: 4.7,
        allowed_for_profile: true,
      },
      {
        dish_id: "D2",
        restaurant_id: "R001",
        name: "Chicken Biryani",
        veg_type: "nonveg",
        price: 320,
        rating: 4.9,
        allowed_for_profile: true,
      },
      {
        dish_id: "D3",
        restaurant_id: "R001",
        name: "Peanut Paneer Biryani",
        veg_type: "veg",
        price: 280,
        rating: 4.8,
        allowed_for_profile: false,
        safety_reasons: ["Contains peanut"],
      },
      {
        dish_id: "D4",
        restaurant_id: "R001",
        name: "Paneer Hyderabadi Biryani",
        veg_type: "veg",
        price: 290,
        rating: 4.6,
        allowed_for_profile: true,
      },
    ],
  };

  it("drops non-veg, profile-unsafe, and unknown dish IDs for 'highest rated veg biryani'", () => {
    const diet = detectRequestedDietFromText("highest rated veg biryani");
    assert.equal(diet, "veg");

    const tracker = createDishCatalogTracker(diet);
    tracker.recordToolResult("get_menu", mixedMenu);

    const res = tracker.present({
      dish_ids: ["D4", "D2", "D3", "UNKNOWN-99", "D1", "D4"],
      heading: "Highest rated veg biryani",
    });

    assert.equal(res.heading, "Highest rated veg biryani");
    // Keeps caller order, drops duplicates, non-veg (D2), unsafe (D3), and unknown IDs
    assert.deepEqual(
      res.dishes.map((d) => d.dish_id),
      ["D4", "D1"],
    );
    assert.deepEqual(res.dropped_ids, ["D2", "D3", "UNKNOWN-99"]);

    // Second call in the same answer is blocked as already presented
    const second = tracker.present({ dish_ids: ["D1"] });
    assert.equal(second.already_presented, true);
    assert.equal(second.count, 0);
  });

  it("never auto-dumps full get_menu when present_dishes is not called", () => {
    const grids = selectDishGridsForTurn(
      [{ toolName: "get_menu", input: { restaurant_id: "R001" }, output: mixedMenu }],
      "veg",
      "m1",
    );
    assert.equal(grids.length, 0);
  });

  it("renders ONLY present_dishes cards when both get_menu and present_dishes ran", () => {
    const diet = detectRequestedDietFromText("highest rated veg biryani");
    const tracker = createDishCatalogTracker(diet);
    tracker.recordToolResult("get_menu", mixedMenu);
    const presented = tracker.present({
      dish_ids: ["D1", "D2"],
      heading: "Top veg biryani",
    });

    const grids = selectDishGridsForTurn(
      [
        { toolName: "get_menu", input: { restaurant_id: "R001" }, output: mixedMenu },
        { toolName: "present_dishes", input: { dish_ids: ["D1", "D2"] }, output: presented },
      ],
      diet,
      "m2",
    );

    assert.equal(grids.length, 1);
    assert.equal(grids[0].heading, "Top veg biryani");
    assert.deepEqual(
      grids[0].dishes.map((d) => d.dish_id),
      ["D1"],
    );
  });

  it("caps presented dishes at 6", () => {
    const tracker = createDishCatalogTracker(null);
    const results = Array.from({ length: 10 }, (_, idx) => ({
      dish_id: `D${idx + 1}`,
      restaurant_id: "R1",
      name: `Dish ${idx + 1}`,
      restaurant_name: "Kitchen",
      veg_type: "veg",
      price: 100 + idx * 10,
      match_type: "dish",
    }));
    tracker.recordToolResult("search_restaurants", { results });
    const presented = tracker.present({
      dish_ids: results.map((r) => r.dish_id),
    });
    assert.equal(presented.count, 6);
    assert.equal(presented.dishes.length, 6);
  });

  it("preserves rating, restaurant_id, veg_type, and jain_friendly in trimmed search and menu results", () => {
    const trimmedSearch = trimToolResult("search_restaurants", {
      results: [
        {
          dish_id: "D1",
          restaurant_id: "R1",
          name: "Veg Biryani",
          restaurant_name: "Spice",
          veg_type: "veg",
          price: 240,
          eta_minutes: 25,
          rating: 4.8,
          restaurant_rating: 4.6,
          jain_friendly: true,
          match_type: "dish",
          description: "Should be stripped",
        },
      ],
    }) as { results: Array<Record<string, unknown>> };

    assert.equal(trimmedSearch.results[0].rating, 4.8);
    assert.equal(trimmedSearch.results[0].restaurant_rating, 4.6);
    assert.equal(trimmedSearch.results[0].restaurant_id, "R1");
    assert.equal(trimmedSearch.results[0].veg_type, "veg");
    assert.equal(trimmedSearch.results[0].jain_friendly, true);
    assert.equal("description" in trimmedSearch.results[0], false);

    const trimmedMenu = trimToolResult("get_menu", mixedMenu) as {
      dishes: Array<Record<string, unknown>>;
    };
    assert.equal(trimmedMenu.dishes[0].rating, 4.7);
    assert.equal(trimmedMenu.dishes[0].restaurant_id, "R001");
    assert.equal(trimmedMenu.dishes[0].veg_type, "veg");
  });
});
