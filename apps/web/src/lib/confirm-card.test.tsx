import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  getConfirmationCardStatus,
  OrderConfirmCard,
} from "@/components/OrderConfirmCard";
import {
  loadChatHistory,
  saveChatHistory,
  type StorageLike,
} from "./chat-storage";
import {
  checkPlaceOrderGate,
  CONFIRM_CARD_REQUIRED_MESSAGE,
  extractPreviewSummaryFromOutput,
  type GateMessageLike,
} from "./confirmation-gate";

function makeMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
    key: (i) => Array.from(map.keys())[i] ?? null,
    get length() {
      return map.size;
    },
  };
}

function makePreviewOutput(overrides: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    confirmation_id: "conf_hv_1",
    expires_at: new Date(now + 4 * 60_000).toISOString(), // 4 minutes left (< 5 min old)
    grand_total: 2450,
    restaurant_count: 2,
    delivery_address: "12 MG Road, Mumbai",
    restaurants: [
      { restaurant: { name: "Spice Hub" }, eta_minutes: 30 },
      { restaurant: { name: "Sweet Treats" }, eta_minutes: 25 },
    ],
    requires_high_value_confirmation: true,
    unverified_allergens: ["sesame"],
    requires_allergen_acknowledgement: true,
    ...overrides,
  };
}

