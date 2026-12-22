import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createTurnFallbackModel,
  getMinimalThinkingConfig,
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

describe("model fallback wrapper", () => {
  it("parses GEMINI_FALLBACK_MODELS cleanly without duplicating primary", () => {
    assert.deepEqual(
      parseFallbackModels("gemini-primary", " gemini-fallback-1 , gemini-primary, gemini-fallback-2 , "),
      ["gemini-primary", "gemini-fallback-1", "gemini-fallback-2"],
    );
    assert.deepEqual(parseFallbackModels("gemini-primary", undefined), ["gemini-primary"]);
  });

  it("falls back to next model on 429/503/quota before output and logs model names", async () => {
    const logs: string[] = [];
    const primary = makeFakeModel("model-a", async () => {
      throw Object.assign(new Error("429 RESOURCE_EXHAUSTED quota exceeded"), {
        statusCode: 429,
      });
    });
    const fallback = makeFakeModel("model-b", async () => ({
      stream: makeStream([{ type: "text-delta", delta: "Hello from B" }]),
    }));

    const wrapped = createTurnFallbackModel({
      models: [primary, fallback],
      logger: {
        info: (m) => logs.push(m),
        warn: (m) => logs.push(m),
      },
    });

    const result = await wrapped.doStream({ prompt: [] } as unknown as FallbackCallOptions);
    const chunks = await drainStream(result.stream);

    assert.equal(wrapped.modelId, "model-b");
    assert.deepEqual(chunks, [{ type: "text-delta", delta: "Hello from B" }]);
    assert.ok(logs.some((l) => l.includes("model-a") && l.includes("429")));
    assert.ok(logs.some((l) => l.includes("model-b") && l.includes("status=ok")));
  });

  it("throws when all models fail", async () => {
    const m1 = makeFakeModel("model-a", async () => {
      throw Object.assign(new Error("Service unavailable"), { statusCode: 503 });
    });
    const m2 = makeFakeModel("model-b", async () => {
      throw Object.assign(new Error("Rate limit exceeded"), { statusCode: 429 });
    });

    const wrapped = createTurnFallbackModel({
      models: [m1, m2],
      logger: { info: () => undefined, warn: () => undefined },
    });

    await assert.rejects(
      async () => await wrapped.doStream({ prompt: [] } as unknown as FallbackCallOptions),
      /Rate limit/i,
    );
  });

  it("does not switch models mid-reply once output has been sent", async () => {
    let fallbackCalls = 0;
    const primary = makeFakeModel("model-a", async () => ({
      stream: makeStream([
        { type: "text-delta", delta: "Partial reply..." },
        { type: "error", error: Object.assign(new Error("429 mid stream"), { statusCode: 429 }) },
      ]),
    }));
    const fallback = makeFakeModel("model-b", async () => {
      fallbackCalls += 1;
      return { stream: makeStream([{ type: "text-delta", delta: "Should not run" }]) };
    });

    const wrapped = createTurnFallbackModel({
      models: [primary, fallback],
      logger: { info: () => undefined, warn: () => undefined },
    });

    const result = await wrapped.doStream({ prompt: [] } as unknown as FallbackCallOptions);
    const chunks = await drainStream(result.stream);

    assert.equal(fallbackCalls, 0);
    assert.equal(chunks.length, 2);
    assert.equal((chunks[0] as { type: string }).type, "text-delta");
    assert.equal((chunks[1] as { type: string }).type, "error");
  });

  it("locks the turn to the first successful model so later tool steps never switch or rerun tools", async () => {
    let primaryCalls = 0;
    let fallbackCalls = 0;

    const primary = makeFakeModel("model-a", async (_opts, callNum) => {
      primaryCalls += 1;
      if (callNum === 1) {
        return {
          stream: makeStream([{ type: "tool-call", toolName: "search_restaurants" }]),
        };
      }
      throw Object.assign(new Error("503 on step 2"), { statusCode: 503 });
    });
    const fallback = makeFakeModel("model-b", async () => {
      fallbackCalls += 1;
      return {
        stream: makeStream([{ type: "text-delta", delta: "Wrong model" }]),
      };
    });

    const wrapped = createTurnFallbackModel({
      models: [primary, fallback],
      logger: { info: () => undefined, warn: () => undefined },
    });

    // Step 1 succeeds on model-a (emits tool call)
    const step1 = await wrapped.doStream({ prompt: [] } as unknown as FallbackCallOptions);
    await drainStream(step1.stream);
    assert.equal(wrapped.modelId, "model-a");

    // Step 2 fails on model-a -> does NOT switch to model-b (preserves Gemini thought signature consistency)
    await assert.rejects(
      async () => await wrapped.doStream({ prompt: [] } as unknown as FallbackCallOptions),
      /503 on step 2/,
    );
    assert.equal(primaryCalls, 2);
    assert.equal(fallbackCalls, 0);
  });

  it("returns minimal thinking config only when supported", () => {
    assert.deepEqual(getMinimalThinkingConfig("gemini-2.5-flash"), {
      thinkingBudget: 0,
    });
    assert.equal(getMinimalThinkingConfig("gemini-2.0-flash"), null);
  });
});
