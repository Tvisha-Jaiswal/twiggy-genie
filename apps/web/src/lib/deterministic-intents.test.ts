import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { tool } from "ai";
import { z } from "zod";
import { handleChatRequest, wrapToolsWithGateAndTrimmer } from "./chat-handler";
import {
  extractSearchCandidates,
  findExactAddMatch,
  isBillRequest,
  isExplicitAdd,
  parseExplicitAdd,
} from "./deterministic-intents";
import type { InstalledLanguageModel } from "./model-fallback";

function makeToolRecordingModel(
  steps: Array<{
    toolCall?: { id: string; name: string; input: Record<string, unknown> };
    text?: string;
  }>,
  seenToolChoices: unknown[],
): InstalledLanguageModel {
  let stepIdx = 0;
  return {
    specificationVersion: "v3",
    provider: "google",
    modelId: "fake-model",
    supportedUrls: {},
    doGenerate: async () => {
      throw new Error("doGenerate not used");
    },
    doStream: async (options: { toolChoice?: unknown }) => {
      seenToolChoices.push(options.toolChoice);
      const spec = steps[Math.min(stepIdx, steps.length - 1)];
      stepIdx += 1;

      return {
        stream: new ReadableStream({
          start(controller) {
            if (spec.toolCall) {
              controller.enqueue({
                type: "tool-call",
                toolCallId: spec.toolCall.id,
                toolName: spec.toolCall.name,
                input: JSON.stringify(spec.toolCall.input),
              });
            }
            if (spec.text) {
              controller.enqueue({ type: "text-start", id: "txt-1" });
              controller.enqueue({ type: "text-delta", id: "txt-1", delta: spec.text });
              controller.enqueue({ type: "text-end", id: "txt-1" });
            }
            controller.enqueue({
              type: "finish",
              finishReason: {
                unified: spec.toolCall ? "tool-calls" : "stop",
                raw: undefined,
              },
              usage: {
                inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 5, text: 5, reasoning: 0 },
              },
            });
            controller.close();
          },
        }),
      };
    },
  } as unknown as InstalledLanguageModel;
}

describe("isBillRequest", () => {
  it("matches standalone bill/checkout phrases including Hinglish", () => {
    const positives = [
      "show the bill",
      "The bill",
      "bill please!",
      "checkout",
      "review my order",
      "what's the total?",
      "ready to order",
      "bill dikhao",
    ];
    for (const phrase of positives) {
      assert.equal(isBillRequest(phrase), true, `Expected true for: "${phrase}"`);
    }
  });

  it("rejects phrases containing dishes, changes, or extra requests", () => {
    const negatives = [
      "bill of fare for biryani",
      "add dosa and show the bill",
      "change quantity and checkout",
      "show the bill after removing paneer",
      "something spicy under 300",
      "hello",
    ];
    for (const phrase of negatives) {
      assert.equal(isBillRequest(phrase), false, `Expected false for: "${phrase}"`);
    }
  });
});

