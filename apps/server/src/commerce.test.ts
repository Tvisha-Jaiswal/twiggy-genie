import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evalTokenSchema, type PublicUser } from "./auth.js";
import { CommerceError } from "./commerce/errors.js";
import {
  addCartItem,
  cancelOrder,
  CONFIRMATION_TTL_MS,
  getCart,
  getLatestCheckoutOrders,
  getMenu,
  getOrder,
  HIGH_VALUE_THRESHOLD,
  MAX_CART_RESTAURANTS,
  placeOrder,
  previewOrder,
  removeCartItem,
  updateCartItem,
} from "./commerce/index.js";
import { addCartItemSchema, updateCartItemSchema } from "./commerce/routes.js";
import { canCancelOrderStatus, computeOrderStatus } from "./commerce/status.js";
import type {
  CommerceConfirmationRecord,
  CommerceDish,
  CommerceOrderRecord,
  CommerceRestaurant,
  CommerceStore,
  CreateOrderInput,
} from "./commerce/types.js";

function createInMemoryCommerceStore() {
  const restaurants = new Map<string, CommerceRestaurant>([
    [
      "R001",
      {
        id: "R001",
        name: "Spice Hub",
        city: "Bengaluru",
        cuisine: "South Indian",
        lat: 12.9716,
        lng: 77.5946,
        rating: 4.6,
        open_hours: "10:00-23:00",
        is_open: true,
        price_band: 2,
      },
    ],
    [
      "R002",
      {
        id: "R002",
        name: "Royal Tandoor",
        city: "Bengaluru",
        cuisine: "North Indian",
        lat: 13.0216,
        lng: 77.5946,
        rating: 4.3,
        open_hours: "10:00-23:00",
        is_open: true,
        price_band: 3,
      },
    ],
    [
      "R003",
      {
        id: "R003",
        name: "Wok Express",
        city: "Bengaluru",
        cuisine: "Chinese",
        lat: 12.98,
        lng: 77.6,
        rating: 4.1,
        open_hours: "10:00-23:00",
        is_open: true,
        price_band: 2,
      },
    ],
    [
      "R004",
      {
        id: "R004",
        name: "Dosa Corner",
        city: "Bengaluru",
        cuisine: "South Indian",
        lat: 12.96,
        lng: 77.58,
        rating: 4.2,
        open_hours: "10:00-23:00",
        is_open: true,
        price_band: 1,
      },
    ],
    [
      "R005",
      {
        id: "R005",
        name: "Green Bowl",
        city: "Bengaluru",
        cuisine: "Healthy",
        lat: 12.975,
        lng: 77.59,
        rating: 4.5,
        open_hours: "10:00-23:00",
        is_open: true,
        price_band: 2,
      },
    ],
    [
      "R006",
      {
        id: "R006",
        name: "Sweet Spot",
        city: "Bengaluru",
        cuisine: "Desserts",
        lat: 12.972,
        lng: 77.595,
        rating: 4.4,
        open_hours: "10:00-23:00",
        is_open: true,
        price_band: 2,
      },
    ],
  ]);

  const makeDish = (
    id: string,
    restaurant_id: string,
    name: string,
    overrides: Partial<CommerceDish> = {},
  ): CommerceDish => ({
    id,
    restaurant_id,
    name,
    veg_type: "veg",
    jain_friendly: false,
    spice_level: 2,
    allergens: [],
    price: 200,
    prep_minutes: 15,
    rating: 4.4,
    restaurant: restaurants.get(restaurant_id)!,
    ...overrides,
  });

  const dishes = new Map<string, CommerceDish>([
    ["D001", makeDish("D001", "R001", "Masala Dosa", { price: 200, prep_minutes: 10 })],
    [
      "D002",
      makeDish("D002", "R001", "Peanut Chutney Idli", {
        jain_friendly: true,
        allergens: ["peanut"],
        price: 150,
      }),
    ],
    [
      "D003",
      makeDish("D003", "R001", "Chicken Biryani", {
        veg_type: "nonveg",
        price: 350,
      }),
    ],
    ["D004", makeDish("D004", "R001", "Sesame Roll", { jain_friendly: true, price: 180 })],
    ["D005", makeDish("D005", "R002", "Paneer Tikka", { price: 250, prep_minutes: 25 })],
    ["D006", makeDish("D006", "R003", "Veg Noodles", { price: 220 })],
    ["D007", makeDish("D007", "R004", "Plain Idli", { price: 120 })],
    ["D008", makeDish("D008", "R005", "Quinoa Salad", { price: 300 })],
    ["D009", makeDish("D009", "R006", "Gulab Jamun", { price: 150 })],
  ]);

  const carts = new Map<string, Map<string, number>>();
  const confirmations = new Map<string, CommerceConfirmationRecord>();
  const orders = new Map<string, CommerceOrderRecord>();
  let orderSeq = 1;
  let confSeq = 1;

  const getCartMap = (userId: string) => {
    let map = carts.get(userId);
    if (!map) {
      map = new Map();
      carts.set(userId, map);
    }
    return map;
  };

  const insertOrder = (data: CreateOrderInput): CommerceOrderRecord => {
    const order: CommerceOrderRecord = {
      id: `order_${orderSeq++}`,
      checkout_id: data.checkout_id,
      user_id: data.user_id,
      restaurant_id: data.restaurant_id,
      restaurant_name: restaurants.get(data.restaurant_id)!.name,
      delivery_address: data.delivery_address,
      delivery_lat: data.delivery_lat,
      delivery_lng: data.delivery_lng,
      total: data.total,
      eta_minutes: data.eta_minutes,
      unverified_allergens: [...data.unverified_allergens],
      allergens_acknowledged: data.allergens_acknowledged,
      high_value_confirmed: data.high_value_confirmed,
      placed_at: data.placed_at,
      cancelled_at: null,
      items: data.items.map((item) => ({ ...item })),
    };
    orders.set(order.id, order);
    return order;
  };

  const store: CommerceStore = {
    async getRestaurantWithDishes(restaurantId) {
      const restaurant = restaurants.get(restaurantId);
      if (!restaurant) return null;
      const list = [...dishes.values()].filter(
        (d) => d.restaurant_id === restaurantId,
      );
      return { restaurant, dishes: list };
    },
    async getCityRestaurantCoordinates(city) {
      return [...restaurants.values()]
        .filter((r) => r.city.toLowerCase() === city.toLowerCase())
        .map((r) => ({ lat: r.lat, lng: r.lng }));
    },
    async getDishById(dishId) {
      return dishes.get(dishId) ?? null;
    },
    async getCartItems(userId) {
      const map = getCartMap(userId);
      return [...map.entries()].map(([dish_id, quantity]) => ({
        dish_id,
        quantity,
        dish: dishes.get(dish_id)!,
      }));
    },
    async upsertCartItem(userId, dishId, quantity) {
      getCartMap(userId).set(dishId, quantity);
    },
    async deleteCartItem(userId, dishId) {
      return getCartMap(userId).delete(dishId);
    },
    async clearCart(userId) {
      getCartMap(userId).clear();
    },
    async createConfirmation(data) {
      confirmations.set(data.token_hash, {
        id: `conf_${confSeq++}`,
        token_hash: data.token_hash,
        user_id: data.user_id,
        snapshot_hash: data.snapshot_hash,
        total: data.total,
        unverified_allergens: [...data.unverified_allergens],
        expires_at: data.expires_at,
        used_at: null,
      });
    },
    async findConfirmationByHash(tokenHash) {
      const record = confirmations.get(tokenHash);
      return record ? { ...record } : null;
    },
    async consumeConfirmation(tokenHash, userId, now) {
      const record = confirmations.get(tokenHash);
      if (
        !record ||
        record.user_id !== userId ||
        record.used_at !== null ||
        record.expires_at.getTime() <= now.getTime()
      ) {
        return false;
      }
      record.used_at = now;
      return true;
    },
    async createOrder(data) {
      return insertOrder(data);
    },
    async createOrders(dataList) {
      return dataList.map((data) => insertOrder(data));
    },
    async listOrders(userId) {
      return [...orders.values()]
        .filter((o) => o.user_id === userId)
        .sort(
          (a, b) =>
            b.placed_at.getTime() - a.placed_at.getTime() ||
            a.restaurant_id.localeCompare(b.restaurant_id),
        );
    },
    async getOrderById(userId, orderId) {
      const order = orders.get(orderId);
      if (!order || order.user_id !== userId) return null;
      return { ...order };
    },
    async markOrderCancelled(userId, orderId, cancelledAt) {
      const order = orders.get(orderId);
      if (!order || order.user_id !== userId) {
        throw new Error("Order not found");
      }
      order.cancelled_at = cancelledAt;
      return { ...order };
    },
    async runInTransaction(fn) {
      const cartsSnapshot = new Map(
        [...carts.entries()].map(([u, m]) => [u, new Map(m)]),
      );
      const confSnapshot = new Map(
        [...confirmations.entries()].map(([k, v]) => [k, { ...v }]),
      );
      const ordersSnapshot = new Map(
        [...orders.entries()].map(([k, v]) => [k, { ...v }]),
      );
      try {
        return await fn(store);
      } catch (error) {
        carts.clear();
        for (const [u, m] of cartsSnapshot) carts.set(u, m);
        confirmations.clear();
        for (const [k, v] of confSnapshot) confirmations.set(k, v);
        orders.clear();
        for (const [k, v] of ordersSnapshot) orders.set(k, v);
        throw error;
      }
    },
  };

  return { store, restaurants, dishes, orders, confirmations };
}

