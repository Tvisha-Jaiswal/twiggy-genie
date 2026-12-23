import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  clearAllChatHistory,
  clearChatHistory,
  getChatStorageKey,
  loadChatHistory,
  MAX_STORED_MESSAGES,
  saveChatHistory,
  type StorageLike,
} from "./chat-storage";
import { checkPlaceOrderGate, CONFIRM_FIRST_MESSAGE } from "./confirmation-gate";

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

function makeMsg(id: string, role: "user" | "assistant", text: string) {
  return { id, role, parts: [{ type: "text", text }] };
}

describe("chat-storage persistence and restored confirmation gate", () => {
  it("scopes keys per user, caps at 40 messages, and clears on logout", () => {
    const storage = createMemoryStorage();
    const keyA = getChatStorageKey("user_A");
    const keyB = getChatStorageKey("user_B");
    assert.notEqual(keyA, keyB);

    const many = Array.from({ length: 55 }, (_, i) =>
      makeMsg(`m${i + 1}`, i % 2 === 0 ? "user" : "assistant", `Message ${i + 1}`),
    );
    assert.equal(saveChatHistory(keyA, many, storage), true);
    saveChatHistory(keyB, [makeMsg("b1", "user", "hi")], storage);

    const restoredA = loadChatHistory<{ id: string }>(keyA, storage);
    assert.equal(restoredA.length, MAX_STORED_MESSAGES);
    assert.equal(restoredA[0].id, "m16");
    assert.equal(restoredA[39].id, "m55");

    clearChatHistory(keyA, storage);
    assert.deepEqual(loadChatHistory(keyA, storage), []);
    assert.equal(loadChatHistory(keyB, storage).length, 1);

    clearAllChatHistory(storage);
    assert.deepEqual(loadChatHistory(keyB, storage), []);
  });

  it("handles invalid JSON, oversized payloads, and failing storage without crashing", () => {
    const storage = createMemoryStorage();
    const key = getChatStorageKey("user_err");

    // Invalid JSON
    storage.setItem(key, "{not valid json");
    assert.deepEqual(loadChatHistory(key, storage), []);

    // Wrong shape
    storage.setItem(key, JSON.stringify({ hello: "world" }));
    assert.deepEqual(loadChatHistory(key, storage), []);

    // Too large
    const huge = [makeMsg("big", "user", "x".repeat(600_000))];
    assert.equal(saveChatHistory(key, huge, storage), false);

    // Throwing storage
    const broken: StorageLike = {
      getItem() {
        throw new Error("SecurityError");
      },
      setItem() {
        throw new Error("QuotaExceededError");
      },
      removeItem() {
        throw new Error("SecurityError");
      },
    };
    assert.deepEqual(loadChatHistory(key, broken), []);
    assert.equal(saveChatHistory(key, [makeMsg("1", "user", "hi")], broken), false);
    assert.doesNotThrow(() => clearChatHistory(key, broken));
  });

  it("restored conversation with old preview + yes blocks mismatched confirmation_id", () => {
    const storage = createMemoryStorage();
    const key = getChatStorageKey("user_gate");

    const conversation = [
      {
        id: "m1",
        role: "assistant",
        parts: [
          {
            type: "tool-preview_order",
            state: "output-available",
            output: { confirmation_id: "old_conf_1", grand_total: 300 },
          },
          { type: "text", text: "Old preview total ₹300." },
        ],
      },
      { id: "m2", role: "user", parts: [{ type: "text", text: "add one more" }] },
      {
        id: "m3",
        role: "assistant",
        parts: [
          {
            type: "tool-preview_order",
            state: "output-available",
            output: { confirmation_id: "latest_conf_2", grand_total: 600 },
          },
          { type: "text", text: "Updated preview total ₹600. Confirm?" },
        ],
      },
      { id: "m4", role: "user", parts: [{ type: "text", text: "yes" }] },
    ];

    saveChatHistory(key, conversation, storage);
    const restored = loadChatHistory<{
      role: string;
      parts: Array<Record<string, unknown>>;
    }>(key, storage);

    // Old preview ID must be rejected
    assert.deepEqual(
      checkPlaceOrderGate({
        messages: restored,
        args: { confirmation_id: "old_conf_1" },
      }),
      {
        allowed: false,
        code: "CONFIRMATION_REQUIRED",
        message: CONFIRM_FIRST_MESSAGE,
      },
    );

    // Latest preview ID is allowed
    assert.deepEqual(
      checkPlaceOrderGate({
        messages: restored,
        args: { confirmation_id: "latest_conf_2" },
      }),
      { allowed: true },
    );
  });
});
