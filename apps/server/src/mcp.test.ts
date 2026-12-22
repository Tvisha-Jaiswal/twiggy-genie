import assert from "node:assert/strict";
import http from "node:http";
import { after, before, describe, it } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import express from "express";
import { createRequireAuth, generateToken, hashToken, type PublicUser } from "./auth.js";
import type {
  CommerceConfirmationRecord,
  CommerceDish,
  CommerceOrderRecord,
  CommerceRestaurant,
  CommerceStore,
  CreateOrderInput,
} from "./commerce/types.js";
import { createMcpExpressHandler } from "./mcp/index.js";
import { buildSearchResponse, resolveEffectiveSearchParams } from "./search.js";

// 12:00 IST = 06:30 UTC (open 10:00-23:00 IST)
const FIXED_NOW = new Date("2026-12-21T06:30:00Z");

const evalUser: PublicUser = {
  id: "u_eval_mcp",
  email: "eval-mcp@eval.local",
  is_test_user: true,
  city: "Bengaluru",
  address: null,
  lat: null,
  lng: null,
  diet: "veg",
  allergens: ["peanut"],
  budget: 2500,
  created_at: new Date("2026-12-21T00:00:00Z"),
  updated_at: new Date("2026-12-21T00:00:00Z"),
};

const VALID_TOKEN = generateToken();
const VALID_TOKEN_HASH = hashToken(VALID_TOKEN);