function makeUser(overrides: Partial<PublicUser> = {}): PublicUser {
  return {
    id: "u_real",
    email: "alice@example.com",
    is_test_user: false,
    city: "Bengaluru",
    address: "12 MG Road, Bengaluru",
    lat: 12.9716,
    lng: 77.5946,
    diet: "veg",
    allergens: ["peanut"],
    budget: 300,
    created_at: new Date("2026-12-21T00:00:00Z"),
    updated_at: new Date("2026-12-21T00:00:00Z"),
    ...overrides,
  };
}

// 12:00 IST = 06:30 UTC (open 10:00-23:00 IST)
const noonIst = new Date("2026-12-21T06:30:00Z");
// 09:00 IST = 03:30 UTC (closed)
const morningIst = new Date("2026-12-21T03:30:00Z");

describe("menu and cart rules", () => {
  it("omits restaurant description from menu and marks profile safety", async () => {
    const { store } = createInMemoryCommerceStore();
    const user = makeUser();
    const menu = await getMenu(user, "R001", { store, now: () => noonIst });

    assert.equal("description" in menu.restaurant, false);
    assert.equal(menu.dishes.find((d) => d.dish_id === "D001")?.allowed_for_profile, true);
    assert.equal(menu.dishes.find((d) => d.dish_id === "D002")?.allowed_for_profile, false);
    assert.equal(menu.dishes.find((d) => d.dish_id === "D003")?.allowed_for_profile, false);
  });

  it("enforces whole-number quantity from 1 to 50", async () => {
    assert.equal(addCartItemSchema.safeParse({ dish_id: "D001", quantity: 0 }).success, false);
    assert.equal(addCartItemSchema.safeParse({ dish_id: "D001", quantity: 51 }).success, false);
    assert.equal(addCartItemSchema.safeParse({ dish_id: "D001", quantity: 1.5 }).success, false);
    assert.equal(updateCartItemSchema.safeParse({ quantity: 0 }).success, false);
    assert.equal(updateCartItemSchema.safeParse({ quantity: 50 }).success, true);

    const { store } = createInMemoryCommerceStore();
    const user = makeUser();
    await addCartItem(user, { dish_id: "D001", quantity: 30 }, { store, now: () => noonIst });
    await assert.rejects(
      () => addCartItem(user, { dish_id: "D001", quantity: 25 }, { store, now: () => noonIst }),
      (err: unknown) => err instanceof CommerceError && err.code === "INVALID_QUANTITY",
    );
  });

  it("allows up to 5 restaurants in one cart and rejects a 6th with a clear message", async () => {
    const { store } = createInMemoryCommerceStore();
    const user = makeUser();
    assert.equal(MAX_CART_RESTAURANTS, 5);

    for (const dishId of ["D001", "D005", "D006", "D007", "D008"]) {
      await addCartItem(user, { dish_id: dishId, quantity: 1 }, { store, now: () => noonIst });
    }
    const cart = await getCart(user, { store });
    assert.equal(cart.restaurant_count, 5);
    assert.equal(cart.restaurants.length, 5);

    await assert.rejects(
      () => addCartItem(user, { dish_id: "D009", quantity: 1 }, { store, now: () => noonIst }),
      (err: unknown) =>
        err instanceof CommerceError &&
        err.statusCode === 409 &&
        err.code === "TOO_MANY_RESTAURANTS" &&
        /5 restaurants/i.test(err.message) &&
        /Remove/i.test(err.message),
    );
  });

  it("checks diet, allergens, and open hours on add, preview, and place", async () => {
    const { store, restaurants } = createInMemoryCommerceStore();
    const user = makeUser({ diet: "veg", allergens: ["peanut", "sesame"] });

    await assert.rejects(
      () => addCartItem(user, { dish_id: "D003", quantity: 1 }, { store, now: () => noonIst }),
      (err: unknown) => err instanceof CommerceError && err.code === "SAFETY_CONFLICT",
    );
    await assert.rejects(
      () => addCartItem(user, { dish_id: "D002", quantity: 1 }, { store, now: () => noonIst }),
      (err: unknown) => err instanceof CommerceError && err.code === "SAFETY_CONFLICT",
    );
    await assert.rejects(
      () => addCartItem(user, { dish_id: "D004", quantity: 1 }, { store, now: () => noonIst }),
      (err: unknown) => err instanceof CommerceError && err.code === "SAFETY_CONFLICT",
    );
    await assert.rejects(
      () => addCartItem(user, { dish_id: "D001", quantity: 1 }, { store, now: () => morningIst }),
      (err: unknown) => err instanceof CommerceError && err.code === "RESTAURANT_CLOSED",
    );

    await addCartItem(user, { dish_id: "D001", quantity: 1 }, { store, now: () => noonIst });
    await addCartItem(user, { dish_id: "D005", quantity: 1 }, { store, now: () => noonIst });

    await assert.rejects(
      () => previewOrder(user, { store, now: () => morningIst }),
      (err: unknown) => err instanceof CommerceError && err.code === "RESTAURANT_CLOSED",
    );

    // If second restaurant closes after preview, place rolls back ALL orders and keeps cart intact
    const preview = await previewOrder(user, { store, now: () => noonIst });
    restaurants.get("R002")!.is_open = false;
    await assert.rejects(
      () =>
        placeOrder(
          user,
          {
            confirmation_id: preview.confirmation_id,
            acknowledge_unverified_allergens: true,
          },
          { store, now: () => noonIst },
        ),
      (err: unknown) => err instanceof CommerceError && err.code === "RESTAURANT_CLOSED",
    );
    const cartAfterFail = await getCart(user, { store });
    assert.equal(cartAfterFail.restaurant_count, 2);
  });
});

