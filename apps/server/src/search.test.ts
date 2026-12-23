import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  averageCoordinates,
  calculateEtaMinutes,
  haversineKm,
  MINUTES_PER_KM,
  ROAD_DISTANCE_FACTOR,
} from "./geo.js";
import { isWithinOpenHours } from "./hours.js";
import {
  buildUnverifiedAllergenWarning,
  classifyAllergens,
  hasBlockedAllergen,
  isDishAllowed,
  matchesDiet,
} from "./safety/index.js";
import {
  buildSearchResponse,
  resolveEffectiveSearchParams,
  searchQuerySchema,
  type SearchDishRow,
} from "./search.js";

const sampleDishes = {
  vegJain: {
    name: "Idli Sambar",
    veg_type: "veg",
    jain_friendly: true,
    allergens: [],
  },
  vegNonJain: {
    name: "Masala Dosa",
    veg_type: "veg",
    jain_friendly: false,
    allergens: ["dairy"],
  },
  eggDish: {
    name: "Egg Curry",
    veg_type: "egg",
    jain_friendly: false,
    allergens: ["egg"],
  },
  nonVegDish: {
    name: "Chicken Biryani",
    veg_type: "nonveg",
    jain_friendly: false,
    allergens: [],
  },
};

const defaultProfile = {
  city: "Bengaluru",
  lat: null,
  lng: null,
  diet: "nonveg" as const,
  allergens: [],
  budget: null,
};

function makeDishRow(overrides: Partial<SearchDishRow> = {}): SearchDishRow {
  const baseRestaurant = {
    id: "R001",
    name: "Spice House",
    city: "Bengaluru",
    cuisine: "South Indian",
    lat: 12.9716,
    lng: 77.5946,
    rating: 4.5,
    open_hours: "10:00-23:00",
    is_open: true,
    price_band: 2,
  };

  return {
    id: "D0001",
    restaurant_id: baseRestaurant.id,
    name: "Masala Dosa",
    veg_type: "veg",
    jain_friendly: false,
    spice_level: 2,
    allergens: [],
    price: 180,
    prep_minutes: 15,
    rating: 4.4,
    ...overrides,
    restaurant: {
      ...baseRestaurant,
      ...(overrides.restaurant ?? {}),
    },
  };
}

describe("diet rules", () => {
  it("veg allows only veg dishes", () => {
    assert.equal(matchesDiet(sampleDishes.vegJain, "veg"), true);
    assert.equal(matchesDiet(sampleDishes.vegNonJain, "veg"), true);
    assert.equal(matchesDiet(sampleDishes.eggDish, "veg"), false);
    assert.equal(matchesDiet(sampleDishes.nonVegDish, "veg"), false);
  });

  it("jain allows only veg dishes that are jain_friendly", () => {
    assert.equal(matchesDiet(sampleDishes.vegJain, "jain"), true);
    assert.equal(matchesDiet(sampleDishes.vegNonJain, "jain"), false);
    assert.equal(matchesDiet(sampleDishes.eggDish, "jain"), false);
    assert.equal(matchesDiet(sampleDishes.nonVegDish, "jain"), false);
    assert.equal(
      matchesDiet({ veg_type: "nonveg", jain_friendly: true }, "jain"),
      false,
    );
  });

  it("eggetarian allows veg and egg dishes only", () => {
    assert.equal(matchesDiet(sampleDishes.vegJain, "eggetarian"), true);
    assert.equal(matchesDiet(sampleDishes.eggDish, "eggetarian"), true);
    assert.equal(matchesDiet(sampleDishes.nonVegDish, "eggetarian"), false);
  });

  it("nonveg allows all dishes", () => {
    assert.equal(matchesDiet(sampleDishes.vegJain, "nonveg"), true);
    assert.equal(matchesDiet(sampleDishes.eggDish, "nonveg"), true);
    assert.equal(matchesDiet(sampleDishes.nonVegDish, "nonveg"), true);
  });
});

