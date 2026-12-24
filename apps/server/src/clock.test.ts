import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PublicUser } from "./auth.js";
import { createClock } from "./clock.js";
import { getOrder, placeOrder, previewOrder } from "./commerce/index.js";
import type {
  CommerceCartItem,
  CommerceOrderRecord,
  CommerceStore,
} from "./commerce/types.js";
import { isWithinOpenHours } from "./hours.js";

function makeTestUser(): PublicUser {
  return {
    id: "u-clock",
    email: "clock@example.com",
    is_test_user: true,
    city: "Mumbai",
    address: "12 MG Road, Mumbai",
    lat: 19.076,
    lng: 72.8777,
    diet: "veg",
    allergens: [],
    budget: 1000,
    created_at: new Date("2026-01-01T00:00:00Z"),
    updated_at: new Date("2026-01-01T00:00:00Z"),
  };
}

function makeOrderStore(): CommerceStore {
  const restaurant = {
    id: "R001",
    name: "Clock Bistro",
    city: "Mumbai",
    cuisine: "North Indian",
    lat: 19.076,
    lng: 72.8777,
    rating: 4.5,
    open_hours: "10:00-23:00",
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
      return [{ lat: restaurant.lat, lng: restaurant.lng }];
    },
    async getDishById(id) {
      return id === "D001" ? dish : null;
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
      confirmations.set(data.token_hash, { id: "c1", ...data, used_at: null });
    },
    async findConfirmationByHash(h) {
      return confirmations.get(h) ?? null;
    },
    async consumeConfirmation(h, userId, at) {
      const row = confirmations.get(h);
      if (!row || row.user_id !== userId || row.used_at || row.expires_at <= at) {
        return false;
      }
      row.used_at = at;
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
      for (const item of list) {
        created.push(await store.createOrder(item));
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
      const order = orders.find((o) => o.id === id)!;
      order.cancelled_at = at;
      return order;
    },
    async runInTransaction(fn) {
      return fn(store);
    },
  };

  return store;
}

