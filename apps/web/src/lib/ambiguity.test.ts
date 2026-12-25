import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AMBIGUOUS_REPLY_ENGLISH,
  AMBIGUOUS_REPLY_HINGLISH,
  buildAmbiguousReply,
  isAlreadyAskedAmbiguity,
  isAmbiguousRequest,
} from "./ambiguity";
import { handleChatRequest } from "./chat-handler";
import { buildGenieSystemPrompt } from "./chat-prompt";
import type { GateMessageLike } from "./confirmation-gate";
import type { InstalledLanguageModel } from "./model-fallback";

function countQuestionMarks(text: string): number {
  return (text.match(/\?/g) ?? []).length;
}

function makeFakeModelReturningText(text: string): InstalledLanguageModel {
  return {
    specificationVersion: "v3",
    provider: "google",
    modelId: "fake-model",
    supportedUrls: {},
    doGenerate: async () => {
      throw new Error("doGenerate not used");
    },
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: "text-start", id: "txt-1" });
          controller.enqueue({ type: "text-delta", id: "txt-1", delta: text });
          controller.enqueue({ type: "text-end", id: "txt-1" });
          controller.enqueue({
            type: "finish",
            finishReason: { unified: "stop", raw: undefined },
            usage: {
              inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 5, text: 5, reasoning: 0 },
            },
          });
          controller.close();
        },
      }),
    }),
  } as unknown as InstalledLanguageModel;
}

describe("isAmbiguousRequest", () => {
  it("flags vague requests with no concrete signal as ambiguous", () => {
    const ambiguous = [
      "something nice",
      "something good",
      "something tasty",
      "something yummy",
      "anything",
      "surprise me",
      "whatever",
      "I'm hungry",
      "im hungry",
      "i am hungry",
      "just food",
      "recommend something",
      "something nice from anywhere",
      "kuch acha",
      "bhook lagi",
    ];

    for (const msg of ambiguous) {
      assert.equal(
        isAmbiguousRequest(msg),
        true,
        `Expected ambiguous=true for: "${msg}"`,
      );
    }
  });

  it("does not flag messages with concrete signals or bare 'hungry'", () => {
    const concrete = [
      "order something spicy under 300",
      "a dessert under 150",
      "make it two",
      "yes",
      "restaurants near me",
      "a light jain lunch",
      "I'm hungry and want biryani",
      "something sweet",
      "hungry",
      "show my cart",
      "anything under 200",
    ];

    for (const msg of concrete) {
      assert.equal(
        isAmbiguousRequest(msg),
        false,
        `Expected ambiguous=false for: "${msg}"`,
      );
    }
  });

  it("uses exactly one '?' in both English and Hinglish replies", () => {
    const en = buildAmbiguousReply("english");
    const hi = buildAmbiguousReply("hinglish");
    assert.equal(en, AMBIGUOUS_REPLY_ENGLISH);
    assert.equal(hi, AMBIGUOUS_REPLY_HINGLISH);
    assert.equal(countQuestionMarks(en), 1);
    assert.equal(countQuestionMarks(hi), 1);
  });

  it("does not ask the ambiguity question twice in a row", () => {
    const history: GateMessageLike[] = [
      { role: "user", parts: [{ type: "text", text: "something nice" }] },
      { role: "assistant", parts: [{ type: "text", text: AMBIGUOUS_REPLY_ENGLISH }] },
    ];
    assert.equal(isAlreadyAskedAmbiguity(history), true);
    assert.equal(isAmbiguousRequest("anything", history), false);

    const prompt = buildGenieSystemPrompt("english", new Date("2026-12-25T13:00:00+05:30"), "Mumbai", {
      alreadyAskedAmbiguity: true,
    });
    assert.match(prompt, /already asked a clarifying question/i);
    assert.match(prompt, /popular options/i);
  });
});

describe("handleChatRequest ambiguity short-circuit", () => {
  it("skips MCP and model calls on ambiguous English input and returns zero usage metadata", async () => {
    let mcpCalled = false;
    let modelCalled = false;

    const req = new Request("http://localhost:3000/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        cookie: "twiggy_session=tok_test",
      },
      body: JSON.stringify({
        messages: [{ role: "user", parts: [{ type: "text", text: "something nice" }] }],
      }),
    });

    const res = await handleChatRequest(req, {
      backendUrl: "http://127.0.0.1:4000",
      geminiModel: "test-model",
      geminiApiKey: "fake-key",
      createMcpClient: async () => {
        mcpCalled = true;
        throw new Error("MCP should not be called");
      },
      createModels: () => {
        modelCalled = true;
        return [makeFakeModelReturningText("Should not run")];
      },
    });

    assert.equal(res.status, 200);
    const body = await res.text();
    assert.equal(mcpCalled, false);
    assert.equal(modelCalled, false);
    assert.ok(body.includes(AMBIGUOUS_REPLY_ENGLISH));
    assert.match(body, /"modelSteps":0/);
    assert.match(body, /"totalTokens":0/);
  });

  it("replies in Hinglish when the last two user messages are Hinglish", async () => {
    let mcpCalled = false;
    let modelCalled = false;

    const req = new Request("http://localhost:3000/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        cookie: "twiggy_session=tok_test",
      },
      body: JSON.stringify({
        messages: [
          { role: "user", parts: [{ type: "text", text: "mujhe kuch chahiye" }] },
          { role: "assistant", parts: [{ type: "text", text: "Sure, what would you like?" }] },
          { role: "user", parts: [{ type: "text", text: "bhai kuch acha batao" }] },
        ],
      }),
    });

    const res = await handleChatRequest(req, {
      backendUrl: "http://127.0.0.1:4000",
      geminiModel: "test-model",
      geminiApiKey: "fake-key",
      createMcpClient: async () => {
        mcpCalled = true;
        throw new Error("MCP should not be called");
      },
      createModels: () => {
        modelCalled = true;
        return [makeFakeModelReturningText("Should not run")];
      },
    });

    assert.equal(res.status, 200);
    const body = await res.text();
    assert.equal(mcpCalled, false);
    assert.equal(modelCalled, false);
    assert.ok(body.includes(AMBIGUOUS_REPLY_HINGLISH));
  });

  it("lets the normal flow run when the previous assistant turn already asked the ambiguity question", async () => {
    let mcpCalled = false;
    let modelCalled = false;

    const req = new Request("http://localhost:3000/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        cookie: "twiggy_session=tok_test",
      },
      body: JSON.stringify({
        messages: [
          { role: "user", parts: [{ type: "text", text: "something nice" }] },
          { role: "assistant", parts: [{ type: "text", text: AMBIGUOUS_REPLY_ENGLISH }] },
          { role: "user", parts: [{ type: "text", text: "anything" }] },
        ],
      }),
    });

    const res = await handleChatRequest(req, {
      backendUrl: "http://127.0.0.1:4000",
      geminiModel: "test-model",
      geminiApiKey: "fake-key",
      createMcpClient: async () => {
        mcpCalled = true;
        return {
          tools: async () => ({}),
          close: async () => undefined,
        };
      },
      createModels: () => {
        modelCalled = true;
        return [makeFakeModelReturningText("Here are popular options!")];
      },
    });

    assert.equal(res.status, 200);
    const body = await res.text();
    assert.equal(mcpCalled, true);
    assert.equal(modelCalled, true);
    assert.ok(body.includes("Here are popular options!"));
  });
});