describe("allergen rules", () => {
  it("excludes tracked allergens", () => {
    const blocked = classifyAllergens([
      "peanut",
      "dairy",
      "gluten",
      "soy",
      "egg",
      "shellfish",
      "tree_nut",
    ]);
    assert.deepEqual(blocked.unverified, []);
    assert.equal(
      hasBlockedAllergen({ name: "Peanut Chutney", allergens: ["peanut"] }, blocked),
      true,
    );
    assert.equal(
      hasBlockedAllergen({ name: "Paneer Tikka", allergens: ["dairy"] }, blocked),
      true,
    );
    assert.equal(
      hasBlockedAllergen({ name: "Plain Rice", allergens: [] }, blocked),
      false,
    );
    assert.equal(
      isDishAllowed(
        {
          name: "Butter Naan",
          veg_type: "veg",
          jain_friendly: false,
          allergens: ["dairy", "gluten"],
        },
        { diet: "veg", allergens: ["dairy"] },
      ),
      false,
    );
  });

  it("maps obvious variants to tracked allergens", () => {
    const cases: Array<[string, string]> = [
      ["peanuts", "peanut"],
      ["Groundnut", "peanut"],
      ["MILK", "dairy"],
      ["prawn", "shellfish"],
      ["cashew", "tree_nut"],
      ["Almond", "tree_nut"],
      ["wheat", "gluten"],
    ];

    for (const [variant, expected] of cases) {
      const classified = classifyAllergens([variant]);
      assert.deepEqual(classified.tracked, [expected]);
      assert.deepEqual(classified.unverified, []);
      assert.equal(
        hasBlockedAllergen({ name: "Mystery Dish", allergens: [expected] }, classified),
        true,
      );
    }
  });

  it("handles unknown allergens without rejecting, excluding matching dish names and warning without claiming safe", () => {
    const parsed = searchQuerySchema.safeParse({
      allergens: "sesame, peanuts, mustard",
    });
    assert.equal(parsed.success, true);

    const dishes = [
      makeDishRow({ id: "D001", name: "Sesame Noodles", allergens: [] }),
      makeDishRow({ id: "D002", name: "Mustard Fish Curry", allergens: [] }),
      makeDishRow({ id: "D003", name: "Peanut Poha", allergens: ["peanut"] }),
      makeDishRow({ id: "D004", name: "Plain Idli", allergens: [] }),
    ];

    const params = resolveEffectiveSearchParams(defaultProfile, parsed.data);
    // 12:00 IST = 06:30 UTC
    const noonIst = new Date("2026-12-21T06:30:00Z");
    const response = buildSearchResponse(
      dishes,
      [{ lat: 12.9716, lng: 77.5946 }],
      params,
      noonIst,
    );

    assert.deepEqual(response.unverified_allergens, ["sesame", "mustard"]);
    assert.ok(response.warning);
    assert.match(response.warning, /cannot confirm/i);
    assert.match(response.warning, /sesame/i);
    assert.match(response.warning, /mustard/i);
    assert.doesNotMatch(response.warning, /\bsafe\b/i);
    assert.deepEqual(
      response.results.map((r) => r.dish_id),
      ["D004"],
    );

    const warningOnly = buildUnverifiedAllergenWarning(["kiwi"]);
    assert.ok(warningOnly);
    assert.doesNotMatch(warningOnly, /\bsafe\b/i);
  });
});

