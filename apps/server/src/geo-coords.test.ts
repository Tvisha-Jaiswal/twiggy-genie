import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PublicUser } from "./auth.js";
import { placeOrder, previewOrder } from "./commerce/index.js";
import type {
  CommerceCartItem,
  CommerceOrderRecord,
  CommerceStore,
} from "./commerce/types.js";
import {
  averageCoordinates,
  calculateEtaMinutes,
  MAX_CITY_DISTANCE_KM,
  resolveEffectiveUserCoords,
} from "./geo.js";
import { buildProfileUpdateData, updateProfileSchema } from "./profile.js";
import { buildSearchResponse, type SearchDishRow } from "./search.js";

function makeUser(overrides: Partial<PublicUser> = {}): PublicUser {
  return {
    id: "u-1",
    email: "user@example.com",
    city: "Mumbai",
    address: "12 Marine Drive, Mumbai",
    lat: null,
    lng: null,
    diet: "veg",
    allergens: [],
    budget: 500,
    is_test_user: false,
    created_at: new Date("2026-01-01T00:00:00Z"),
    updated_at: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

function makeInMemoryStore(restaurantCoords: { lat: number; lng: number }[]): CommerceStore {
  const restaurant = {
    id: "R001",
    name: "Mumbai Spice",
    city: "Mumbai",
    cuisine: "North Indian",
    lat: restaurantCoords[0].lat,
    lng: restaurantCoords[0].lng,
    rating: 4.5,
    open_hours: "00:00-23:59",
    is_open: true,
    price_band: 2,
  };
  const dish = {
    id: "D001",
    restaurant_id: "R001",
    name: "Paneer Tikka",
    veg_type: "veg",
    jain_friendly: true,
    spice_level: 2,
    allergens: [],
    price: 250,
    prep_minutes: 20,
    rating: 4.6,
    image_url: null,
    restaurant,
  };

  let cart: CommerceCartItem[] = [{ dish_id: "D001", quantity: 1, dish }];
  const confirmations = new Map<
    string,
    {
      id: string;
      token_hash: string;
      user_id: string;
      snapshot_hash: string;
      total: number;
      unverified_allergens: string[];
      expires_at: Date;
      used_at: Date | null;
    }
  >();
  const orders: CommerceOrderRecord[] = [];

  const store: CommerceStore = {
    async getRestaurantWithDishes() {
      return { restaurant, dishes: [dish] };
    },
    async getCityRestaurantCoordinates() {
      return restaurantCoords;
    },
    async getDishById(dishId) {
      return dishId === "D001" ? dish : null;
    },
    async getCartItems() {
      return cart;
    },
    async upsertCartItem(_u, _d, q) {
      cart = [{ dish_id: "D001", quantity: q, dish }];
    },
    async deleteCartItem() {
      cart = [];
      return true;
    },
    async clearCart() {
      cart = [];
    },
    async createConfirmation(data) {
      confirmations.set(data.token_hash, {
        id: "conf-1",
        ...data,
        used_at: null,
      });
    },
    async findConfirmationByHash(tokenHash) {
      return confirmations.get(tokenHash) ?? null;
    },
    async consumeConfirmation(tokenHash, userId, now) {
      const row = confirmations.get(tokenHash);
      if (!row || row.user_id !== userId || row.used_at || row.expires_at <= now) {
        return false;
      }
      row.used_at = now;
      return true;
    },
    async createOrder(data) {
      const order: CommerceOrderRecord = {
        id: `ord-${orders.length + 1}`,
        checkout_id: data.checkout_id,
        user_id: data.user_id,
        restaurant_id: data.restaurant_id,
        restaurant_name: restaurant.name,
        delivery_address: data.delivery_address,
        delivery_lat: data.delivery_lat,
        delivery_lng: data.delivery_lng,
        total: data.total,
        eta_minutes: data.eta_minutes,
        unverified_allergens: data.unverified_allergens,
        allergens_acknowledged: data.allergens_acknowledged,
        high_value_confirmed: data.high_value_confirmed,
        placed_at: data.placed_at,
        cancelled_at: null,
        items: data.items.map((item) => ({ ...item, image_url: null })),
      };
      orders.push(order);
      return order;
    },
    async createOrders(list) {
      const created: CommerceOrderRecord[] = [];
      for (const d of list) {
        created.push(await store.createOrder(d));
      }
      return created;
    },
    async listOrders() {
      return orders;
    },
    async getOrderById(_u, id) {
      return orders.find((o) => o.id === id) ?? null;
    },
    async markOrderCancelled(_u, id, at) {
      const o = orders.find((x) => x.id === id)!;
      o.cancelled_at = at;
      return o;
    },
    async runInTransaction(fn) {
      return fn(store);
    },
  };

  return store;
}

describe("50km stale/far-away coordinate guard and city-change clearing", () => {
  const mumbaiCoords = [
    { lat: 19.076, lng: 72.8777 },
    { lat: 19.12, lng: 72.85 },
  ];
  const mumbaiCentre = averageCoordinates(mumbaiCoords)!;
  const delhiCoords = { lat: 28.6139, lng: 77.209 }; // ~1,150 km from Mumbai
  const nearbyMumbaiCoords = { lat: 19.09, lng: 72.88 }; // ~2 km from centre

  it("keeps nearby coordinates and falls back to city centre when null or >50km away", () => {
    assert.equal(MAX_CITY_DISTANCE_KM, 50);
    assert.deepEqual(resolveEffectiveUserCoords(null, mumbaiCentre), mumbaiCentre);
    assert.deepEqual(
      resolveEffectiveUserCoords(nearbyMumbaiCoords, mumbaiCentre),
      nearbyMumbaiCoords,
    );
    assert.deepEqual(
      resolveEffectiveUserCoords(delhiCoords, mumbaiCentre),
      mumbaiCentre,
    );
  });

  it("search ignores far-away saved lat/lng and preserves exact city-average ETA when null", () => {
    const sampleDish: SearchDishRow = {
      id: "D001",
      restaurant_id: "R001",
      name: "Paneer Tikka",
      veg_type: "veg",
      jain_friendly: true,
      spice_level: 2,
      allergens: [],
      price: 250,
      prep_minutes: 20,
      rating: 4.7,
      image_url: null,
      restaurant: {
        id: "R001",
        name: "Mumbai Spice",
        city: "Mumbai",
        cuisine: "North Indian",
        lat: mumbaiCoords[0].lat,
        lng: mumbaiCoords[0].lng,
        rating: 4.5,
        open_hours: "00:00-23:59",
        is_open: true,
        price_band: 2,
      },
    };
    const expectedCityEta = calculateEtaMinutes(20, mumbaiCentre, mumbaiCoords[0]);
    const now = new Date("2026-06-01T08:00:00Z");

    const noCoordsRes = buildSearchResponse(
      [sampleDish],
      mumbaiCoords,
      {
        city: "Mumbai",
        lat: null,
        lng: null,
        diet: "veg",
        allergens: [],
      },
      now,
    );
    const farCoordsRes = buildSearchResponse(
      [sampleDish],
      mumbaiCoords,
      {
        city: "Mumbai",
        lat: delhiCoords.lat,
        lng: delhiCoords.lng,
        diet: "veg",
        allergens: [],
      },
      now,
    );

    assert.equal(noCoordsRes.results[0].eta_minutes, expectedCityEta);
    assert.equal(farCoordsRes.results[0].eta_minutes, expectedCityEta);
  });

  it("preview and place use city-centre ETA when real user has far-away coordinates, and eval users stay unaffected", async () => {
    const expectedCityEta = calculateEtaMinutes(20, mumbaiCentre, mumbaiCoords[0]);
    const now = new Date("2026-06-01T08:00:00Z");

    // Real user with stale Delhi coordinates while city is Mumbai
    const staleRealUser = makeUser({
      city: "Mumbai",
      address: "12 Marine Drive, Mumbai",
      lat: delhiCoords.lat,
      lng: delhiCoords.lng,
      is_test_user: false,
    });
    const realStore = makeInMemoryStore(mumbaiCoords);
    const realPreview = await previewOrder(staleRealUser, { store: realStore, now: () => now });
    assert.equal(realPreview.restaurants[0].eta_minutes, expectedCityEta);
    const placed = await placeOrder(
      staleRealUser,
      { confirmation_id: realPreview.confirmation_id },
      { store: realStore, now: () => now },
    );
    assert.equal(placed.orders[0].eta_minutes, expectedCityEta);

    // Eval-token test user with NO saved address and NO saved coordinates works unchanged
    const evalUser = makeUser({
      city: "Mumbai",
      address: null,
      lat: null,
      lng: null,
      is_test_user: true,
    });
    const evalStore = makeInMemoryStore(mumbaiCoords);
    const evalPreview = await previewOrder(evalUser, { store: evalStore, now: () => now });
    assert.equal(evalPreview.is_test_default_address, true);
    assert.equal(evalPreview.delivery_address, "TEST ADDRESS - City centre, Mumbai");
    assert.equal(evalPreview.restaurants[0].eta_minutes, expectedCityEta);
  });

  it("clears lat/lng when PUT /api/profile changes city without new valid coordinates", () => {
    const changeOnlyCity = updateProfileSchema.parse({ city: "Delhi" });
    assert.deepEqual(buildProfileUpdateData("Mumbai", changeOnlyCity), {
      city: "Delhi",
      lat: null,
      lng: null,
    });

    const changeCityWithCoords = updateProfileSchema.parse({
      city: "Delhi",
      lat: 28.6139,
      lng: 77.209,
    });
    assert.deepEqual(buildProfileUpdateData("Mumbai", changeCityWithCoords), {
      city: "Delhi",
      lat: 28.6139,
      lng: 77.209,
    });

    // Same city (case-insensitive) does NOT wipe existing coordinates
    const sameCityCase = updateProfileSchema.parse({ city: "mumbai", budget: 400 });
    assert.deepEqual(buildProfileUpdateData("Mumbai", sameCityCase), {
      city: "mumbai",
      budget: 400,
    });
  });
});