describe("explicit add parsing and name matching", () => {
  it("parses explicit add phrases and rejects vague/multi-clause ones", () => {
    assert.deepEqual(parseExplicitAdd("add Masala Dosa from Spice House 64"), {
      quantity: 1,
      dishName: "Masala Dosa",
      restaurantName: "Spice House 64",
    });
    assert.deepEqual(parseExplicitAdd("Add 2 Paneer Biryani from Royal Kitchen to my cart"), {
      quantity: 2,
      dishName: "Paneer Biryani",
      restaurantName: "Royal Kitchen",
    });
    assert.deepEqual(parseExplicitAdd("add 3 Idli"), {
      quantity: 3,
      dishName: "Idli",
      restaurantName: null,
    });
    assert.equal(isExplicitAdd("add something spicy"), false);
    assert.equal(isExplicitAdd("add dosa and idli"), false);
    assert.equal(isExplicitAdd("add the first one"), false);
  });

  it("matches case/punctuation-insensitively, strips size suffixes, and flags ambiguity", () => {
    const candidates = extractSearchCandidates({
      results: [
        { dish_id: "D001", name: "Lemon Rice (Regular)", restaurant_name: "Udupi, Café!" },
        { dish_id: "D002", name: "Lemon Rice (Special)", restaurant_name: "Udupi, Café!" },
        { dish_id: "D003", name: "Masala Dosa (Combo)", restaurant_name: "Udupi, Café!" },
      ],
    });

    // Exact full name matches unambiguously
    const exact = findExactAddMatch(
      { quantity: 2, dishName: "lemon rice (special)", restaurantName: "udupi cafe" },
      candidates,
    );
    assert.equal(exact.kind, "match");
    if (exact.kind === "match") {
      assert.equal(exact.dish_id, "D002");
      assert.equal(exact.quantity, 2);
    }

    // Ignoring size suffix matches single dish unambiguously
    const singleBase = findExactAddMatch(
      { quantity: 1, dishName: "Masala Dosa", restaurantName: "Udupi Cafe" },
      candidates,
    );
    assert.equal(singleBase.kind, "match");
    if (singleBase.kind === "match") {
      assert.equal(singleBase.dish_id, "D003");
    }

    // Multiple sizes match base name -> ambiguous (lists options, does NOT add)
    const ambiguous = findExactAddMatch(
      { quantity: 1, dishName: "Lemon Rice", restaurantName: "Udupi Cafe" },
      candidates,
    );
    assert.equal(ambiguous.kind, "ambiguous");
    if (ambiguous.kind === "ambiguous") {
      assert.equal(ambiguous.options.length, 2);
      assert.match(ambiguous.message, /Regular/);
      assert.match(ambiguous.message, /Special/);
    }

    // Missing restaurant vs missing dish
    const missRest = findExactAddMatch(
      { quantity: 1, dishName: "Masala Dosa", restaurantName: "Unknown Place" },
      candidates,
    );
    assert.equal(missRest.kind, "missing_restaurant");

    const missDish = findExactAddMatch(
      { quantity: 1, dishName: "Gulab Jamun", restaurantName: "Udupi Cafe" },
      candidates,
    );
    assert.equal(missDish.kind, "missing_dish");
  });

  it("overrides model args on forced explicit add and keeps earlier-turn card adds working", async () => {
    const receivedAddArgs: Array<Record<string, unknown>> = [];
    const rawTools = {
      search_restaurants: tool({
        description: "search",
        inputSchema: z.object({ q: z.string().optional() }),
        execute: async () => ({
          results: [
            {
              dish_id: "D003",
              restaurant_id: "R001",
              name: "Masala Dosa (Combo)",
              restaurant_name: "Udupi Cafe",
              price: 120,
              eta_minutes: 25,
              rating: 4.5,
              restaurant_rating: 4.4,
              veg_type: "veg",
              jain_friendly: false,
              spice_level: 2,
              allergens: [],
              match_type: "dish",
            },
          ],
        }),
      }),
      add_to_cart: tool({
        description: "add",
        inputSchema: z.object({
          dish_id: z.string(),
          quantity: z.number(),
          mode: z.enum(["add", "set"]).optional(),
        }),
        execute: async (args) => {
          receivedAddArgs.push(args);
          return { restaurant_count: 1, subtotal: 240, grand_total: 240, total: 240, restaurants: [] };
        },
      }),
    };

    // Explicit add: model tries wrong dish_id & wrong qty, wrapper MUST override to D003 x 2
    const explicit = parseExplicitAdd("add 2 Masala Dosa from Udupi Cafe");
    const wrappedExplicit = wrapToolsWithGateAndTrimmer({
      rawTools,
      messages: [{ role: "user", parts: [{ type: "text", text: "add 2 Masala Dosa from Udupi Cafe" }] }],
      explicitAdd: explicit,
    });
    const searchExec = (wrappedExplicit.tools.search_restaurants as { execute: (a: unknown, o: unknown) => Promise<unknown> }).execute;
    const addExec = (wrappedExplicit.tools.add_to_cart as { execute: (a: unknown, o: unknown) => Promise<unknown> }).execute;
    await searchExec({ q: "Masala Dosa" }, {});
    const prepared = wrappedExplicit.prepareForcedAdd();
    assert.deepEqual(prepared, { dish_id: "D003", quantity: 2 });
    await addExec({ dish_id: "D_WRONG", quantity: 99 }, {});
    assert.deepEqual(receivedAddArgs[0], { dish_id: "D003", quantity: 2, mode: "add" });

    // Non-explicit add (e.g. clicking or adding from earlier turn card): does NOT require this-turn search
    const wrappedNormal = wrapToolsWithGateAndTrimmer({
      rawTools,
      messages: [{ role: "user", parts: [{ type: "text", text: "add that one please" }] }],
      explicitAdd: null,
    });
    const normalAddExec = (wrappedNormal.tools.add_to_cart as { execute: (a: unknown, o: unknown) => Promise<unknown> }).execute;
    const resNormal = await normalAddExec({ dish_id: "D_EARLIER_TURN", quantity: 1 }, {});
    assert.equal("error" in (resNormal as Record<string, unknown>), false);
    assert.deepEqual(receivedAddArgs[1], { dish_id: "D_EARLIER_TURN", quantity: 1 });
  });
});

