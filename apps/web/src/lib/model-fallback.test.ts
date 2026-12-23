import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeRetryDelayMs,
  createTurnFallbackModel,
  DEFAULT_RETRY_DELAYS_MS,
  getMinimalThinkingConfig,
  isFallbackableModelError,
  parseFallbackModels,
  type FallbackCallOptions,
  type InstalledLanguageModel,
} from "./model-fallback";

function makeStream(chunks: unknown[]) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
}

function makeFakeModel(
  modelId: string,
  handler: (options: FallbackCallOptions, callNumber: number) => Promise<unknown>,
): InstalledLanguageModel {
  let calls = 0;
  return {
    specificationVersion: "v4",
    provider: "google.generative-ai",
    modelId,
    supportedUrls: {},
    async doGenerate() {
      throw new Error("not used");
    },
    async doStream(options: FallbackCallOptions) {
      calls += 1;
      return handler(options, calls);
    },
  } as unknown as InstalledLanguageModel;
}

async function drainStream(stream: ReadableStream<unknown>): Promise<unknown[]> {
  const reader = stream.getReader();
  const chunks: unknown[] = [];
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  return chunks;
}

describe("model fallback and same-model retry wrapper", () => {
  it("parses GEMINI_FALLBACK_MODELS cleanly without duplicating primary", () => {
    assert.deepEqual(
      parseFallbackModels("gemini-primary", " gemini-fallback-1 , gemini-primary, gemini-fallback-2 , "),
      ["gemini-primary", "gemini-fallback-1", "gemini-fallback-2"],
    );
    assert.deepEqual(parseFallbackModels("gemini-primary", undefined), ["gemini-primary"]);
  });

  it("treats 429, 500, and 503 as retryable/fallbackable overload errors", () => {
    assert.equal(
      isFallbackableModelError(Object.assign(new Error("Too many"), { statusCode: 429 })),
      true,
    );
    assert.equal(
      isFallbackableModelError(Object.assign(new Error("Internal"), { statusCode: 500 })),
      true,
    );
    assert.equal(
      isFallbackableModelError(Object.assign(new Error("Unavailable"), { statusCode: 503 })),
      true,
    );
    assert.equal(
      isFallbackableModelError(Object.assign(new Error("Bad request"), { statusCode: 400 })),
      false,
    );
  });

  it("computes jittered backoff delays in the expected range", () => {
    assert.equal(computeRetryDelayMs(1000, () => 0), 1000);
    assert.equal(computeRetryDelayMs(1000, () => 0.5), 1100);
    assert.equal(computeRetryDelayMs(2500, () => 1), 3000);
    assert.deepEqual(DEFAULT_RETRY_DELAYS_MS, [1000, 2500]);
  });

  it("retries same model twice with jittered backoff before falling back on step 1", async () => {
    const logs: string[] = [];
    const delays: number[] = [];
    let primaryCalls = 0;

    const primary = makeFakeModel("model-a", async () => {
      primaryCalls += 1;
      throw Object.assign(new Error("503 overloaded"), { statusCode: 503 });
    });
    const fallback = makeFakeModel("model-b", async () => ({
      stream: makeStream([{ type: "text-delta", delta: "Hello from B" }]),
    }));

    const wrapped = createTurnFallbackModel({
      models: [primary, fallback],
      retryDelaysMs: [1000, 2500],
      retryBudgetMs: 40_000,
      random: () => 0.5,
      now: () => 1000,
      sleep: async (ms) => {
        delays.push(ms);
      },
      logger: {
        info: (m) => logs.push(m),
        warn: (m) => logs.push(m),
      },
    });

    const result = await wrapped.doStream({ prompt: [] } as unknown as FallbackCallOptions);
    const chunks = await drainStream(result.stream);

    assert.equal(primaryCalls, 3); // 1 initial + 2 retries
    assert.deepEqual(delays, [1100, 2750]);
    assert.equal(wrapped.modelId, "model-b");
    assert.deepEqual(chunks, [{ type: "text-delta", delta: "Hello from B" }]);
    assert.ok(logs.some((l) => l.includes("retry attempt=2") && l.includes("status=503")));
    assert.ok(logs.some((l) => l.includes("retry attempt=3") && l.includes("status=503")));
    assert.ok(logs.some((l) => l.includes("fallback from=model-a to=model-b")));
  });

  it("throws when all models fail after exhausting same-model retries", async () => {
    let primaryCalls = 0;
    let fallbackCalls = 0;

    const m1 = makeFakeModel("model-a", async () => {
      primaryCalls += 1;
      throw Object.assign(new Error("Service unavailable"), { statusCode: 503 });
    });
    const m2 = makeFakeModel("model-b", async () => {
      fallbackCalls += 1;
      throw Object.assign(new Error("Internal error"), { statusCode: 500 });
    });

    const wrapped = createTurnFallbackModel({
      models: [m1, m2],
      retryDelaysMs: [0, 0],
      sleep: async () => undefined,
      logger: { info: () => undefined, warn: () => undefined },
    });

    await assert.rejects(
      async () => await wrapped.doStream({ prompt: [] } as unknown as FallbackCallOptions),
      /Internal error/i,
    );
    assert.equal(primaryCalls, 3);
    assert.equal(fallbackCalls, 3);
  });

  it("does not retry or switch models mid-reply once output has been sent", async () => {
    let primaryCalls = 0;
    let fallbackCalls = 0;

    const primary = makeFakeModel("model-a", async () => {
      primaryCalls += 1;
      return {
        stream: makeStream([
          { type: "text-delta", delta: "Partial reply..." },
          { type: "error", error: Object.assign(new Error("503 mid stream"), { statusCode: 503 }) },
        ]),
      };
    });
    const fallback = makeFakeModel("model-b", async () => {
      fallbackCalls += 1;
      return { stream: makeStream([{ type: "text-delta", delta: "Should not run" }]) };
    });

    const wrapped = createTurnFallbackModel({
      models: [primary, fallback],
      retryDelaysMs: [0, 0],
      sleep: async () => undefined,
      logger: { info: () => undefined, warn: () => undefined },
    });

    const result = await wrapped.doStream({ prompt: [] } as unknown as FallbackCallOptions);
    const chunks = await drainStream(result.stream);

    assert.equal(primaryCalls, 1);
    assert.equal(fallbackCalls, 0);
    assert.equal(chunks.length, 2);
    assert.equal((chunks[0] as { type: string }).type, "text-delta");
    assert.equal((chunks[1] as { type: string }).type, "error");
  });

  it("retries same model on step 2 (e.g. 500/503) without switching to fallback model", async () => {
    let primaryCalls = 0;
    let fallbackCalls = 0;

    const primary = makeFakeModel("model-a", async (_opts, callNum) => {
      primaryCalls += 1;
      if (callNum === 1) {
        return {
          stream: makeStream([{ type: "tool-call", toolName: "search_restaurants" }]),
        };
      }
      if (callNum === 2) {
        throw Object.assign(new Error("500 on step 2"), { statusCode: 500 });
      }
      return {
        stream: makeStream([{ type: "text-delta", delta: "Recovered on step 2" }]),
      };
    });
    const fallback = makeFakeModel("model-b", async () => {
      fallbackCalls += 1;
      return {
        stream: makeStream([{ type: "text-delta", delta: "Wrong model" }]),
      };
    });

    const wrapped = createTurnFallbackModel({
      models: [primary, fallback],
      retryDelaysMs: [0, 0],
      sleep: async () => undefined,
      logger: { info: () => undefined, warn: () => undefined },
    });

    // Step 1 succeeds on model-a (emits tool call)
    const step1 = await wrapped.doStream({ prompt: [] } as unknown as FallbackCallOptions);
    await drainStream(step1.stream);
    assert.equal(wrapped.modelId, "model-a");

    // Step 2 fails once with 500, retries model-a, succeeds, and never touches model-b
    const step2 = await wrapped.doStream({ prompt: [] } as unknown as FallbackCallOptions);
    const chunks = await drainStream(step2.stream);
    assert.deepEqual(chunks, [{ type: "text-delta", delta: "Recovered on step 2" }]);
    assert.equal(primaryCalls, 3);
    assert.equal(fallbackCalls, 0);
  });

  it("stops retrying immediately when the turn retry budget is exhausted", async () => {
    const logs: string[] = [];
    let currentMs = 0;
    let primaryCalls = 0;
    let fallbackCalls = 0;

    const primary = makeFakeModel("model-a", async () => {
      primaryCalls += 1;
      currentMs += 1500;
      throw Object.assign(new Error("503 overloaded"), { statusCode: 503 });
    });
    const fallback = makeFakeModel("model-b", async () => {
      fallbackCalls += 1;
      return { stream: makeStream([{ type: "text-delta", delta: "Should not run" }]) };
    });

    const wrapped = createTurnFallbackModel({
      models: [primary, fallback],
      retryDelaysMs: [1000, 2500],
      retryBudgetMs: 2000,
      now: () => currentMs,
      sleep: async (ms) => {
        currentMs += ms;
      },
      logger: {
        info: (m) => logs.push(m),
        warn: (m) => logs.push(m),
      },
    });

    await assert.rejects(
      async () => await wrapped.doStream({ prompt: [] } as unknown as FallbackCallOptions),
      /503 overloaded/,
    );
    assert.equal(primaryCalls, 1);
    assert.equal(fallbackCalls, 0);
    assert.ok(logs.some((l) => l.includes("retry-budget-exhausted")));
  });

  it("returns minimal thinking config only when supported", () => {
    assert.deepEqual(getMinimalThinkingConfig("gemini-2.5-flash"), {
      thinkingBudget: 0,
    });
    assert.equal(getMinimalThinkingConfig("gemini-2.0-flash"), null);
  });
});
