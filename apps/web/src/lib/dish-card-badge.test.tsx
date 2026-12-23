import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CartProvider } from "@/components/CartContext";
import { DishCardGrid } from "@/components/DishCardGrid";

describe("DishCardGrid over_budget badge", () => {
  it("renders heading, 'Over your limit' badge, accent price, and Add button for relaxed cards", () => {
    const html = renderToStaticMarkup(
      <CartProvider initialHasLocation={true}>
        <DishCardGrid
          heading="Biryani options over your 300 limit"
          dishes={[
            {
              dish_id: "D1",
              restaurant_id: "R1",
              name: "Veg Dum Biryani",
              restaurant_name: "Spice Hub",
              veg_type: "veg",
              price: 360,
              eta_minutes: 30,
              rating: 4.9,
              restaurant_rating: 4.6,
              match_type: "dish",
              over_budget: true,
              budget_limit: 300,
            },
          ]}
        />
      </CartProvider>,
    );

    assert.match(html, /Biryani options over your 300 limit/);
    assert.match(html, /Over your limit/);
    assert.match(html, /★ 4\.9/);
    assert.match(html, /Rest\. ★ 4\.6/);
    assert.match(html, /text-\[#e06a0a\]/);
    assert.match(html, /₹360/);
    assert.match(html, />Add</);
  });

  it("does not render 'Over your limit' badge for strict within-budget cards", () => {
    const html = renderToStaticMarkup(
      <CartProvider initialHasLocation={true}>
        <DishCardGrid
          dishes={[
            {
              dish_id: "D2",
              restaurant_id: "R1",
              name: "Classic Veg Biryani",
              restaurant_name: "Tiffin Co",
              veg_type: "veg",
              price: 250,
              eta_minutes: 25,
              match_type: "dish",
            },
          ]}
        />
      </CartProvider>,
    );

    assert.doesNotMatch(html, /Over your limit/);
    assert.match(html, /₹250/);
  });
});
