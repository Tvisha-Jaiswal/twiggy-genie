import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evalTokenSchema, type PublicUser } from "./auth.js";
import { CommerceError } from "./commerce/errors.js";
import {
  addCartItem,
  cancelOrder,
  CONFIRMATION_TTL_MS,
  getCart,
  getMenu,
  getOrder,
  HIGH_VALUE_THRESHOLD,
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
        lat: 12.97,
        lng: 77.59,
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
        lat: 12.99,
        lng: 77.61,
        rating: 4.3,
        open_hours: "10:00-23:00",
        is_open: true,
        price_band: 3,
      },
    ],
  ]);

  const dishes = new Map<string, CommerceDish>([
    [
      "D001",
      {
        id: "D001",
        restaurant_id: "R001",
        name: "Masala Dosa",
        veg_type: "veg",
        jain_friendly: false,
        spice_level: 2,
        allergens: [],
        price: 200,
        prep_minutes: 15,
        rating: 4.5,
        restaurant: restaurants.get("R001")!,
      },
    ],
    [
      "D002",
      {
        id: "D002",
        restaurant_id: "R001",
        name: "Peanut Chutney Idli",
        veg_type: "veg",
        jain_friendly: true,
        spice_level: 1,
        allergens: ["peanut"],
        price: 150,
        prep_minutes: 10,
        rating: 4.2,
        restaurant: restaurants.get("R001")!,
      },
    ],
    [
      "D003",
      {
        id: "D003",
        restaurant_id: "R001",
        name: "Chicken Biryani",
        veg_type: "nonveg",
        jain_friendly: false,
        spice_level: 4,
        allergens: [],
        price: 350,
        prep_minutes: 25,
        rating: 4.7,
        restaurant: restaurants.get("R001")!,
      },
    ],
    [
      "D004",
      {
        id: "D004",
        restaurant_id: "R001",
        name: "Sesame Roll",
        veg_type: "veg",
        jain_friendly: true,
        spice_level: 1,
        allergens: [],
        price: 180,
        prep_minutes: 12,
        rating: 4.1,
        restaurant: restaurants.get("R001")!,
      },
    ],
    [
      "D005",
      {
        id: "D005",
        restaurant_id: "R002",
        name: "Paneer Tikka",
        veg_type: "veg",
        jain_friendly: false,
        spice_level: 3,
        allergens: ["dairy"],
        price: 320,
        prep_minutes: 20,
        rating: 4.4,
        restaurant: restaurants.get("R002")!,
      },
    ],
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
      const order: CommerceOrderRecord = {
        id: `order_${orderSeq++}`,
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
    },
    async listOrders(userId) {
      return [...orders.values()].filter((o) => o.user_id === userId);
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
      // Snapshot mutable state so any thrown error rolls back like a DB transaction.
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

// 12:00 IST = 06:30 UTC (R001 & R002 are open 10:00-23:00 IST)
const noonIst = new Date("2026-12-21T06:30:00Z");
// 09:00 IST = 03:30 UTC (R001 & R002 are closed)
const morningIst = new Date("2026-12-21T03:30:00Z");

describe("menu and cart rules", () => {
  it("omits restaurant description from menu and marks profile safety", async () => {
    const { store } = createInMemoryCommerceStore();
    const user = makeUser();
    const menu = await getMenu(user, "R001", { store, now: () => noonIst });

    assert.equal("description" in menu.restaurant, false);
    const dosa = menu.dishes.find((d) => d.dish_id === "D001");
    const peanutIdli = menu.dishes.find((d) => d.dish_id === "D002");
    const chicken = menu.dishes.find((d) => d.dish_id === "D003");
    assert.equal(dosa?.allowed_for_profile, true);
    assert.equal(peanutIdli?.allowed_for_profile, false);
    assert.equal(chicken?.allowed_for_profile, false);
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

  it("rejects adding a dish from a second restaurant with a clear message", async () => {
    const { store } = createInMemoryCommerceStore();
    const user = makeUser();
    await addCartItem(user, { dish_id: "D001", quantity: 1 }, { store, now: () => noonIst });
    await assert.rejects(
      () => addCartItem(user, { dish_id: "D005", quantity: 1 }, { store, now: () => noonIst }),
      (err: unknown) =>
        err instanceof CommerceError &&
        err.statusCode === 409 &&
        err.code === "DIFFERENT_RESTAURANT" &&
        /Spice Hub/i.test(err.message) &&
        /Remove/i.test(err.message),
    );
  });

  it("checks diet, allergens, and open hours on add, preview, and place", async () => {
    const { store, restaurants } = createInMemoryCommerceStore();
    const user = makeUser({ diet: "veg", allergens: ["peanut", "sesame"] });

    // Non-veg blocked on add
    await assert.rejects(
      () => addCartItem(user, { dish_id: "D003", quantity: 1 }, { store, now: () => noonIst }),
      (err: unknown) => err instanceof CommerceError && err.code === "SAFETY_CONFLICT",
    );

    // Tracked allergen blocked on add
    await assert.rejects(
      () => addCartItem(user, { dish_id: "D002", quantity: 1 }, { store, now: () => noonIst }),
      (err: unknown) => err instanceof CommerceError && err.code === "SAFETY_CONFLICT",
    );

    // Unknown allergen name match blocked on add
    await assert.rejects(
      () => addCartItem(user, { dish_id: "D004", quantity: 1 }, { store, now: () => noonIst }),
      (err: unknown) => err instanceof CommerceError && err.code === "SAFETY_CONFLICT",
    );

    // Outside open hours blocked on add
    await assert.rejects(
      () => addCartItem(user, { dish_id: "D001", quantity: 1 }, { store, now: () => morningIst }),
      (err: unknown) => err instanceof CommerceError && err.code === "RESTAURANT_CLOSED",
    );

    // Add valid dish while open, then close restaurant before preview
    await addCartItem(user, { dish_id: "D001", quantity: 1 }, { store, now: () => noonIst });
    await assert.rejects(
      () => previewOrder(user, { store, now: () => morningIst }),
      (err: unknown) => err instanceof CommerceError && err.code === "RESTAURANT_CLOSED",
    );

    // Preview while open, then close before place -> failed place keeps cart intact
    const preview = await previewOrder(user, { store, now: () => noonIst });
    restaurants.get("R001")!.is_open = false;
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
    assert.equal(cartAfterFail.items.length, 1);
  });
});

describe("real users vs test users delivery address rules", () => {
  it("blocks real users without an address on preview/place, but allows cart", async () => {
    const { store } = createInMemoryCommerceStore();
    const realNoAddress = makeUser({ address: null, lat: null, lng: null, is_test_user: false });

    // Cart still works
    const cart = await addCartItem(
      realNoAddress,
      { dish_id: "D001", quantity: 1 },
      { store, now: () => noonIst },
    );
    assert.equal(cart.items.length, 1);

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

    // Add 2 dosas (2 * 200 = 400, exceeds budget 250)
    await addCartItem(evalUser, { dish_id: "D001", quantity: 2 }, { store, now: () => noonIst });
    const preview = await previewOrder(evalUser, { store, now: () => noonIst });

    assert.equal(preview.total, 400);
    assert.equal(preview.delivery_address, "TEST ADDRESS - City centre, Bengaluru");
    assert.equal(preview.is_test_default_address, true);
    assert.ok(preview.address_note && /test-only/i.test(preview.address_note));
    assert.ok(preview.delivery_lat !== null && Math.abs(preview.delivery_lat - 12.98) < 1e-9);
    assert.ok(preview.delivery_lng !== null && Math.abs(preview.delivery_lng - 77.6) < 1e-9);
    assert.ok(preview.budget_warning && /budget/i.test(preview.budget_warning));

    const order = await placeOrder(
      evalUser,
      { confirmation_id: preview.confirmation_id },
      { store, now: () => noonIst },
    );

    assert.equal(order.status, "PLACED");
    assert.equal(order.total, 400);
    assert.equal(order.delivery_address, "TEST ADDRESS - City centre, Bengaluru");
    assert.equal(orders.size, 1);

    const cartAfterOrder = await getCart(evalUser, { store });
    assert.equal(cartAfterOrder.items.length, 0);
  });
});

describe("preview confirmation, pricing, high value, and allergen acknowledgement", () => {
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
    assert.equal((await getCart(user, { store })).items.length, 1);

    const order = await placeOrder(
      user,
      { confirmation_id: preview.confirmation_id, acknowledge_unverified_allergens: true },
      { store, now: () => noonIst },
    );
    assert.equal(order.allergens_acknowledged, true);
    assert.equal(orders.size, 1);
  });

  it("requires confirm_high_value when total exceeds 2000 and keeps cart intact on failure", async () => {
    const { store, orders } = createInMemoryCommerceStore();
    const user = makeUser({ budget: 5000 });
    await addCartItem(user, { dish_id: "D001", quantity: 11 }, { store, now: () => noonIst }); // 2200

    const preview = await previewOrder(user, { store, now: () => noonIst });
    assert.equal(preview.total, 2200);
    assert.ok(preview.total > HIGH_VALUE_THRESHOLD);
    assert.equal(preview.requires_high_value_confirmation, true);

    await assert.rejects(
      () => placeOrder(user, { confirmation_id: preview.confirmation_id }, { store, now: () => noonIst }),
      (err: unknown) => err instanceof CommerceError && err.code === "HIGH_VALUE_CONFIRMATION_REQUIRED",
    );
    assert.equal(orders.size, 0);
    assert.equal((await getCart(user, { store })).items.length, 1);

    const order = await placeOrder(
      user,
      { confirmation_id: preview.confirmation_id, confirm_high_value: true },
      { store, now: () => noonIst },
    );
    assert.equal(order.high_value_confirmed, true);
  });

  it("enforces single-use, 5-min expiry, user binding, and snapshot invalidation on cart/price/address change", async () => {
    const { store, dishes, orders } = createInMemoryCommerceStore();
    const alice = makeUser({ id: "u_alice" });
    const bob = makeUser({ id: "u_bob" });
    await addCartItem(alice, { dish_id: "D001", quantity: 1 }, { store, now: () => noonIst });

    const preview1 = await previewOrder(alice, { store, now: () => noonIst });

    // Bob cannot use Alice's confirmation
    await assert.rejects(
      () => placeOrder(bob, { confirmation_id: preview1.confirmation_id }, { store, now: () => noonIst }),
      (err: unknown) => err instanceof CommerceError && err.code === "INVALID_CONFIRMATION",
    );

    // Expired confirmation rejected
    const afterFiveMin = new Date(noonIst.getTime() + CONFIRMATION_TTL_MS + 1000);
    await assert.rejects(
      () => placeOrder(alice, { confirmation_id: preview1.confirmation_id }, { store, now: () => afterFiveMin }),
      (err: unknown) => err instanceof CommerceError && err.code === "CONFIRMATION_EXPIRED",
    );

    // Price change invalidates confirmation
    dishes.get("D001")!.price = 250;
    await assert.rejects(
      () => placeOrder(alice, { confirmation_id: preview1.confirmation_id }, { store, now: () => noonIst }),
      (err: unknown) => err instanceof CommerceError && err.code === "CONFIRMATION_MISMATCH",
    );

    // Cart quantity change invalidates confirmation
    const preview2 = await previewOrder(alice, { store, now: () => noonIst });
    await updateCartItem(alice, "D001", { quantity: 2 }, { store });
    await assert.rejects(
      () => placeOrder(alice, { confirmation_id: preview2.confirmation_id }, { store, now: () => noonIst }),
      (err: unknown) => err instanceof CommerceError && err.code === "CONFIRMATION_MISMATCH",
    );

    // Address change invalidates confirmation
    const preview3 = await previewOrder(alice, { store, now: () => noonIst });
    const aliceMoved = makeUser({ id: "u_alice", address: "99 Indiranagar, Bengaluru" });
    await assert.rejects(
      () => placeOrder(aliceMoved, { confirmation_id: preview3.confirmation_id }, { store, now: () => noonIst }),
      (err: unknown) => err instanceof CommerceError && err.code === "CONFIRMATION_MISMATCH",
    );

    // Placing twice creates only one order
    const placed = await placeOrder(alice, { confirmation_id: preview3.confirmation_id }, { store, now: () => noonIst });
    assert.equal(placed.total, 500);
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
    assert.equal(canCancelOrderStatus("OUT_FOR_DELIVERY"), false);
    assert.equal(canCancelOrderStatus("DELIVERED"), false);

    const { store } = createInMemoryCommerceStore();
    const alice = makeUser({ id: "u_alice" });
    const bob = makeUser({ id: "u_bob" });

    await addCartItem(alice, { dish_id: "D001", quantity: 1 }, { store, now: () => placedAt });
    const preview = await previewOrder(alice, { store, now: () => placedAt });
    const order = await placeOrder(alice, { confirmation_id: preview.confirmation_id }, { store, now: () => placedAt });

    // Bob cannot view or cancel Alice's order
    await assert.rejects(
      () => getOrder(bob, order.order_id, { store, now: () => placedAt }),
      (err: unknown) => err instanceof CommerceError && err.code === "ORDER_NOT_FOUND",
    );
    await assert.rejects(
      () => cancelOrder(bob, order.order_id, { store, now: () => placedAt }),
      (err: unknown) => err instanceof CommerceError && err.code === "ORDER_NOT_FOUND",
    );

    // Cannot cancel once PREPARING
    const preparingTime = new Date(placedAt.getTime() + 3 * 60_000);
    await assert.rejects(
      () => cancelOrder(alice, order.order_id, { store, now: () => preparingTime }),
      (err: unknown) => err instanceof CommerceError && err.code === "CANNOT_CANCEL",
    );

    // Can cancel while ACCEPTED
    const acceptedTime = new Date(placedAt.getTime() + 90_000);
    const cancelled = await cancelOrder(alice, order.order_id, { store, now: () => acceptedTime });
    assert.equal(cancelled.status, "CANCELLED");
  });
});