describe("dev-only server test clock (TEST_NOW_IST)", () => {
  it("returns real time when no override is set", () => {
    const warnings: string[] = [];
    let realMs = Date.parse("2026-06-15T10:00:00.000Z");
    const clock = createClock({}, () => realMs, {
      warn: (m) => warnings.push(m),
    });

    assert.equal(clock.isOverrideActive(), false);
    assert.equal(clock.getOffsetMs(), 0);
    assert.equal(clock.now().getTime(), realMs);
    assert.equal(warnings.length, 0);

    realMs += 5000;
    assert.equal(clock.now().getTime(), realMs);
  });

  it("applies TEST_NOW_IST in Asia/Kolkata and keeps advancing", () => {
    const warnings: string[] = [];
    let realMs = Date.parse("2026-06-15T00:00:00.000Z");
    const clock = createClock(
      { NODE_ENV: "development", TEST_NOW_IST: "2026-06-15T13:00" },
      () => realMs,
      { warn: (m) => warnings.push(m) },
    );

    const expectedMs = Date.parse("2026-06-15T13:00:00+05:30");
    assert.equal(clock.isOverrideActive(), true);
    assert.equal(clock.now().getTime(), expectedMs);
    assert.equal(clock.getOffsetMs(), expectedMs - realMs);
    assert.ok(warnings.some((w) => w.includes("DEV TEST CLOCK ACTIVE")));

    realMs += 60_000;
    assert.equal(clock.now().getTime(), expectedMs + 60_000);
  });

  it("ignores invalid TEST_NOW_IST values with a warning", () => {
    for (const bad of ["not-a-date", "2026-02-30T10:00", "2026-06-15T25:00"]) {
      const warnings: string[] = [];
      const realMs = Date.parse("2026-06-15T10:00:00.000Z");
      const clock = createClock(
        { NODE_ENV: "development", TEST_NOW_IST: bad },
        () => realMs,
        { warn: (m) => warnings.push(m) },
      );

      assert.equal(clock.isOverrideActive(), false);
      assert.equal(clock.getOffsetMs(), 0);
      assert.equal(clock.now().getTime(), realMs);
      assert.ok(warnings.some((w) => w.includes("Invalid TEST_NOW_IST")));
    }
  });

  it("ignores TEST_NOW_IST in production, Render, and Vercel environments with a warning", () => {
    const envs: NodeJS.ProcessEnv[] = [
      { NODE_ENV: "production", TEST_NOW_IST: "2026-06-15T13:00" },
      { NODE_ENV: "development", RENDER: "true", TEST_NOW_IST: "2026-06-15T13:00" },
      { NODE_ENV: "development", VERCEL: "1", TEST_NOW_IST: "2026-06-15T13:00" },
    ];

    for (const env of envs) {
      const warnings: string[] = [];
      const realMs = Date.parse("2026-06-15T10:00:00.000Z");
      const clock = createClock(env, () => realMs, {
        warn: (m) => warnings.push(m),
      });
      assert.equal(clock.isOverrideActive(), false);
      assert.equal(clock.getOffsetMs(), 0);
      assert.equal(clock.now().getTime(), realMs);
      assert.ok(warnings.some((w) => w.includes("ignored")));
    }
  });

  it("treats a 10:00-23:00 restaurant as open at 13:00 IST and closed at 03:00 IST", () => {
    const openClock = createClock(
      { NODE_ENV: "development", TEST_NOW_IST: "2026-06-15T13:00" },
      () => Date.parse("2026-06-15T00:00:00.000Z"),
      { warn: () => undefined },
    );
    const closedClock = createClock(
      { NODE_ENV: "development", TEST_NOW_IST: "2026-06-15T03:00" },
      () => Date.parse("2026-06-15T00:00:00.000Z"),
      { warn: () => undefined },
    );

    assert.equal(isWithinOpenHours("10:00-23:00", openClock.now()), true);
    assert.equal(isWithinOpenHours("10:00-23:00", closedClock.now()), false);
  });

  it("places an order under the test clock and advances status and can_cancel as the clock advances", async () => {
    let realMs = Date.parse("2026-06-15T00:00:00.000Z");
    const clock = createClock(
      { NODE_ENV: "development", TEST_NOW_IST: "2026-06-15T13:00" },
      () => realMs,
      { warn: () => undefined },
    );

    const user = makeTestUser();
    const store = makeOrderStore();

    const preview = await previewOrder(user, { store, now: clock.now });
    const placed = await placeOrder(
      user,
      { confirmation_id: preview.confirmation_id },
      { store, now: clock.now },
    );
    const orderId = placed.orders[0].order_id;

    // t = 0 min -> PLACED (can_cancel: true)
    let tracked = await getOrder(user, orderId, { store, now: clock.now });
    assert.equal(tracked.status, "PLACED");
    assert.equal(tracked.can_cancel, true);

    // t = +1 min -> ACCEPTED (can_cancel: true)
    realMs += 1 * 60_000;
    tracked = await getOrder(user, orderId, { store, now: clock.now });
    assert.equal(tracked.status, "ACCEPTED");
    assert.equal(tracked.can_cancel, true);

    // t = +3 min -> PREPARING (can_cancel: false)
    realMs += 2 * 60_000;
    tracked = await getOrder(user, orderId, { store, now: clock.now });
    assert.equal(tracked.status, "PREPARING");
    assert.equal(tracked.can_cancel, false);

    // t = +8 min -> OUT_FOR_DELIVERY (can_cancel: false)
    realMs += 5 * 60_000;
    tracked = await getOrder(user, orderId, { store, now: clock.now });
    assert.equal(tracked.status, "OUT_FOR_DELIVERY");
    assert.equal(tracked.can_cancel, false);

    // t = +15 min -> DELIVERED (can_cancel: false)
    realMs += 7 * 60_000;
    tracked = await getOrder(user, orderId, { store, now: clock.now });
    assert.equal(tracked.status, "DELIVERED");
    assert.equal(tracked.can_cancel, false);
  });
});