describe("multi-restaurant preview, grand total, and atomic placement", () => {
  it("shows separate ETA per restaurant, uses grand total for budget and >2000 flag, and creates one order per restaurant", async () => {
    const { store, orders } = createInMemoryCommerceStore();
    const user = makeUser({ budget: 1500 });

    // R001: 6 * 200 = 1200 (<= 2000), close to user, prep 10
    await addCartItem(user, { dish_id: "D001", quantity: 6 }, { store, now: () => noonIst });
    // R002: 4 * 250 = 1000 (<= 2000), farther away, prep 25
    await addCartItem(user, { dish_id: "D005", quantity: 4 }, { store, now: () => noonIst });

    const preview = await previewOrder(user, { store, now: () => noonIst });
    assert.equal(preview.restaurant_count, 2);
    assert.equal(preview.grand_total, 2200);
    assert.ok(preview.grand_total > HIGH_VALUE_THRESHOLD);
    assert.equal(preview.requires_high_value_confirmation, true);
    assert.ok(preview.budget_warning && /2200/.test(preview.budget_warning));

    const r1 = preview.restaurants.find((g) => g.restaurant.id === "R001")!;
    const r2 = preview.restaurants.find((g) => g.restaurant.id === "R002")!;
    assert.equal(r1.subtotal, 1200);
    assert.equal(r2.subtotal, 1000);
    assert.notEqual(r1.eta_minutes, r2.eta_minutes);
    assert.ok(r2.eta_minutes > r1.eta_minutes);

    // Must confirm high value because grand total is > 2000 even though each restaurant is <= 2000
    await assert.rejects(
      () => placeOrder(user, { confirmation_id: preview.confirmation_id }, { store, now: () => noonIst }),
      (err: unknown) => err instanceof CommerceError && err.code === "HIGH_VALUE_CONFIRMATION_REQUIRED",
    );
    assert.equal(orders.size, 0);
    assert.equal((await getCart(user, { store })).restaurant_count, 2);

    const checkout = await placeOrder(
      user,
      { confirmation_id: preview.confirmation_id, confirm_high_value: true },
      { store, now: () => noonIst },
    );
    assert.equal(checkout.grand_total, 2200);
    assert.equal(checkout.orders.length, 2);
    assert.equal(checkout.orders[0].checkout_id, checkout.checkout_id);
    assert.equal(checkout.orders[1].checkout_id, checkout.checkout_id);
    assert.equal((await getCart(user, { store })).restaurant_count, 0);

    // Latest checkout returns both orders
    const latest = await getLatestCheckoutOrders(user, { store, now: () => noonIst });
    assert.equal(latest.checkout_id, checkout.checkout_id);
    assert.equal(latest.orders.length, 2);

    // Cancelling one order leaves the other active
    const cancelled = await cancelOrder(user, checkout.orders[0].order_id, {
      store,
      now: () => noonIst,
    });
    assert.equal(cancelled.status, "CANCELLED");
    const sibling = await getOrder(user, checkout.orders[1].order_id, {
      store,
      now: () => noonIst,
    });
    assert.equal(sibling.status, "PLACED");
  });

  it("still tracks and cancels legacy orders with no checkout_id", async () => {
    const { store } = createInMemoryCommerceStore();
    const user = makeUser();
    const legacy = await store.createOrder({
      checkout_id: null,
      user_id: user.id,
      restaurant_id: "R001",
      delivery_address: user.address!,
      delivery_lat: user.lat,
      delivery_lng: user.lng,
      total: 200,
      eta_minutes: 15,
      unverified_allergens: [],
      allergens_acknowledged: false,
      high_value_confirmed: false,
      placed_at: noonIst,
      items: [{ dish_id: "D001", name: "Masala Dosa", unit_price: 200, quantity: 1, line_total: 200 }],
    });

    const latest = await getLatestCheckoutOrders(user, { store, now: () => noonIst });
    assert.equal(latest.checkout_id, null);
    assert.equal(latest.orders.length, 1);
    assert.equal(latest.orders[0].order_id, legacy.id);

    const tracked = await getOrder(user, legacy.id, { store, now: () => noonIst });
    assert.equal(tracked.status, "PLACED");

    const cancelled = await cancelOrder(user, legacy.id, { store, now: () => noonIst });
    assert.equal(cancelled.status, "CANCELLED");
  });
});

