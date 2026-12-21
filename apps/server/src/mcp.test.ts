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
} from "./commerce/types.js";
import { createMcpExpressHandler } from "./mcp/index.js";
import { buildSearchResponse, resolveEffectiveSearchParams } from "./search.js";

// 12:00 IST = 06:30 UTC (R001 open 10:00-23:00 IST)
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
        lat: 13.04221,
        lng: 77.61355,
        rating: 4.7,
        open_hours: "10:00-23:00",
        is_open: true,
        price_band: 2,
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
        restaurant: restaurants.get("R001")!,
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
      return [...orders.values()]
        .filter((o) => o.user_id === userId)
        .sort((a, b) => b.placed_at.getTime() - a.placed_at.getTime());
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

      const addTool = tools.find((t) => t.name === "add_to_cart");
      assert.ok(addTool?.description?.includes("set"));
      assert.ok(addTool?.description?.includes("0"));
    } finally {
      await transport.close();
    }
  });

  it("supports get_menu(R001), add_to_cart(D0001) add/set/remove, and full search -> add -> preview -> place -> track -> cancel flow", async () => {
    const { client, transport } = await createClient();
    try {
      // search_restaurants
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
      assert.equal("description" in searchData.results[0], false);

      // get_menu on R001
      const menuRes = await client.callTool({
        name: "get_menu",
        arguments: { restaurant_id: "R001" },
      });
      assert.equal(menuRes.isError, undefined);
      const menuData = menuRes.structuredContent as {
        restaurant: Record<string, unknown>;
        dishes: Array<{ dish_id: string }>;
      };
      assert.equal(menuData.restaurant.id, "R001");
      assert.equal("description" in menuData.restaurant, false);
      assert.equal(menuData.dishes[0].dish_id, "D0001");

      // add_to_cart D0001 (default mode=add, default quantity=1)
      const addRes = await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0001" },
      });
      assert.equal(addRes.isError, undefined);
      assert.equal(
        (addRes.structuredContent as { items: Array<{ quantity: number }> }).items[0]
          .quantity,
        1,
      );

      // add_to_cart mode="set" changes quantity to 3
      const setRes = await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0001", quantity: 3, mode: "set" },
      });
      assert.equal(setRes.isError, undefined);
      assert.equal(
        (setRes.structuredContent as { items: Array<{ quantity: number }> }).items[0]
          .quantity,
        3,
      );

      // add_to_cart mode="set" with quantity=0 removes the item
      const removeRes = await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0001", quantity: 0, mode: "set" },
      });
      assert.equal(removeRes.isError, undefined);
      assert.equal(
        (removeRes.structuredContent as { items: unknown[] }).items.length,
        0,
      );

      // Re-add 7 items (7 * 350 = 2450 > 2000) to test high-value error message
      await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0001", quantity: 7 },
      });

      const viewRes = await client.callTool({
        name: "view_cart",
        arguments: {},
      });
      assert.equal((viewRes.structuredContent as { total: number }).total, 2450);

      const previewRes = await client.callTool({
        name: "preview_order",
        arguments: {},
      });
      assert.equal(previewRes.isError, undefined);
      const preview = previewRes.structuredContent as {
        confirmation_id: string;
        total: number;
        requires_high_value_confirmation: boolean;
        delivery_address: string;
      };
      assert.equal(preview.total, 2450);
      assert.equal(preview.requires_high_value_confirmation, true);
      assert.equal(preview.delivery_address, "TEST ADDRESS - City centre, Bengaluru");

      // Placing without confirm_high_value returns clear error asking to ask the user (no stack trace)
      const failPlaceRes = await client.callTool({
        name: "place_order",
        arguments: { confirmation_id: preview.confirmation_id },
      });
      assert.equal(failPlaceRes.isError, true);
      const failText = (failPlaceRes.content as Array<{ text: string }>)[0].text;
      const failJson = JSON.parse(failText) as {
        error: { code: string; message: string; next_step: string };
      };
      assert.equal(failJson.error.code, "HIGH_VALUE_CONFIRMATION_REQUIRED");
      assert.match(failJson.error.next_step, /ask the user/i);
      assert.doesNotMatch(failText, /\bat\s+[\w.]+\s*\(/);

      // Place with explicit confirmation flag
      const placeRes = await client.callTool({
        name: "place_order",
        arguments: {
          confirmation_id: preview.confirmation_id,
          confirm_high_value: true,
        },
      });
      assert.equal(placeRes.isError, undefined);
      const placed = placeRes.structuredContent as { order_id: string; status: string };
      assert.equal(placed.status, "PLACED");

      // track_order without order_id uses latest order
      const trackRes = await client.callTool({
        name: "track_order",
        arguments: {},
      });
      assert.equal(trackRes.isError, undefined);
      assert.equal(
        (trackRes.structuredContent as { order_id: string }).order_id,
        placed.order_id,
      );

      // cancel_order without order_id cancels latest order
      const cancelRes = await client.callTool({
        name: "cancel_order",
        arguments: {},
      });
      assert.equal(cancelRes.isError, undefined);
      assert.equal(
        (cancelRes.structuredContent as { status: string }).status,
        "CANCELLED",
      );
    } finally {
      await transport.close();
    }
  });
});
