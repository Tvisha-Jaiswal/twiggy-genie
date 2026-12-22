import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sanitizeImageUrl } from "./commerce/image.js";
import { buildSearchResponse, resolveEffectiveSearchParams, searchQuerySchema } from "./search.js";

describe("sanitizeImageUrl and search image_url", () => {
  it("allows only https URLs and returns null for everything else", () => {
    assert.equal(
      sanitizeImageUrl("https://cdn.example.com/dishes/dosa.jpg"),
      "https://cdn.example.com/dishes/dosa.jpg",
    );
    assert.equal(
      sanitizeImageUrl("  https://cdn.example.com/dishes/dosa.jpg  "),
      "https://cdn.example.com/dishes/dosa.jpg",
    );
    assert.equal(sanitizeImageUrl("http://cdn.example.com/dishes/dosa.jpg"), null);
    assert.equal(sanitizeImageUrl("javascript:alert(1)"), null);
    assert.equal(sanitizeImageUrl("data:image/png;base64,abc"), null);
    assert.equal(sanitizeImageUrl("not a url"), null);
    assert.equal(sanitizeImageUrl(""), null);
    assert.equal(sanitizeImageUrl(null), null);
    assert.equal(sanitizeImageUrl(undefined), null);
  });

  it("includes sanitized image_url in search results", () => {
    const baseRestaurant = {
      id: "R001",
      name: "Spice Hub",
      city: "Bengaluru",
      cuisine: "South Indian",
      lat: 12.9716,
      lng: 77.5946,
      rating: 4.5,
      open_hours: "10:00-23:00",
      is_open: true,
      price_band: 2,
    };

    const dishes = [
      {
        id: "D1",
        restaurant_id: "R001",
        name: "HTTPS Dosa",
        veg_type: "veg",
        jain_friendly: false,
        spice_level: 2,
        allergens: [],
        price: 150,
        prep_minutes: 10,
        rating: 4.8,
        image_url: "https://cdn.example.com/dosa.jpg",
        restaurant: baseRestaurant,
      },
      {
        id: "D2",
        restaurant_id: "R001",
        name: "HTTP Idli",
        veg_type: "veg",
        jain_friendly: true,
        spice_level: 1,
        allergens: [],
        price: 100,
        prep_minutes: 10,
        rating: 4.5,
        image_url: "http://insecure.example.com/idli.jpg",
        restaurant: baseRestaurant,
      },
      {
        id: "D3",
        restaurant_id: "R001",
        name: "Null Vada",
        veg_type: "veg",
        jain_friendly: true,
        spice_level: 1,
        allergens: [],
        price: 80,
        prep_minutes: 10,
        rating: 4.0,
        image_url: null,
        restaurant: baseRestaurant,
      },
    ];

    const params = resolveEffectiveSearchParams(
      {
        city: "Bengaluru",
        lat: 12.9716,
        lng: 77.5946,
        diet: "veg",
        allergens: [],
        budget: null,
      },
      searchQuerySchema.parse({}),
    );

    const response = buildSearchResponse(
      dishes,
      [{ lat: 12.9716, lng: 77.5946 }],
      params,
      new Date("2026-12-21T06:30:00Z"),
    );

    assert.equal(response.results[0].image_url, "https://cdn.example.com/dosa.jpg");
    assert.equal(response.results[1].image_url, null);
    assert.equal(response.results[2].image_url, null);
  });
});