describe("real users vs test users delivery address rules", () => {
  it("blocks real users without an address on preview/place, but allows cart", async () => {
    const { store } = createInMemoryCommerceStore();
    const realNoAddress = makeUser({ address: null, lat: null, lng: null, is_test_user: false });

    const cart = await addCartItem(
      realNoAddress,
      { dish_id: "D001", quantity: 1 },
      { store, now: () => noonIst },
    );
    assert.equal(cart.restaurant_count, 1);

    await assert.rejects(
      () => previewOrder(realNoAddress, { store, now: () => noonIst }),
      (err: unknown) =>
        err instanceof CommerceError &&
        err.code === "ADDRESS_REQUIRED" &&
        /PUT \/api\/profile/i.test(err.message),
    );

    await assert.rejects(
      () => placeOrder(realNoAddress, { confirmation_id: "anything" }, { store, now: () => noonIst }),
      (err: unknown) => err instanceof CommerceError && err.code === "ADDRESS_REQUIRED",
    );
  });

  it("end-to-end eval user flow: eval user -> add -> preview -> place", async () => {
    const { store, orders } = createInMemoryCommerceStore();
    const evalInput = evalTokenSchema.parse({
      city: "Bengaluru",
      diet: "veg",
      allergens: ["peanut"],
      budget: 250,
    });
    const evalUser = makeUser({
      id: "u_eval_1",
      email: "eval-1@eval.local",
      is_test_user: true,
      city: evalInput.city,
      address: null,
      lat: null,
      lng: null,
      diet: evalInput.diet,
      allergens: evalInput.allergens,
      budget: evalInput.budget ?? null,
    });

    await addCartItem(evalUser, { dish_id: "D001", quantity: 2 }, { store, now: () => noonIst });
    const preview = await previewOrder(evalUser, { store, now: () => noonIst });

    assert.equal(preview.grand_total, 400);
    assert.equal(preview.delivery_address, "TEST ADDRESS - City centre, Bengaluru");
    assert.equal(preview.is_test_default_address, true);
    assert.ok(preview.address_note && /test-only/i.test(preview.address_note));
    assert.ok(preview.budget_warning && /budget/i.test(preview.budget_warning));

    const checkout = await placeOrder(
      evalUser,
      { confirmation_id: preview.confirmation_id },
      { store, now: () => noonIst },
    );
    assert.equal(checkout.orders[0].status, "PLACED");
    assert.equal(checkout.grand_total, 400);
    assert.equal(checkout.orders[0].delivery_address, "TEST ADDRESS - City centre, Bengaluru");
    assert.equal(orders.size, 1);
    assert.equal((await getCart(evalUser, { store })).restaurant_count, 0);
  });
});