function createTestStore() {
  const restaurants = new Map<string, CommerceRestaurant>([
    [
      "R001",
      {
        id: "R001",
        name: "Chaat Hub 1",
        city: "Bengaluru",
        cuisine: "South Indian",
        lat: 12.9716,
        lng: 77.5946,
        rating: 4.7,
        open_hours: "10:00-23:00",
        is_open: true,
        price_band: 2,
      },
    ],
    [
      "R002",
      {
        id: "R002",
        name: "Tandoor Corner",
        city: "Bengaluru",
        cuisine: "North Indian",
        lat: 13.0216,
        lng: 77.6446,
        rating: 4.4,
        open_hours: "10:00-23:00",
        is_open: true,
        price_band: 3,
      },
    ],
  ]);

  const dishes = new Map<string, CommerceDish>([
    [
      "D0001",
      {
        id: "D0001",
        restaurant_id: "R001",
        name: "Mysore Masala Dosa",
        veg_type: "veg",
        jain_friendly: false,
        spice_level: 4,
        allergens: [],
        price: 350,
        prep_minutes: 10,
        rating: 4.1,
        image_url: "https://cdn.example.com/dosa.jpg",
        restaurant: restaurants.get("R001")!,
      },
    ],
    [
      "D0026",
      {
        id: "D0026",
        restaurant_id: "R002",
        name: "Paneer Butter Masala",
        veg_type: "veg",
        jain_friendly: false,
        spice_level: 2,
        allergens: ["dairy"],
        price: 400,
        prep_minutes: 25,
        rating: 4.5,
        image_url: "http://insecure.example.com/paneer.jpg",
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
      return {
        restaurant,
        dishes: [...dishes.values()].filter((d) => d.restaurant_id === restaurantId),
      };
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
      return [...getCartMap(userId).entries()].map(([dish_id, quantity]) => ({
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
      const cartsSnapshot = new Map([...carts.entries()].map(([u, m]) => [u, new Map(m)]));
      const confSnapshot = new Map([...confirmations.entries()].map(([k, v]) => [k, { ...v }]));
      const ordersSnapshot = new Map([...orders.entries()].map(([k, v]) => [k, { ...v }]));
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

  return { store, dishes, restaurants, orders };
}

describe("MCP server over Streamable HTTP", () => {
  let server: http.Server;
  let mcpUrl: URL;
  let testStore: ReturnType<typeof createTestStore>;

  before(async () => {
    testStore = createTestStore();

    const app = express();
    app.use(express.json());

    const auth = createRequireAuth(
      async (tokenHash) => {
        if (tokenHash === VALID_TOKEN_HASH) {
          return {
            expires_at: new Date("2027-01-20T00:00:00Z"),
            user: evalUser,
          };
        }
        return null;
      },
      () => FIXED_NOW,
    );

    const mcpHandler = createMcpExpressHandler({
      commerceOptions: {
        store: testStore.store,
        now: () => FIXED_NOW,
      },
      searchFn: async (user, query) => {
        const params = resolveEffectiveSearchParams(user, query);
        const rows = [...testStore.dishes.values()];
        const coords = [...testStore.restaurants.values()].map((r) => ({
          lat: r.lat,
          lng: r.lng,
        }));
        return buildSearchResponse(rows, coords, params, FIXED_NOW);
      },
    });

    app.all("/mcp", auth, mcpHandler);

    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        assert.ok(addr && typeof addr === "object");
        mcpUrl = new URL(`http://127.0.0.1:${addr.port}/mcp`);
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  async function createClient() {
    const client = new Client({ name: "test-mcp-client", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(mcpUrl, {
      requestInit: {
        headers: {
          Authorization: `Bearer ${VALID_TOKEN}`,
        },
      },
    });
    await client.connect(transport);
    return { client, transport };
  }

  it("rejects missing or invalid bearer tokens with 401", async () => {
    const noAuth = await fetch(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(noAuth.status, 401);

    const badAuth = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer wrong-token",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(badAuth.status, 401);
  });

  it("lists exactly the 8 required tools with input and output schemas", async () => {
    const { client, transport } = await createClient();
    try {
      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name).sort();
      assert.deepEqual(names, [
        "add_to_cart",
        "cancel_order",
        "get_menu",
        "place_order",
        "preview_order",
        "search_restaurants",
        "track_order",
        "view_cart",
      ]);

      for (const tool of tools) {
        assert.ok(tool.description && tool.description.length > 10);
        assert.ok(tool.inputSchema);
        assert.ok(tool.outputSchema);
      }
    } finally {
      await transport.close();
    }
  });

  it("supports get_menu(R001), add_to_cart(D0001) add/set/remove, multi-restaurant checkout, track latest, and cancel selection", async () => {
    const { client, transport } = await createClient();
    try {
      const searchRes = await client.callTool({
        name: "search_restaurants",
        arguments: { q: "Dosa" },
      });
      assert.equal(searchRes.isError, undefined);
      const searchData = searchRes.structuredContent as {
        count: number;
        results: Array<Record<string, unknown>>;
      };
      assert.equal(searchData.count, 1);
      assert.equal(searchData.results[0].dish_id, "D0001");
      assert.equal(searchData.results[0].image_url, "https://cdn.example.com/dosa.jpg");
      assert.equal("description" in searchData.results[0], false);

      // get_menu on R001
      const menuRes = await client.callTool({
        name: "get_menu",
        arguments: { restaurant_id: "R001" },
      });
      assert.equal(menuRes.isError, undefined);
      const menuData = menuRes.structuredContent as {
        restaurant: Record<string, unknown>;
        dishes: Array<{ dish_id: string; image_url: string | null }>;
      };
      assert.equal(menuData.restaurant.id, "R001");
      assert.equal("description" in menuData.restaurant, false);
      assert.equal(menuData.dishes[0].dish_id, "D0001");
      assert.equal(menuData.dishes[0].image_url, "https://cdn.example.com/dosa.jpg");

      // add_to_cart D0001 (default mode=add, quantity=1), set to 3, then set 0 to remove
      const addRes = await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0001" },
      });
      assert.equal(
        (addRes.structuredContent as { restaurants: Array<{ items: Array<{ quantity: number }> }> })
          .restaurants[0].items[0].quantity,
        1,
      );

      const setRes = await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0001", quantity: 3, mode: "set" },
      });
      assert.equal(
        (setRes.structuredContent as { restaurants: Array<{ items: Array<{ quantity: number }> }> })
          .restaurants[0].items[0].quantity,
        3,
      );

      const removeRes = await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0001", quantity: 0, mode: "set" },
      });
      assert.equal((removeRes.structuredContent as { restaurant_count: number }).restaurant_count, 0);

      // Multi-restaurant cart: R001 (4 * 350 = 1400) + R002 (2 * 400 = 800) = 2200 (> 2000 grand total)
      await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0001", quantity: 4 },
      });
      await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0026", quantity: 2 },
      });

      const viewRes = await client.callTool({ name: "view_cart", arguments: {} });
      const viewData = viewRes.structuredContent as {
        grand_total: number;
        restaurant_count: number;
        restaurants: Array<{ items: Array<{ dish_id: string; image_url: string | null }> }>;
      };
      assert.equal(viewData.grand_total, 2200);
      assert.equal(viewData.restaurant_count, 2);
      // D0001 keeps https image_url; D0026 http image_url is sanitized to null.
      assert.equal(viewData.restaurants[0].items[0].image_url, "https://cdn.example.com/dosa.jpg");
      assert.equal(viewData.restaurants[1].items[0].image_url, null);

      const previewRes = await client.callTool({ name: "preview_order", arguments: {} });
      assert.equal(previewRes.isError, undefined);
      const preview = previewRes.structuredContent as {
        confirmation_id: string;
        grand_total: number;
        requires_high_value_confirmation: boolean;
        delivery_address: string;
        restaurants: Array<{ restaurant: { id: string }; subtotal: number; eta_minutes: number }>;
      };
      assert.equal(preview.grand_total, 2200);
      assert.equal(preview.requires_high_value_confirmation, true);
      assert.equal(preview.restaurants.length, 2);
      assert.notEqual(preview.restaurants[0].eta_minutes, preview.restaurants[1].eta_minutes);
      assert.equal(preview.delivery_address, "TEST ADDRESS - City centre, Bengaluru");

      // Placing without confirm_high_value returns clear error asking to ask the user (no stack trace)
      const failPlaceRes = await client.callTool({
        name: "place_order",
        arguments: { confirmation_id: preview.confirmation_id },
      });
      assert.equal(failPlaceRes.isError, true);
      const failText = (failPlaceRes.content as Array<{ text: string }>)[0].text;
      const failJson = JSON.parse(failText) as {
        error: { code: string; next_step: string };
      };
      assert.equal(failJson.error.code, "HIGH_VALUE_CONFIRMATION_REQUIRED");
      assert.match(failJson.error.next_step, /ask the user/i);
      assert.doesNotMatch(failText, /\bat\s+[\w.]+\s*\(/);

      // Place both orders atomically
      const placeRes = await client.callTool({
        name: "place_order",
        arguments: {
          confirmation_id: preview.confirmation_id,
          confirm_high_value: true,
        },
      });
      assert.equal(placeRes.isError, undefined);
      const placed = placeRes.structuredContent as {
        checkout_id: string;
        grand_total: number;
        orders: Array<{ order_id: string; restaurant_id: string; status: string }>;
      };
      assert.equal(placed.grand_total, 2200);
      assert.equal(placed.orders.length, 2);

      // track_order without order_id returns all orders from latest checkout
      const trackRes = await client.callTool({ name: "track_order", arguments: {} });
      assert.equal(trackRes.isError, undefined);
      const tracked = trackRes.structuredContent as {
        checkout_id: string;
        orders: Array<{ order_id: string }>;
      };
      assert.equal(tracked.checkout_id, placed.checkout_id);
      assert.equal(tracked.orders.length, 2);

      // cancel_order without order_id must ask which one when there are multiple orders
      const cancelAmbiguousRes = await client.callTool({
        name: "cancel_order",
        arguments: {},
      });
      assert.equal(cancelAmbiguousRes.isError, true);
      const ambiguousJson = JSON.parse(
        (cancelAmbiguousRes.content as Array<{ text: string }>)[0].text,
      ) as { error: { code: string; next_step: string } };
      assert.equal(ambiguousJson.error.code, "ORDER_SELECTION_REQUIRED");
      assert.match(ambiguousJson.error.next_step, /ask the user/i);

      // cancel_order with a specific order_id cancels only that order
      const targetId = placed.orders[0].order_id;
      const cancelOneRes = await client.callTool({
        name: "cancel_order",
        arguments: { order_id: targetId },
      });
      assert.equal(cancelOneRes.isError, undefined);
      assert.equal((cancelOneRes.structuredContent as { status: string }).status, "CANCELLED");

      // Sibling order remains PLACED
      const siblingRes = await client.callTool({
        name: "track_order",
        arguments: { order_id: placed.orders[1].order_id },
      });
      assert.equal(
        (siblingRes.structuredContent as { orders: Array<{ status: string }> }).orders[0].status,
        "PLACED",
      );
    } finally {
      await transport.close();
    }
  });
});