describe("handleChatRequest forced toolChoice", () => {
  it("forces preview_order on step 0 for standalone bill requests and handles empty cart", async () => {
    const seenToolChoices: unknown[] = [];
    const req = new Request("http://localhost:3000/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: "twiggy_session=tok_test" },
      body: JSON.stringify({
        messages: [{ role: "user", parts: [{ type: "text", text: "show the bill" }] }],
      }),
    });

    const res = await handleChatRequest(req, {
      backendUrl: "http://127.0.0.1:4000",
      geminiModel: "test-model",
      geminiApiKey: "fake-key",
      createMcpClient: async () => ({
        tools: async () => ({
          preview_order: tool({
            description: "preview",
            inputSchema: z.object({}),
            execute: async () => ({
              error: { code: "EMPTY_CART", message: "Your cart is empty.", next_step: "Add a dish." },
            }),
          }),
        }),
        close: async () => undefined,
      }),
      createModels: () => [
        makeToolRecordingModel(
          [
            { toolCall: { id: "c1", name: "preview_order", input: {} } },
            { text: "Your cart is empty right now." },
          ],
          seenToolChoices,
        ),
      ],
    });

    assert.equal(res.status, 200);
    const body = await res.text();
    assert.deepEqual(seenToolChoices[0], { type: "tool", toolName: "preview_order" });
    assert.deepEqual(seenToolChoices[1], { type: "auto" });
    assert.ok(body.includes("cart is empty"));
  });

  it("forces add_to_cart on step 1 after search returns an exact match, and leaves normal requests auto", async () => {
    const seenToolChoices: unknown[] = [];
    const addArgs: Array<Record<string, unknown>> = [];

    const req = new Request("http://localhost:3000/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: "twiggy_session=tok_test" },
      body: JSON.stringify({
        messages: [{ role: "user", parts: [{ type: "text", text: "add 2 Masala Dosa from Udupi Cafe" }] }],
      }),
    });

    const res = await handleChatRequest(req, {
      backendUrl: "http://127.0.0.1:4000",
      geminiModel: "test-model",
      geminiApiKey: "fake-key",
      createMcpClient: async () => ({
        tools: async () => ({
          search_restaurants: tool({
            description: "search",
            inputSchema: z.object({ q: z.string().optional() }),
            execute: async () => ({
              results: [
                {
                  dish_id: "D003",
                  restaurant_id: "R001",
                  name: "Masala Dosa (Regular)",
                  restaurant_name: "Udupi Cafe",
                  price: 120,
                  eta_minutes: 25,
                  rating: 4.5,
                  restaurant_rating: 4.4,
                  veg_type: "veg",
                  jain_friendly: false,
                  spice_level: 2,
                  allergens: [],
                  match_type: "dish",
                },
              ],
            }),
          }),
          add_to_cart: tool({
            description: "add",
            inputSchema: z.object({ dish_id: z.string(), quantity: z.number(), mode: z.enum(["add", "set"]).optional() }),
            execute: async (a) => {
              addArgs.push(a);
              return { restaurant_count: 1, subtotal: 240, grand_total: 240, total: 240, restaurants: [] };
            },
          }),
        }),
        close: async () => undefined,
      }),
      createModels: () => [
        makeToolRecordingModel(
          [
            { toolCall: { id: "s1", name: "search_restaurants", input: { q: "Masala Dosa" } } },
            { toolCall: { id: "a1", name: "add_to_cart", input: { dish_id: "WRONG", quantity: 9 } } },
            { text: "Added 2 Masala Dosa to your cart." },
          ],
          seenToolChoices,
        ),
      ],
    });

    assert.equal(res.status, 200);
    await res.text();
    assert.deepEqual(seenToolChoices[0], { type: "auto" });
    assert.deepEqual(seenToolChoices[1], { type: "tool", toolName: "add_to_cart" });
    assert.deepEqual(addArgs[0], { dish_id: "D003", quantity: 2, mode: "add" });

    // Normal request -> never forces toolChoice
    const normalChoices: unknown[] = [];
    const req2 = new Request("http://localhost:3000/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: "twiggy_session=tok_test" },
      body: JSON.stringify({
        messages: [{ role: "user", parts: [{ type: "text", text: "veg biryani under 300" }] }],
      }),
    });
    const res2 = await handleChatRequest(req2, {
      backendUrl: "http://127.0.0.1:4000",
      geminiModel: "test-model",
      geminiApiKey: "fake-key",
      createMcpClient: async () => ({
        tools: async () => ({}),
        close: async () => undefined,
      }),
      createModels: () => [makeToolRecordingModel([{ text: "Searching for biryani." }], normalChoices)],
    });
    assert.equal(res2.status, 200);
    await res2.text();
    assert.deepEqual(normalChoices[0], { type: "auto" });
  });
});
