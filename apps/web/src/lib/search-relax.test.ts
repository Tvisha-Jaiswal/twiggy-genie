import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import {
  handleChatRequest,
  pipeWithGuaranteedFallbackReply,
  wrapToolsWithGateAndTrimmer,
  type ChatMcpClientLike,
} from "./chat-handler";
import type { InstalledLanguageModel } from "./model-fallback";
import { SEARCH_LIMIT_NOTE } from "./search-relax";
import { SESSION_COOKIE_NAME } from "./session";
import { DUPLICATE_CALL_NOTE } from "./tool-dedup";
import type { UIMessageChunk } from "ai";

function makeV4Usage() {
  return {
    inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 5, text: 5, reasoning: 0 },
  };
}

function makeModelStream(parts: unknown[]) {
  return new ReadableStream({
    start(controller) {
      for (const part of parts) {
        controller.enqueue(part);
      }
      controller.close();
    },
  });
}

function makeMockModel(
  modelId: string,
  steps: Array<unknown[]>,
): InstalledLanguageModel {
  let stepIndex = 0;
  return {
    specificationVersion: "v4",
    provider: "google.generative-ai",
    modelId,
    supportedUrls: {},
    async doGenerate() {
      throw new Error("not used");
    },
    async doStream() {
      const current = steps[Math.min(stepIndex, steps.length - 1)] ?? [
        {
          type: "finish",
          usage: makeV4Usage(),
          finishReason: { unified: "stop", raw: "stop" },
        },
      ];
      stepIndex += 1;
      return {
        stream: makeModelStream([
          { type: "stream-start", warnings: [] },
          ...current,
        ]),
      };
    },
  } as unknown as InstalledLanguageModel;
}

async function parseSseEvents(response: Response): Promise<Array<Record<string, unknown>>> {
  const raw = await response.text();
  const events: Array<Record<string, unknown>> = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith("data: ")) continue;
    const data = line.slice(6).trim();
    if (!data || data === "[DONE]") continue;
    events.push(JSON.parse(data) as Record<string, unknown>);
  }
  return events;
}

function makeChatRequest(text: string): Request {
  return new Request("http://localhost:3000/api/chat", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: `${SESSION_COOKIE_NAME}=fake-session-token`,
    },
    body: JSON.stringify({
      messages: [
        {
          id: "u1",
          role: "user",
          parts: [{ type: "text", text }],
        },
      ],
    }),
  });
}

