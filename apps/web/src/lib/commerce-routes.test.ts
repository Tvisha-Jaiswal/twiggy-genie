import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getCartDishQuantity,
  getTotalCartItemCount,
  type CartResponse,
} from "./cart-types";
import { proxyCommerceRequest } from "./commerce-proxy";
import { SESSION_COOKIE_NAME } from "./session";

describe("commerce proxy route handlers", () => {
  it("rejects cross-site POST, PATCH, and DELETE requests with 403", async () => {
    // Different Origin header
    for (const method of ["POST", "PATCH", "DELETE"] as const) {
      const req = new Request("https://app.example.com/api/cart/items", {
        method,
        headers: {
          host: "app.example.com",
          origin: "https://evil.example.com",
          cookie: `${SESSION_COOKIE_NAME}=tok_1`,
        },
        body: method === "DELETE" ? undefined : JSON.stringify({ dish_id: "D0001", quantity: 1 }),
      });

      const res = await proxyCommerceRequest(
        req,
        { backendPath: "/api/cart/items", method, includeBody: method !== "DELETE" },
        { backendUrl: "https://backend.example.com" },
      );
      assert.equal(res.status, 403, `Expected 403 for cross-origin ${method}`);
      const json = (await res.json()) as { error: { code: string } };
      assert.equal(json.error.code, "FORBIDDEN_ORIGIN");
    }

    // Sec-Fetch-Site: cross-site
    const crossSiteReq = new Request("https://app.example.com/api/orders/preview", {
      method: "POST",
      headers: {
        "sec-fetch-site": "cross-site",
        cookie: `${SESSION_COOKIE_NAME}=tok_1`,
      },
    });
    const crossSiteRes = await proxyCommerceRequest(
      crossSiteReq,
      { backendPath: "/api/orders/preview", method: "POST" },
      { backendUrl: "https://backend.example.com" },
    );
    assert.equal(crossSiteRes.status, 403);
  });

  it("returns 401 when session cookie is missing", async () => {
    const req = new Request("https://app.example.com/api/cart/items", {
      method: "POST",
      headers: {
        host: "app.example.com",
        origin: "https://app.example.com",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ dish_id: "D0001", quantity: 1 }),
    });

    const res = await proxyCommerceRequest(
      req,
      { backendPath: "/api/cart/items", method: "POST", includeBody: true },
      { backendUrl: "https://backend.example.com" },
    );
    assert.equal(res.status, 401);
  });

  it("passes through safe blocked commerce reasons and strips raw backend HTML/stack errors", async () => {
    const blockedReq = new Request("https://app.example.com/api/cart/items", {
      method: "POST",
      headers: {
        host: "app.example.com",
        origin: "https://app.example.com",
        cookie: `${SESSION_COOKIE_NAME}=tok_1`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ dish_id: "D0002", quantity: 1 }),
    });

    const blockedRes = await proxyCommerceRequest(
      blockedReq,
      { backendPath: "/api/cart/items", method: "POST", includeBody: true },
      {
        backendUrl: "https://backend.example.com",
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              code: "SAFETY_CONFLICT",
              error: "Contains an allergen excluded by your profile.",
            }),
            { status: 409, headers: { "Content-Type": "application/json" } },
          ),
      },
    );
    assert.equal(blockedRes.status, 409);
    assert.deepEqual(await blockedRes.json(), {
      error: {
        code: "SAFETY_CONFLICT",
        message: "Contains an allergen excluded by your profile.",
      },
    });

    const rawErrReq = new Request("https://app.example.com/api/cart", {
      method: "GET",
      headers: { cookie: `${SESSION_COOKIE_NAME}=tok_1` },
    });
    const rawErrRes = await proxyCommerceRequest(
      rawErrReq,
      { backendPath: "/api/cart", method: "GET" },
      {
        backendUrl: "https://backend.example.com",
        fetchImpl: async () =>
          new Response("<html>Error at D:\\secret\\db.ts:9</html>", {
            status: 500,
            headers: { "Content-Type": "text/html" },
          }),
      },
    );
    assert.equal(rawErrRes.status, 500);
    const rawBody = await rawErrRes.text();
    assert.doesNotMatch(rawBody, /<html|secret|db\.ts/i);
  });

  it("computes live cart badge item count and per-dish quantity", () => {
    const cart: CartResponse = {
      restaurant_count: 2,
      subtotal: 750,
      grand_total: 750,
      total: 750,
      restaurants: [
        {
          restaurant: {
            id: "R1",
            name: "A",
            city: "Bengaluru",
            cuisine: "South Indian",
            open_hours: "10:00-23:00",
            is_open: true,
          },
          subtotal: 400,
          items: [
            {
              dish_id: "D1",
              name: "Dosa",
              veg_type: "veg",
              jain_friendly: false,
              spice_level: 2,
              allergens: [],
              unit_price: 200,
              quantity: 2,
              line_total: 400,
              prep_minutes: 10,
            },
          ],
        },
        {
          restaurant: {
            id: "R2",
            name: "B",
            city: "Bengaluru",
            cuisine: "North Indian",
            open_hours: "10:00-23:00",
            is_open: true,
          },
          subtotal: 350,
          items: [
            {
              dish_id: "D2",
              name: "Paneer",
              veg_type: "veg",
              jain_friendly: false,
              spice_level: 3,
              allergens: ["dairy"],
              unit_price: 350,
              quantity: 1,
              line_total: 350,
              prep_minutes: 20,
            },
          ],
        },
      ],
    };

    assert.equal(getTotalCartItemCount(cart), 3);
    assert.equal(getCartDishQuantity(cart, "D1"), 2);
    assert.equal(getCartDishQuantity(cart, "D2"), 1);
    assert.equal(getCartDishQuantity(cart, "D999"), 0);
    assert.equal(getTotalCartItemCount(null), 0);
  });
});