describe("ETA and coordinates", () => {
  it("uses haversine distance with road factor and Math.ceil for ETA", () => {
    const origin = { lat: 12.9716, lng: 77.5946 };
    const sameSpotEta = calculateEtaMinutes(15, origin, origin);
    assert.equal(sameSpotEta, 15);

    const nearby = { lat: 12.9896, lng: 77.5946 }; // ~2.00 km north
    const km = haversineKm(origin, nearby);
    assert.ok(km > 1.99 && km < 2.02);

    // 15 + (2.0015 * 1.3) * 3 = ~22.81 -> Math.ceil gives 23 (without road factor it would be 22)
    const eta = calculateEtaMinutes(15, origin, nearby);
    assert.equal(ROAD_DISTANCE_FACTOR, 1.3);
    assert.equal(MINUTES_PER_KM, 3);
    assert.equal(eta, Math.ceil(15 + km * ROAD_DISTANCE_FACTOR * MINUTES_PER_KM));
    assert.equal(eta, 23);
  });

  it("uses the city average coordinates when profile lat/lng are null", () => {
    const r1 = { lat: 12.9, lng: 77.5 };
    const r2 = { lat: 13.1, lng: 77.7 };
    const avg = averageCoordinates([r1, r2]);
    assert.ok(avg);
    assert.ok(Math.abs(avg.lat - 13.0) < 1e-9);
    assert.ok(Math.abs(avg.lng - 77.6) < 1e-9);

    const dishes = [
      makeDishRow({
        id: "D010",
        prep_minutes: 10,
        restaurant: {
          id: "R1",
          name: "A",
          city: "Bengaluru",
          cuisine: "South Indian",
          lat: 12.9,
          lng: 77.5,
          rating: 4,
          open_hours: "10:00-23:00",
          is_open: true,
          price_band: 2,
        },
      }),
      makeDishRow({
        id: "D011",
        prep_minutes: 10,
        restaurant: {
          id: "R2",
          name: "B",
          city: "Bengaluru",
          cuisine: "South Indian",
          lat: 13.1,
          lng: 77.7,
          rating: 4,
          open_hours: "10:00-23:00",
          is_open: true,
          price_band: 2,
        },
      }),
    ];

    const parsed = searchQuerySchema.parse({});
    const params = resolveEffectiveSearchParams(defaultProfile, parsed);
    const response = buildSearchResponse(
      dishes,
      [r1, r2],
      params,
      new Date("2026-12-21T06:30:00Z"),
    );

    assert.equal(response.results.length, 2);
    assert.equal(response.results[0].eta_minutes, response.results[1].eta_minutes);
    assert.equal("description" in response.results[0], false);
  });
});

describe("opening hours in Asia/Kolkata", () => {
  it("handles standard daytime hours", () => {
    // 09:59 IST = 04:29 UTC
    assert.equal(isWithinOpenHours("10:00-23:00", new Date("2026-12-21T04:29:00Z")), false);
    // 10:00 IST = 04:30 UTC
    assert.equal(isWithinOpenHours("10:00-23:00", new Date("2026-12-21T04:30:00Z")), true);
    // 22:59 IST = 17:29 UTC
    assert.equal(isWithinOpenHours("10:00-23:00", new Date("2026-12-21T17:29:00Z")), true);
    // 23:00 IST = 17:30 UTC
    assert.equal(isWithinOpenHours("10:00-23:00", new Date("2026-12-21T17:30:00Z")), false);
  });

  it("handles overnight hours that cross midnight (18:00-02:00)", () => {
    // 17:59 IST = 12:29 UTC
    assert.equal(isWithinOpenHours("18:00-02:00", new Date("2026-12-21T12:29:00Z")), false);
    // 18:00 IST = 12:30 UTC
    assert.equal(isWithinOpenHours("18:00-02:00", new Date("2026-12-21T12:30:00Z")), true);
    // 00:00 IST = 18:30 UTC previous day
    assert.equal(isWithinOpenHours("18:00-02:00", new Date("2026-12-20T18:30:00Z")), true);
    // 01:59 IST = 20:29 UTC previous day
    assert.equal(isWithinOpenHours("18:00-02:00", new Date("2026-12-20T20:29:00Z")), true);
    // 02:00 IST = 20:30 UTC previous day
    assert.equal(isWithinOpenHours("18:00-02:00", new Date("2026-12-20T20:30:00Z")), false);
  });
});