describe("relaxed price search and 3-search turn cap", () => {
  it("relaxes only when maxPrice is set and there is no dish match, keeping safety filters", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const { tools, getSearchCount, hasRelaxedSearchUsed } = wrapToolsWithGateAndTrimmer({
      rawTools: {
        search_restaurants: {
          execute: async (args: unknown) => {
            const rec = args as Record<string, unknown>;
            calls.push(rec);
            if ("maxPrice" in rec) {
              return {
                results: [
                  {
                    dish_id: "D9",
                    restaurant_id: "R1",
                    name: "Masala Dosa",
                    restaurant_name: "Biryani House",
                    veg_type: "veg",
                    price: 180,
                    eta_minutes: 25,
                    match_type: "restaurant",
                  },
                ],
              };
            }
            return {
              results: [
                {
                  dish_id: "D1",
                  restaurant_id: "R2",
                  name: "Veg Dum Biryani",
                  restaurant_name: "Spice Hub",
                  veg_type: "veg",
                  price: 360,
                  eta_minutes: 30,
                  match_type: "dish",
                },
                {
                  dish_id: "D2",
                  restaurant_id: "R2",
                  name: "Curd Rice",
                  restaurant_name: "Spice Hub",
                  veg_type: "veg",
                  price: 180,
                  eta_minutes: 30,
                  match_type: "restaurant",
                },
              ],
            };
          },
        },
      },
      messages: [],
      logger: { log: () => undefined, warn: () => undefined },
    });

    const searchFn = (tools.search_restaurants as { execute: (a: unknown, o: unknown) => Promise<Record<string, unknown>> }).execute;
    const output = await searchFn(
      { q: "biryani", maxPrice: 300, diet: "veg", allergens: ["peanut"], minSpice: 2 },
      {},
    );

    assert.equal(calls.length, 2);
    assert.equal(calls[0].maxPrice, 300);
    assert.equal("maxPrice" in calls[1], false);
    assert.equal(calls[1].diet, "veg");
    assert.deepEqual(calls[1].allergens, ["peanut"]);
    assert.equal(calls[1].minSpice, 2);
    assert.equal(calls[1].q, "biryani");

    assert.equal(output.relaxed_price, true);
    assert.equal(output.budget_limit, 300);
    assert.equal(output.note, "relaxed_price: true");
    assert.equal(output.count, 1);
    const items = output.results as Array<Record<string, unknown>>;
    assert.equal(items[0].name, "Veg Dum Biryani");
    assert.equal(items[0].over_budget, true);
    assert.equal(items[0].budget_limit, 300);
    assert.equal(getSearchCount(), 2);
    assert.equal(hasRelaxedSearchUsed(), true);

    // Repeating the original maxPrice args hits the dedup cache with the STRICT result, not relaxed.
    const repeated = await searchFn(
      { q: "biryani", maxPrice: 300, diet: "veg", allergens: ["peanut"], minSpice: 2 },
      {},
    );
    assert.equal(calls.length, 2);
    assert.equal(repeated.note, DUPLICATE_CALL_NOTE);
    assert.equal(repeated.relaxed_price, undefined);
    const strictItems = repeated.results as Array<Record<string, unknown>>;
    assert.equal(strictItems[0].name, "Masala Dosa");

    // Calling without maxPrice directly hits the SEPARATE relaxed cache entry.
    const directRelaxed = await searchFn(
      { q: "biryani", diet: "veg", allergens: ["peanut"], minSpice: 2 },
      {},
    );
    assert.equal(calls.length, 2);
    assert.equal(directRelaxed.note, DUPLICATE_CALL_NOTE);
    assert.equal(directRelaxed.relaxed_price, undefined);
  });

  it("leaves strict results untouched when a dish match exists or maxPrice is absent", async () => {
    let calls = 0;
    const { tools } = wrapToolsWithGateAndTrimmer({
      rawTools: {
        search_restaurants: {
          execute: async () => {
            calls += 1;
            return {
              results: [
                {
                  dish_id: "D1",
                  restaurant_id: "R1",
                  name: "Veg Biryani",
                  restaurant_name: "Tiffin Co",
                  veg_type: "veg",
                  price: 240,
                  eta_minutes: 25,
                  match_type: "dish",
                },
              ],
            };
          },
        },
      },
      messages: [],
      logger: { log: () => undefined, warn: () => undefined },
    });

    const searchFn = (tools.search_restaurants as { execute: (a: unknown, o: unknown) => Promise<Record<string, unknown>> }).execute;
    const res = await searchFn({ q: "biryani", maxPrice: 300 }, {});
    assert.equal(calls, 1);
    assert.equal(res.relaxed_price, undefined);
    assert.equal((res.results as Array<Record<string, unknown>>)[0].over_budget, undefined);
  });

  it("runs a plain no-q search for alternatives when unmatched even after relaxation (max 3 total)", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const { tools, getSearchCount } = wrapToolsWithGateAndTrimmer({
      rawTools: {
        search_restaurants: {
          execute: async (args: unknown) => {
            const rec = args as Record<string, unknown>;
            calls.push(rec);
            if (!("q" in rec)) {
              return {
                results: [
                  {
                    dish_id: "D20",
                    restaurant_id: "R5",
                    name: "Masala Dosa",
                    restaurant_name: "Udupi",
                    cuisine: "South Indian",
                    veg_type: "veg",
                    price: 120,
                    eta_minutes: 20,
                  },
                  {
                    dish_id: "D21",
                    restaurant_id: "R6",
                    name: "Chole Bhature",
                    restaurant_name: "Punjabi Zaika",
                    cuisine: "North Indian",
                    veg_type: "veg",
                    price: 150,
                    eta_minutes: 25,
                  },
                ],
              };
            }
            return {
              results: [
                {
                  dish_id: "D9",
                  restaurant_id: "R1",
                  name: "Idli",
                  restaurant_name: "Biryani Corner",
                  veg_type: "veg",
                  price: 100,
                  eta_minutes: 20,
                  match_type: "restaurant",
                },
              ],
            };
          },
        },
      },
      messages: [],
      logger: { log: () => undefined, warn: () => undefined },
    });

    const searchFn = (tools.search_restaurants as { execute: (a: unknown, o: unknown) => Promise<Record<string, unknown>> }).execute;
    // Call 1: strict (q + maxPrice), Call 2: relaxed (q, no maxPrice), Call 3: plain no-q alternatives
    const first = await searchFn(
      { q: "biryani", maxPrice: 200, diet: "veg", allergens: ["peanut"] },
      {},
    );
    assert.equal(calls.length, 3);
    assert.equal(getSearchCount(), 3);
    assert.equal("q" in calls[2], false);
    assert.equal("maxPrice" in calls[2], false);
    assert.equal(calls[2].diet, "veg");
    assert.deepEqual(calls[2].allergens, ["peanut"]);

    assert.equal(first.no_match, true);
    assert.equal(first.no_match_query, "biryani");
    assert.deepEqual(first.results, []);
    const alts = first.no_match_alternatives as Array<Record<string, unknown>>;
    assert.equal(alts.length, 2);
    assert.equal(alts[0].name, "Masala Dosa");

    // 4th search call must be blocked by the per-turn 3-search cap.
    const capped = await searchFn({ q: "dosa", maxPrice: 200 }, {});
    assert.equal(calls.length, 3);
    assert.equal(capped.search_limit_reached, true);
    assert.equal(capped.note, SEARCH_LIMIT_NOTE);
    assert.deepEqual(capped.results, []);
  });
});