describe("structured high-value & allergen confirmation gate + card", () => {
  it("blocks typed 'yes' for high-value and unverified-allergen orders with deterministic card message", () => {
    const messages: GateMessageLike[] = [
      {
        role: "assistant",
        parts: [
          { type: "text", text: "Total is ₹2,450 (above ₹2,000) with unverified sesame." },
          {
            type: "tool-preview_order",
            toolName: "preview_order",
            output: makePreviewOutput(),
          },
        ],
      },
      { role: "user", parts: [{ type: "text", text: "yes" }] },
    ];

    const res = checkPlaceOrderGate({
      messages,
      args: {
        confirmation_id: "conf_hv_1",
        confirm_high_value: true,
        acknowledge_unverified_allergens: true,
      },
    });
    assert.deepEqual(res, {
      allowed: false,
      code: "CONFIRMATION_REQUIRED",
      message: CONFIRM_CARD_REQUIRED_MESSAGE,
    });
  });

  it("allows structured confirm_flags action with matching id and all required flags", () => {
    const messages: GateMessageLike[] = [
      {
        role: "assistant",
        parts: [
          {
            type: "tool-preview_order",
            toolName: "preview_order",
            output: makePreviewOutput(),
          },
        ],
      },
      {
        role: "user",
        metadata: {
          action: "confirm_flags",
          confirmation_id: "conf_hv_1",
          flags: ["high_value", "unverified_allergens"],
        },
        parts: [{ type: "text", text: "Proceed with order" }],
      },
    ];

    assert.deepEqual(
      checkPlaceOrderGate({
        messages,
        args: {
          confirmation_id: "conf_hv_1",
          confirm_high_value: true,
          acknowledge_unverified_allergens: true,
        },
      }),
      { allowed: true },
    );
  });

  it("blocks structured action with a different confirmation_id, missing flag, or Cancel message", () => {
    const previewMsg: GateMessageLike = {
      role: "assistant",
      parts: [
        {
          type: "tool-preview_order",
          toolName: "preview_order",
          output: makePreviewOutput({ confirmation_id: "conf_latest" }),
        },
      ],
    };

    // Different confirmation_id than latest preview
    assert.equal(
      checkPlaceOrderGate({
        messages: [
          previewMsg,
          {
            role: "user",
            metadata: {
              action: "confirm_flags",
              confirmation_id: "conf_older",
              flags: ["high_value", "unverified_allergens"],
            },
            parts: [{ type: "text", text: "Proceed with order" }],
          },
        ],
        args: {
          confirmation_id: "conf_latest",
          confirm_high_value: true,
          acknowledge_unverified_allergens: true,
        },
      }).allowed,
      false,
    );

    // Missing required allergen flag
    assert.equal(
      checkPlaceOrderGate({
        messages: [
          previewMsg,
          {
            role: "user",
            metadata: {
              action: "confirm_flags",
              confirmation_id: "conf_latest",
              flags: ["high_value"],
            },
            parts: [{ type: "text", text: "Proceed with order" }],
          },
        ],
        args: {
          confirmation_id: "conf_latest",
          confirm_high_value: true,
          acknowledge_unverified_allergens: true,
        },
      }).allowed,
      false,
    );

    // Cancelled by user
    assert.equal(
      checkPlaceOrderGate({
        messages: [
          previewMsg,
          { role: "user", parts: [{ type: "text", text: "Cancel this order" }] },
        ],
        args: {
          confirmation_id: "conf_latest",
          confirm_high_value: true,
          acknowledge_unverified_allergens: true,
        },
      }).allowed,
      false,
    );
  });

  it("prevents assistant/model messages from spoofing structured confirm_flags metadata", () => {
    const messages: GateMessageLike[] = [
      {
        role: "assistant",
        metadata: {
          action: "confirm_flags",
          confirmation_id: "conf_hv_1",
          flags: ["high_value", "unverified_allergens"],
        },
        parts: [
          {
            type: "tool-preview_order",
            toolName: "preview_order",
            output: makePreviewOutput(),
          },
        ],
      },
      { role: "user", parts: [{ type: "text", text: "yes" }] },
    ];

    assert.equal(
      checkPlaceOrderGate({
        messages,
        args: {
          confirmation_id: "conf_hv_1",
          confirm_high_value: true,
          acknowledge_unverified_allergens: true,
        },
      }).allowed,
      false,
    );
  });

  it("still allows normal unflagged orders with a typed explicit yes", () => {
    const messages: GateMessageLike[] = [
      {
        role: "assistant",
        parts: [
          {
            type: "tool-preview_order",
            toolName: "preview_order",
            output: makePreviewOutput({
              confirmation_id: "conf_normal",
              grand_total: 450,
              requires_high_value_confirmation: false,
              unverified_allergens: [],
              requires_allergen_acknowledgement: false,
            }),
          },
        ],
      },
      { role: "user", parts: [{ type: "text", text: "yes" }] },
    ];

    assert.deepEqual(
      checkPlaceOrderGate({
        messages,
        args: { confirmation_id: "conf_normal" },
      }),
      { allowed: true },
    );
  });

  it("preserves metadata and allows Proceed after restoring an active preview (<5 min old) from localStorage", () => {
    const storage = makeMemoryStorage();
    const key = "twiggy_chat_history:u1";
    const now = Date.now();
    const activePreview = makePreviewOutput({
      confirmation_id: "conf_restored",
      expires_at: new Date(now + 3 * 60_000).toISOString(),
    });

    const saved = [
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool-preview_order",
            toolName: "preview_order",
            output: activePreview,
          },
        ],
      },
    ];
    assert.equal(saveChatHistory(key, saved, storage), true);

    const restored = loadChatHistory<GateMessageLike>(key, storage);
    const previewSummary = extractPreviewSummaryFromOutput(activePreview)!;
    assert.equal(
      getConfirmationCardStatus({
        preview: previewSummary,
        isLatestPreview: true,
        wasCancelled: false,
        wasConfirmedOrPlaced: false,
        nowMs: now,
      }),
      "active",
    );

    const withProceed = [
      ...restored,
      {
        id: "u2",
        role: "user",
        metadata: {
          action: "confirm_flags",
          confirmation_id: "conf_restored",
          flags: ["high_value", "unverified_allergens"],
        },
        parts: [{ type: "text", text: "Proceed with order" }],
      },
    ];

    // Also verify metadata survives a second save/restore round-trip
    assert.equal(saveChatHistory(key, withProceed, storage), true);
    const reloaded = loadChatHistory<GateMessageLike>(key, storage);

    assert.deepEqual(
      checkPlaceOrderGate({
        messages: reloaded,
        args: {
          confirmation_id: "conf_restored",
          confirm_high_value: true,
          acknowledge_unverified_allergens: true,
        },
        nowMs: now,
      }),
      { allowed: true },
    );
  });

  it("renders OrderConfirmCard active when valid and Expired when old or superseded", () => {
    const now = Date.now();
    const preview = extractPreviewSummaryFromOutput(
      makePreviewOutput({ expires_at: new Date(now + 60_000).toISOString() }),
    )!;

    const activeHtml = renderToStaticMarkup(
      <OrderConfirmCard
        preview={preview}
        status="active"
        onCancel={() => undefined}
        onProceed={() => undefined}
      />,
    );
    assert.match(activeHtml, /₹2450/);
    assert.match(activeHtml, /sesame/);
    assert.match(activeHtml, /Proceed with order/);
    assert.match(activeHtml, />Cancel</);

    // Expired by time (> 5 minutes)
    const expiredStatus = getConfirmationCardStatus({
      preview,
      isLatestPreview: true,
      wasCancelled: false,
      wasConfirmedOrPlaced: false,
      nowMs: now + 6 * 60_000,
    });
    assert.equal(expiredStatus, "expired");

    // Expired because superseded by a newer preview
    const supersededStatus = getConfirmationCardStatus({
      preview,
      isLatestPreview: false,
      wasCancelled: false,
      wasConfirmedOrPlaced: false,
      nowMs: now,
    });
    assert.equal(supersededStatus, "expired");

    const expiredHtml = renderToStaticMarkup(
      <OrderConfirmCard
        preview={preview}
        status={expiredStatus}
        onCancel={() => undefined}
        onProceed={() => undefined}
      />,
    );
    assert.match(expiredHtml, /Expired/);
    assert.doesNotMatch(expiredHtml, /<button/);
    assert.doesNotMatch(expiredHtml, /Proceed with order/);
  });
});