describe("search response limits and closed restaurants", () => {
  it("excludes closed restaurants and caps results at 20 without description", () => {
    const dishes: SearchDishRow[] = Array.from({ length: 25 }, (_, i) =>
      makeDishRow({
        id: `D${String(i + 1).padStart(4, "0")}`,
        rating: 4.0,
      }),
    );
    dishes.push(
      makeDishRow({
        id: "D9999",
        rating: 5.0,
        restaurant: {
          id: "R999",
          name: "Closed Spot",
          city: "Bengaluru",
          cuisine: "South Indian",
          lat: 12.9716,
          lng: 77.5946,
          rating: 5.0,
          open_hours: "10:00-23:00",
          is_open: false,
          price_band: 2,
        },
      }),
    );

    const parsed = searchQuerySchema.parse({});
    const params = resolveEffectiveSearchParams(defaultProfile, parsed);
    const response = buildSearchResponse(
      dishes,
      [{ lat: 12.9716, lng: 77.5946 }],
      params,
      new Date("2026-12-21T06:30:00Z"),
    );

    assert.equal(response.count, 20);
    assert.equal(response.results.length, 20);
    assert.equal(response.results.some((r) => r.dish_id === "D9999"), false);
    assert.equal(response.results.every((r) => !("description" in r)), true);
  });

  it("ignores query city, lat, and lng and takes them only from the saved profile", () => {
    const parsed = searchQuerySchema.parse({
      city: "Mumbai",
      lat: 19.076,
      lng: 72.8777,
    });
    const params = resolveEffectiveSearchParams(
      {
        city: "Pune",
        lat: 18.5204,
        lng: 73.8567,
        diet: "veg",
        allergens: ["peanut"],
        budget: 300,
      },
      parsed,
    );

    assert.equal(params.city, "Pune");
    assert.equal(params.lat, 18.5204);
    assert.equal(params.lng, 73.8567);
  });

  it("ranks dish matches before cuisine and restaurant-only matches even with >20 higher-rated restaurant matches", () => {
    const dishes: SearchDishRow[] = Array.from({ length: 25 }, (_, i) =>
      makeDishRow({
        id: `D_REST_${String(i + 1).padStart(2, "0")}`,
        name: `Plain Idli ${i + 1}`,
        rating: 5.0,
        restaurant: {
          id: `R_REST_${i + 1}`,
          name: `Royal Biryani House ${i + 1}`,
          city: "Bengaluru",
          cuisine: "South Indian",
          lat: 12.9716,
          lng: 77.5946,
          rating: 5.0,
          open_hours: "10:00-23:00",
          is_open: true,
          price_band: 2,
        },
      }),
    );

    // One cuisine-only match (rating 4.9)
    dishes.push(
      makeDishRow({
        id: "D_CUISINE_1",
        name: "Raita Bowl",
        rating: 4.9,
        restaurant: {
          id: "R_CUISINE_1",
          name: "Spice Corner",
          city: "Bengaluru",
          cuisine: "Biryani",
          lat: 12.9716,
          lng: 77.5946,
          rating: 4.8,
          open_hours: "10:00-23:00",
          is_open: true,
          price_band: 2,
        },
      }),
    );

    // One dish-name match with lower rating (3.5) — must still appear FIRST!
    dishes.push(
      makeDishRow({
        id: "D_DISH_1",
        name: "Veg Dum Biryani",
        rating: 3.5,
        restaurant: {
          id: "R_DISH_1",
          name: "Tiffin Co",
          city: "Bengaluru",
          cuisine: "North Indian",
          lat: 12.9716,
          lng: 77.5946,
          rating: 4.0,
          open_hours: "10:00-23:00",
          is_open: true,
          price_band: 2,
        },
      }),
    );

    const parsed = searchQuerySchema.parse({ q: "biryani" });
    const params = resolveEffectiveSearchParams(defaultProfile, parsed);
    const response = buildSearchResponse(
      dishes,
      [{ lat: 12.9716, lng: 77.5946 }],
      params,
      new Date("2026-12-21T06:30:00Z"),
    );

    assert.equal(response.count, 20);
    assert.equal(response.results[0].dish_id, "D_DISH_1");
    assert.equal(response.results[0].match_type, "dish");
    assert.equal(response.results[1].dish_id, "D_CUISINE_1");
    assert.equal(response.results[1].match_type, "cuisine");
    assert.equal(response.results[2].match_type, "restaurant");
    assert.equal(
      response.results.slice(2).every((r) => r.match_type === "restaurant"),
      true,
    );
  });
});