describe("real handleChatRequest stream safety checks", () => {
  const dishPayload = {
    results: [
      {
        dish_id: "D10",
        restaurant_id: "R1",
        name: "Veg Biryani",
        restaurant_name: "Tiffin Co",
        veg_type: "veg",
        price: 250,
        eta_minutes: 30,
        match_type: "dish",
      },
    ],
  };

  function makeFakeMcpClient(): ChatMcpClientLike {
    return {
      async tools() {
        return {
          search_restaurants: {
            description: "Search dishes",
            inputSchema: z.object({ q: z.string().optional(), maxPrice: z.number().optional() }),
            async execute() {
              return dishPayload;
            },
          },
        };
      },
      async close() {
        // no-op
      },
    };
  }

  it("(a) normal turn with assistant text streams unchanged and adds NO fallback message", async () => {
    const logs: string[] = [];
    const response = await handleChatRequest(makeChatRequest("find biryani"), {
      backendUrl: "http://localhost:4000",
      geminiModel: "mock-model",
      geminiApiKey: "fake-key",
      createMcpClient: async () => makeFakeMcpClient(),
      createModels: () => [
        makeMockModel("mock-model", [
          [
            { type: "text-start", id: "t1" },
            { type: "text-delta", id: "t1", delta: "Sure! Here is Veg Biryani." },
            { type: "text-end", id: "t1" },
            {
              type: "finish",
              usage: makeV4Usage(),
              finishReason: { unified: "stop", raw: "stop" },
            },
          ],
        ]),
      ],
      logger: {
        log: (m: unknown) => logs.push(String(m)),
        warn: (m: unknown) => logs.push(String(m)),
        error: (m: unknown) => logs.push(String(m)),
      },
    });

    assert.equal(response.status, 200);
    const events = await parseSseEvents(response);
    const textDeltas = events
      .filter((e) => e.type === "text-delta")
      .map((e) => String(e.delta ?? ""));
    assert.deepEqual(textDeltas, ["Sure! Here is Veg Biryani."]);
    assert.equal(
      logs.some((l) => l.includes("fallback-reply=used")),
      false,
    );
  });

  it("(b) tool parts and results appear in the stream and (c) empty final reply appends fallback exactly once", async () => {
    const logs: string[] = [];
    const response = await handleChatRequest(makeChatRequest("find biryani"), {
      backendUrl: "http://localhost:4000",
      geminiModel: "mock-model",
      geminiApiKey: "fake-key",
      createMcpClient: async () => makeFakeMcpClient(),
      createModels: () => [
        makeMockModel("mock-model", [
          // Step 1: emits tool call
          [
            {
              type: "tool-call",
              toolCallId: "call-1",
              toolName: "search_restaurants",
              input: JSON.stringify({ q: "biryani" }),
            },
            {
              type: "finish",
              usage: makeV4Usage(),
              finishReason: { unified: "tool-calls", raw: "tool_calls" },
            },
          ],
          // Step 2: returns empty reply (no text-delta)
          [
            {
              type: "finish",
              usage: makeV4Usage(),
              finishReason: { unified: "stop", raw: "stop" },
            },
          ],
        ]),
      ],
      logger: {
        log: (m: unknown) => logs.push(String(m)),
        warn: (m: unknown) => logs.push(String(m)),
        error: (m: unknown) => logs.push(String(m)),
      },
    });

    assert.equal(response.status, 200);
    const events = await parseSseEvents(response);

    // (b) tool input and output chunks must both be present in stream order
    const toolInput = events.find((e) => e.type === "tool-input-available");
    const toolOutput = events.find((e) => e.type === "tool-output-available");
    assert.ok(toolInput, "expected tool-input-available event in stream");
    assert.ok(toolOutput, "expected tool-output-available event in stream");
    assert.equal(toolInput.toolName, "search_restaurants");
    const outputObj = toolOutput.output as Record<string, unknown>;
    assert.equal(outputObj.count, 1);

    // (c) fallback text injected exactly once, before the finish event
    const textDeltas = events.filter((e) => e.type === "text-delta");
    assert.equal(textDeltas.length, 1);
    assert.equal(textDeltas[0].delta, "Here are 1 option.");
    const fallbackIdx = events.findIndex((e) => e.type === "text-delta");
    const finishIdx = events.findIndex((e) => e.type === "finish");
    assert.ok(fallbackIdx < finishIdx, "fallback text must appear before finish");
    assert.equal(
      logs.filter((l) => l.includes("fallback-reply=used")).length,
      1,
    );
  });

  it("emits fallback text at most once even if source stream closes without finish", async () => {
    let fallbackCount = 0;
    const source = new ReadableStream<UIMessageChunk>({
      start(controller) {
        controller.enqueue({ type: "start" });
        controller.close();
      },
    });

    const out = pipeWithGuaranteedFallbackReply({
      sourceStream: source,
      toolOutcomes: [
        {
          toolName: "add_to_cart",
          result: { restaurant_count: 1, grand_total: 250 },
        },
      ],
      languageMode: "english",
      onFallbackUsed: () => {
        fallbackCount += 1;
      },
    });

    const reader = out.getReader();
    const chunks: UIMessageChunk[] = [];
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
    }

    assert.equal(fallbackCount, 1);
    assert.equal(chunks.filter((c) => c.type === "text-delta").length, 1);
  });

  it("uses fallback model when primary returns 503 on the first request", async () => {
    let primaryCalls = 0;
    let fallbackCalls = 0;

    const response = await handleChatRequest(makeChatRequest("find biryani"), {
      backendUrl: "http://localhost:4000",
      geminiModel: "primary-model",
      geminiFallbackModels: "fallback-model",
      geminiApiKey: "fake-key",
      retryDelaysMs: [0, 0],
      sleep: async () => undefined,
      createMcpClient: async () => makeFakeMcpClient(),
      createModels: () => [
        {
          specificationVersion: "v4",
          provider: "google.generative-ai",
          modelId: "primary-model",
          supportedUrls: {},
          async doGenerate() {
            throw new Error("not used");
          },
          async doStream() {
            primaryCalls += 1;
            throw Object.assign(new Error("503 Service Unavailable"), { statusCode: 503 });
          },
        } as unknown as InstalledLanguageModel,
        {
          specificationVersion: "v4",
          provider: "google.generative-ai",
          modelId: "fallback-model",
          supportedUrls: {},
          async doGenerate() {
            throw new Error("not used");
          },
          async doStream() {
            fallbackCalls += 1;
            return {
              stream: makeModelStream([
                { type: "stream-start", warnings: [] },
                { type: "text-start", id: "t1" },
                { type: "text-delta", id: "t1", delta: "Answered by fallback model." },
                { type: "text-end", id: "t1" },
                {
                  type: "finish",
                  usage: makeV4Usage(),
                  finishReason: { unified: "stop", raw: "stop" },
                },
              ]),
            };
          },
        } as unknown as InstalledLanguageModel,
      ],
      logger: { log: () => undefined, warn: () => undefined, error: () => undefined },
    });

    assert.equal(response.status, 200);
    const events = await parseSseEvents(response);
    assert.equal(primaryCalls, 3); // 1 initial + 2 same-model retries
    assert.equal(fallbackCalls, 1);
    assert.equal(
      events.find((e) => e.type === "error"),
      undefined,
    );
    const text = events
      .filter((e) => e.type === "text-delta")
      .map((e) => String(e.delta ?? ""))
      .join("");
    assert.equal(text, "Answered by fallback model.");
  });

  it("shows friendly busy message when both primary and fallback return 503 before any tool ran", async () => {
    const response = await handleChatRequest(makeChatRequest("find biryani"), {
      backendUrl: "http://localhost:4000",
      geminiModel: "primary-model",
      geminiFallbackModels: "fallback-model",
      geminiApiKey: "fake-key",
      retryDelaysMs: [0, 0],
      sleep: async () => undefined,
      createMcpClient: async () => makeFakeMcpClient(),
      createModels: () => [
        {
          specificationVersion: "v4",
          provider: "google.generative-ai",
          modelId: "primary-model",
          supportedUrls: {},
          async doGenerate() {
            throw new Error("not used");
          },
          async doStream() {
            throw Object.assign(new Error("503 overloaded"), { statusCode: 503 });
          },
        } as unknown as InstalledLanguageModel,
        {
          specificationVersion: "v4",
          provider: "google.generative-ai",
          modelId: "fallback-model",
          supportedUrls: {},
          async doGenerate() {
            throw new Error("not used");
          },
          async doStream() {
            throw Object.assign(new Error("503 overloaded"), { statusCode: 503 });
          },
        } as unknown as InstalledLanguageModel,
      ],
      logger: { log: () => undefined, warn: () => undefined, error: () => undefined },
    });

    assert.equal(response.status, 200);
    const events = await parseSseEvents(response);
    const errEvent = events.find((e) => e.type === "error");
    assert.ok(errEvent, "expected error event when no tool ran and all models failed");
    assert.equal(
      errEvent.errorText,
      "Genie is busy right now. Please try again in a moment.",
    );
  });

  it("emits deterministic fallback reply and keeps tool results when step 2 fails with 503 (never re-runs tool)", async () => {
    const logs: string[] = [];
    let toolRuns = 0;
    let modelCalls = 0;

    const response = await handleChatRequest(makeChatRequest("find biryani"), {
      backendUrl: "http://localhost:4000",
      geminiModel: "primary-model",
      geminiFallbackModels: "fallback-model",
      geminiApiKey: "fake-key",
      retryDelaysMs: [0, 0],
      sleep: async () => undefined,
      createMcpClient: async () => ({
        async tools() {
          return {
            search_restaurants: {
              description: "Search dishes",
              inputSchema: z.object({ q: z.string().optional(), maxPrice: z.number().optional() }),
              async execute() {
                toolRuns += 1;
                return dishPayload;
              },
            },
          };
        },
        async close() {
          // no-op
        },
      }),
      createModels: () => [
        {
          specificationVersion: "v4",
          provider: "google.generative-ai",
          modelId: "primary-model",
          supportedUrls: {},
          async doGenerate() {
            throw new Error("not used");
          },
          async doStream() {
            modelCalls += 1;
            if (modelCalls === 1) {
              return {
                stream: makeModelStream([
                  { type: "stream-start", warnings: [] },
                  {
                    type: "tool-call",
                    toolCallId: "call-1",
                    toolName: "search_restaurants",
                    input: JSON.stringify({ q: "biryani" }),
                  },
                  {
                    type: "finish",
                    usage: makeV4Usage(),
                    finishReason: { unified: "tool-calls", raw: "tool_calls" },
                  },
                ]),
              };
            }
            throw Object.assign(new Error("503 overloaded"), { statusCode: 503 });
          },
        } as unknown as InstalledLanguageModel,
      ],
      logger: {
        log: (m: unknown) => logs.push(String(m)),
        warn: (m: unknown) => logs.push(String(m)),
        error: (m: unknown) => logs.push(String(m)),
      },
    });

    assert.equal(response.status, 200);
    const events = await parseSseEvents(response);

    assert.equal(toolRuns, 1, "tool must never be re-run during retries");
    assert.equal(
      events.find((e) => e.type === "error"),
      undefined,
      "must not emit an error chunk after tools already ran",
    );
    assert.ok(events.find((e) => e.type === "tool-output-available"));
    const textDeltas = events.filter((e) => e.type === "text-delta");
    assert.equal(textDeltas.length, 1);
    assert.equal(textDeltas[0].delta, "Here are 1 option.");
    assert.ok(
      logs.some((l) => l.includes("fallback-reply=used reason=model-unavailable")),
    );
  });

  it("keeps partial streamed text when failing mid-stream without retrying or adding fallback", async () => {
    const logs: string[] = [];
    let modelCalls = 0;

    const response = await handleChatRequest(makeChatRequest("find biryani"), {
      backendUrl: "http://localhost:4000",
      geminiModel: "primary-model",
      geminiFallbackModels: "fallback-model",
      geminiApiKey: "fake-key",
      retryDelaysMs: [0, 0],
      sleep: async () => undefined,
      createMcpClient: async () => makeFakeMcpClient(),
      createModels: () => [
        {
          specificationVersion: "v4",
          provider: "google.generative-ai",
          modelId: "primary-model",
          supportedUrls: {},
          async doGenerate() {
            throw new Error("not used");
          },
          async doStream() {
            modelCalls += 1;
            return {
              stream: makeModelStream([
                { type: "stream-start", warnings: [] },
                { type: "text-start", id: "t1" },
                { type: "text-delta", id: "t1", delta: "Here is Veg Biryani" },
                {
                  type: "error",
                  error: Object.assign(new Error("503 mid stream"), { statusCode: 503 }),
                },
              ]),
            };
          },
        } as unknown as InstalledLanguageModel,
      ],
      logger: {
        log: (m: unknown) => logs.push(String(m)),
        warn: (m: unknown) => logs.push(String(m)),
        error: (m: unknown) => logs.push(String(m)),
      },
    });

    assert.equal(response.status, 200);
    const events = await parseSseEvents(response);
    assert.equal(modelCalls, 1);
    assert.equal(events.find((e) => e.type === "error"), undefined);
    const textDeltas = events
      .filter((e) => e.type === "text-delta")
      .map((e) => String(e.delta ?? ""));
    assert.deepEqual(textDeltas, ["Here is Veg Biryani"]);
    assert.equal(
      logs.some((l) => l.includes("fallback-reply=used")),
      false,
    );
  });

  it("appends deterministic fallback when only whitespace streamed before error after tools ran", async () => {
    const logs: string[] = [];
    let modelCalls = 0;

    const response = await handleChatRequest(makeChatRequest("find biryani"), {
      backendUrl: "http://localhost:4000",
      geminiModel: "primary-model",
      geminiApiKey: "fake-key",
      retryDelaysMs: [0, 0],
      sleep: async () => undefined,
      createMcpClient: async () => makeFakeMcpClient(),
      createModels: () => [
        {
          specificationVersion: "v4",
          provider: "google.generative-ai",
          modelId: "primary-model",
          supportedUrls: {},
          async doGenerate() {
            throw new Error("not used");
          },
          async doStream() {
            modelCalls += 1;
            if (modelCalls === 1) {
              return {
                stream: makeModelStream([
                  { type: "stream-start", warnings: [] },
                  {
                    type: "tool-call",
                    toolCallId: "call-1",
                    toolName: "search_restaurants",
                    input: JSON.stringify({ q: "biryani" }),
                  },
                  {
                    type: "finish",
                    usage: makeV4Usage(),
                    finishReason: { unified: "tool-calls", raw: "tool_calls" },
                  },
                ]),
              };
            }
            return {
              stream: makeModelStream([
                { type: "stream-start", warnings: [] },
                { type: "text-start", id: "t1" },
                { type: "text-delta", id: "t1", delta: "   " },
                {
                  type: "error",
                  error: Object.assign(new Error("503 mid stream"), { statusCode: 503 }),
                },
              ]),
            };
          },
        } as unknown as InstalledLanguageModel,
      ],
      logger: {
        log: (m: unknown) => logs.push(String(m)),
        warn: (m: unknown) => logs.push(String(m)),
        error: (m: unknown) => logs.push(String(m)),
      },
    });

    assert.equal(response.status, 200);
    const events = await parseSseEvents(response);
    assert.equal(events.find((e) => e.type === "error"), undefined);
    const nonEmptyText = events
      .filter((e) => e.type === "text-delta")
      .map((e) => String(e.delta ?? ""))
      .filter((d) => d.trim().length > 0);
    assert.deepEqual(nonEmptyText, ["Here are 1 option."]);
    assert.ok(
      logs.some((l) => l.includes("fallback-reply=used reason=model-unavailable")),
    );
  });
});