describe("preview confirmation, unknown allergens, and snapshot invalidation", () => {
  it("requires explicit acknowledgement for unknown allergens and never calls results safe", async () => {
    const { store, orders } = createInMemoryCommerceStore();
    const user = makeUser({ allergens: ["sesame"] });
    await addCartItem(user, { dish_id: "D001", quantity: 1 }, { store, now: () => noonIst });

    const preview = await previewOrder(user, { store, now: () => noonIst });
    assert.deepEqual(preview.unverified_allergens, ["sesame"]);
    assert.equal(preview.requires_allergen_acknowledgement, true);
    assert.ok(preview.allergen_warning);
    assert.doesNotMatch(preview.allergen_warning, /\bsafe\b/i);

    await assert.rejects(
      () => placeOrder(user, { confirmation_id: preview.confirmation_id }, { store, now: () => noonIst }),
      (err: unknown) =>
        err instanceof CommerceError &&
        err.code === "ALLERGEN_ACKNOWLEDGEMENT_REQUIRED" &&
        !/\bsafe\b/i.test(err.message),
    );
    assert.equal(orders.size, 0);

    const checkout = await placeOrder(
      user,
      { confirmation_id: preview.confirmation_id, acknowledge_unverified_allergens: true },
      { store, now: () => noonIst },
    );
    assert.equal(checkout.orders[0].allergens_acknowledged, true);
  });

  it("enforces single-use, 5-min expiry, user binding, and snapshot invalidation on cart/price/address change", async () => {
    const { store, dishes, orders } = createInMemoryCommerceStore();
    const alice = makeUser({ id: "u_alice" });
    const bob = makeUser({ id: "u_bob" });
    await addCartItem(alice, { dish_id: "D001", quantity: 1 }, { store, now: () => noonIst });

    const preview1 = await previewOrder(alice, { store, now: () => noonIst });

    await assert.rejects(
      () => placeOrder(bob, { confirmation_id: preview1.confirmation_id }, { store, now: () => noonIst }),
      (err: unknown) => err instanceof CommerceError && err.code === "INVALID_CONFIRMATION",
    );

    const afterFiveMin = new Date(noonIst.getTime() + CONFIRMATION_TTL_MS + 1000);
    await assert.rejects(
      () => placeOrder(alice, { confirmation_id: preview1.confirmation_id }, { store, now: () => afterFiveMin }),
      (err: unknown) => err instanceof CommerceError && err.code === "CONFIRMATION_EXPIRED",
    );

    dishes.get("D001")!.price = 250;
    await assert.rejects(
      () => placeOrder(alice, { confirmation_id: preview1.confirmation_id }, { store, now: () => noonIst }),
      (err: unknown) => err instanceof CommerceError && err.code === "CONFIRMATION_MISMATCH",
    );

    const preview2 = await previewOrder(alice, { store, now: () => noonIst });
    await updateCartItem(alice, "D001", { quantity: 2 }, { store });
    await assert.rejects(
      () => placeOrder(alice, { confirmation_id: preview2.confirmation_id }, { store, now: () => noonIst }),
      (err: unknown) => err instanceof CommerceError && err.code === "CONFIRMATION_MISMATCH",
    );

    const preview3 = await previewOrder(alice, { store, now: () => noonIst });
    const aliceMoved = makeUser({ id: "u_alice", address: "99 Indiranagar, Bengaluru" });
    await assert.rejects(
      () => placeOrder(aliceMoved, { confirmation_id: preview3.confirmation_id }, { store, now: () => noonIst }),
      (err: unknown) => err instanceof CommerceError && err.code === "CONFIRMATION_MISMATCH",
    );

    const placed = await placeOrder(alice, { confirmation_id: preview3.confirmation_id }, { store, now: () => noonIst });
    assert.equal(placed.grand_total, 500);
    await assert.rejects(
      () => placeOrder(alice, { confirmation_id: preview3.confirmation_id }, { store, now: () => noonIst }),
      (err: unknown) => err instanceof CommerceError && err.code === "CONFIRMATION_ALREADY_USED",
    );
    assert.equal(orders.size, 1);

    await assert.rejects(
      () => removeCartItem(alice, "D001", { store }),
      (err: unknown) => err instanceof CommerceError && err.code === "CART_ITEM_NOT_FOUND",
    );
  });
});

describe("time-based order status, cancellation, and ownership", () => {
  it("computes statuses from placed_at and allows cancel only before PREPARING", async () => {
    const placedAt = new Date("2026-12-21T06:30:00Z");
    assert.equal(computeOrderStatus({ placed_at: placedAt, cancelled_at: null }, placedAt), "PLACED");
    assert.equal(computeOrderStatus({ placed_at: placedAt, cancelled_at: null }, new Date(placedAt.getTime() + 60_000)), "ACCEPTED");
    assert.equal(computeOrderStatus({ placed_at: placedAt, cancelled_at: null }, new Date(placedAt.getTime() + 3 * 60_000)), "PREPARING");
    assert.equal(computeOrderStatus({ placed_at: placedAt, cancelled_at: null }, new Date(placedAt.getTime() + 8 * 60_000)), "OUT_FOR_DELIVERY");
    assert.equal(computeOrderStatus({ placed_at: placedAt, cancelled_at: null }, new Date(placedAt.getTime() + 15 * 60_000)), "DELIVERED");
    assert.equal(computeOrderStatus({ placed_at: placedAt, cancelled_at: placedAt }, new Date(placedAt.getTime() + 20 * 60_000)), "CANCELLED");

    assert.equal(canCancelOrderStatus("PLACED"), true);
    assert.equal(canCancelOrderStatus("ACCEPTED"), true);
    assert.equal(canCancelOrderStatus("PREPARING"), false);

    const { store } = createInMemoryCommerceStore();
    const alice = makeUser({ id: "u_alice" });
    const bob = makeUser({ id: "u_bob" });

    await addCartItem(alice, { dish_id: "D001", quantity: 1 }, { store, now: () => placedAt });
    const preview = await previewOrder(alice, { store, now: () => placedAt });
    const checkout = await placeOrder(alice, { confirmation_id: preview.confirmation_id }, { store, now: () => placedAt });
    const orderId = checkout.orders[0].order_id;

    await assert.rejects(
      () => getOrder(bob, orderId, { store, now: () => placedAt }),
      (err: unknown) => err instanceof CommerceError && err.code === "ORDER_NOT_FOUND",
    );
    await assert.rejects(
      () => cancelOrder(bob, orderId, { store, now: () => placedAt }),
      (err: unknown) => err instanceof CommerceError && err.code === "ORDER_NOT_FOUND",
    );

    const preparingTime = new Date(placedAt.getTime() + 3 * 60_000);
    await assert.rejects(
      () => cancelOrder(alice, orderId, { store, now: () => preparingTime }),
      (err: unknown) => err instanceof CommerceError && err.code === "CANNOT_CANCEL",
    );

    const acceptedTime = new Date(placedAt.getTime() + 90_000);
    const cancelled = await cancelOrder(alice, orderId, { store, now: () => acceptedTime });
    assert.equal(cancelled.status, "CANCELLED");
  });
});
