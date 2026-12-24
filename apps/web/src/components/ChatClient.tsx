"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, getToolName, isToolUIPart, type UIMessage } from "ai";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  clearChatHistory,
  getChatStorageKey,
  loadChatHistory,
  saveChatHistory,
} from "@/lib/chat-storage";
import {
  extractPreviewSummaryFromOutput,
  parseConfirmFlagsMetadata,
  type ConfirmationFlag,
  type PreviewSummary,
} from "@/lib/confirmation-gate";
import {
  selectDishGridsForTurn,
  type AssistantToolOutputItem,
} from "@/lib/dish-card-filter";
import { toFriendlyMessage } from "@/lib/friendly-messages";
import { detectRequestedDietFromText } from "@/lib/present-dishes";
import type { ActivityItemInput } from "@/lib/tool-dedup";
import { useCart } from "./CartContext";
import { DishCardGrid, type DisplayDish } from "./DishCardGrid";
import {
  getConfirmationCardStatus,
  OrderConfirmCard,
} from "./OrderConfirmCard";
import { SafeMarkdown } from "./SafeMarkdown";
import { ToolActivityLine } from "./ToolActivityLine";
import { WakingUpNotice } from "./WakingUpNotice";

const CART_CHANGING_TOOLS = new Set(["add_to_cart", "place_order", "cancel_order"]);
const CART_REFRESH_TOOLS = new Set(["add_to_cart", "place_order"]);

function getFriendlyToolInfo(
  toolName: string,
  state: string,
  output: unknown,
): { badge: "running" | "done" | "blocked"; label: string; summary: string } {
  const friendlyNames: Record<string, string> = {
    search_restaurants: "Searched dishes",
    get_menu: "Checked menu",
    present_dishes: "Picked dishes",
    add_to_cart: "Updated cart",
    view_cart: "Checked cart",
    preview_order: "Prepared your bill",
    place_order: "Placed order",
    track_order: "Tracked order",
    cancel_order: "Cancelled order",
  };

  const baseLabel = friendlyNames[toolName] ?? toolName;

  if (state === "input-streaming" || state === "input-available") {
    return { badge: "running", label: baseLabel, summary: `${baseLabel}...` };
  }

  if (state === "output-error") {
    return {
      badge: "blocked",
      label: baseLabel,
      summary: "Blocked: could not finish this step",
    };
  }

  if (typeof output === "object" && output !== null) {
    const record = output as Record<string, unknown>;
    if (typeof record.error === "object" && record.error !== null) {
      const err = record.error as Record<string, unknown>;
      const reason =
        typeof err.message === "string"
          ? err.message
          : typeof err.code === "string"
            ? err.code
            : "action blocked";
      return {
        badge: "blocked",
        label: baseLabel,
        summary: `Blocked: ${reason}`,
      };
    }

    if (toolName === "present_dishes") {
      if (record.already_presented === true) {
        return {
          badge: "done",
          label: baseLabel,
          summary: `${baseLabel} (already shown)`,
        };
      }
      const count = typeof record.count === "number" ? record.count : 0;
      return {
        badge: "done",
        label: baseLabel,
        summary: `${baseLabel} (${count} shown)`,
      };
    }

    if (toolName === "search_restaurants") {
      if (record.search_limit_reached === true) {
        return {
          badge: "done",
          label: baseLabel,
          summary: `${baseLabel} (search limit reached)`,
        };
      }
      if (record.no_match === true) {
        return {
          badge: "done",
          label: baseLabel,
          summary: `${baseLabel} (no direct match)`,
        };
      }
      if (record.intent_mapped === true) {
        const count = typeof record.count === "number" ? record.count : 0;
        const label =
          typeof record.intent_label === "string" ? record.intent_label : "related";
        return {
          badge: "done",
          label: baseLabel,
          summary: `${baseLabel} (${count} ${label} options)`,
        };
      }
      const count = typeof record.count === "number" ? record.count : 0;
      const warn = typeof record.warning === "string" ? ", allergy warning" : "";
      const relaxed = record.relaxed_price === true ? ", over limit" : "";
      return {
        badge: "done",
        label: baseLabel,
        summary: `${baseLabel} (${count} found${relaxed}${warn})`,
      };
    }

    if (toolName === "get_menu") {
      const rest = record.restaurant as { name?: string } | undefined;
      const dishes = Array.isArray(record.dishes) ? record.dishes.length : 0;
      return {
        badge: "done",
        label: baseLabel,
        summary: `Checked menu (${rest?.name ?? "Restaurant"}, ${dishes} dishes)`,
      };
    }

    if (toolName === "add_to_cart") {
      const count = typeof record.restaurant_count === "number" ? record.restaurant_count : 0;
      const total = typeof record.grand_total === "number" ? record.grand_total : 0;
      return {
        badge: "done",
        label: count === 0 ? "Removed from cart" : "Added to cart",
        summary: count === 0 ? "Cart cleared" : `Added to cart (₹${total})`,
      };
    }

    if (toolName === "view_cart") {
      const count = typeof record.restaurant_count === "number" ? record.restaurant_count : 0;
      const total = typeof record.grand_total === "number" ? record.grand_total : 0;
      return {
        badge: "done",
        label: baseLabel,
        summary: count === 0 ? "Checked cart (empty)" : `Checked cart (₹${total})`,
      };
    }

    if (toolName === "preview_order") {
      const count = typeof record.restaurant_count === "number" ? record.restaurant_count : 0;
      const total = typeof record.grand_total === "number" ? record.grand_total : 0;
      const flags: string[] = [];
      if (record.requires_high_value_confirmation) flags.push("above ₹2,000");
      if (record.requires_allergen_acknowledgement) flags.push("unverified allergen");
      return {
        badge: "done",
        label: baseLabel,
        summary: `Prepared your bill (${count} rest., ₹${total}${flags.length ? `, ${flags.join(", ")}` : ""})`,
      };
    }

    if (toolName === "place_order") {
      const orders = Array.isArray(record.orders) ? record.orders.length : 0;
      const total = typeof record.grand_total === "number" ? record.grand_total : 0;
      return {
        badge: "done",
        label: "Order placed",
        summary: `Order placed (${orders} order(s), ₹${total})`,
      };
    }

    if (toolName === "track_order") {
      const orders = Array.isArray(record.orders)
        ? (record.orders as Array<{ status?: string }>)
        : [];
      const statuses = orders.map((o) => o.status ?? "UNKNOWN").join(", ");
      return {
        badge: "done",
        label: baseLabel,
        summary: `Tracked order (${statuses || orders.length})`,
      };
    }

    if (toolName === "cancel_order") {
      const restName =
        typeof record.restaurant_name === "string" ? record.restaurant_name : "Order";
      return {
        badge: "done",
        label: baseLabel,
        summary: `Cancelled order (${restName})`,
      };
    }
  }

  return { badge: "done", label: baseLabel, summary: baseLabel };
}

function getUserTextBeforeIndex(messages: readonly UIMessage[], index: number): string {
  for (let i = index - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role !== "user") continue;
    const text = msg.parts
      .filter((p): p is { type: "text"; text: string } => p.type === "text" && typeof p.text === "string")
      .map((p) => p.text)
      .join(" ")
      .trim();
    if (text) return text;
  }
  return "";
}

function getFriendlyChatError(error: Error): string {
  const raw = error.message;
  if (/429|500|503|busy|rate limit|quota|overloaded/i.test(raw)) {
    return "Genie is busy right now. Please try again in a moment.";
  }
  if (/timed?\s*out|timeout|aborted/i.test(raw)) {
    return "The request timed out. Please try again.";
  }
  if (/waking up|503|unavailable|econnrefused|fetch failed/i.test(raw)) {
    return "The ordering server is waking up or temporarily unavailable. Please try again in a moment.";
  }
  try {
    const parsed = JSON.parse(raw) as { error?: { code?: string; message?: string } };
    if (typeof parsed.error?.message === "string") {
      return toFriendlyMessage(parsed.error.message, parsed.error.code);
    }
  } catch {
    // Plain message fallback.
  }
  return toFriendlyMessage(raw, undefined);
}

export function ChatClient({
  userId,
  userCity,
  clockOffsetMs = 0,
}: {
  userId: string;
  userCity: string;
  clockOffsetMs?: number;
}) {
  const { refreshCart } = useCart();
  const storageKey = useMemo(() => getChatStorageKey(userId), [userId]);
  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: "/api/chat",
        body: { userCity },
      }),
    [userCity],
  );
  const {
    messages,
    setMessages,
    sendMessage,
    regenerate,
    status,
    error,
    clearError,
  } = useChat({
    transport,
  });

  const [hydrated, setHydrated] = useState(false);
  const [input, setInput] = useState("");
  const [wakingUp, setWakingUp] = useState(false);
  const [cancelledPreviewIds, setCancelledPreviewIds] = useState<Set<string>>(() => new Set());
  const [nowMs, setNowMs] = useState<number>(() => Date.now() + clockOffsetMs);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const seenCartRefreshIds = useRef<Set<string>>(new Set());

  const isBusy = status === "submitted" || status === "streaming";

  const latestPreviewInfo = useMemo(() => {
    let latestId: string | null = null;
    let latestMsgIndex = -1;
    let latestSummary: PreviewSummary | null = null;

    messages.forEach((msg, msgIdx) => {
      if (msg.role !== "assistant") return;
      for (const part of msg.parts) {
        if (!isToolUIPart(part) || part.state !== "output-available") continue;
        if (getToolName(part) !== "preview_order") continue;
        const summary = extractPreviewSummaryFromOutput(part.output);
        if (summary) {
          latestId = summary.confirmation_id;
          latestMsgIndex = msgIdx;
          latestSummary = summary;
        }
      }
    });

    return { latestId, latestMsgIndex, latestSummary };
  }, [messages]);

  // Periodically update clock only while a flagged preview card may still be active.
  useEffect(() => {
    if (!latestPreviewInfo.latestSummary) {
      return;
    }
    const timer = window.setInterval(
      () => setNowMs(Date.now() + clockOffsetMs),
      15_000,
    );
    return () => window.clearInterval(timer);
  }, [latestPreviewInfo.latestSummary, clockOffsetMs]);

  async function handleConfirmCardProceed(
    confirmationId: string,
    flags: ConfirmationFlag[],
  ) {
    if (isBusy) return;
    if (error) clearError();
    await sendMessage({
      text: "Proceed with order",
      metadata: {
        action: "confirm_flags",
        confirmation_id: confirmationId,
        flags,
      },
    });
  }

  async function handleConfirmCardCancel(confirmationId: string) {
    if (isBusy) return;
    setCancelledPreviewIds((prev) => {
      const next = new Set(prev);
      next.add(confirmationId);
      return next;
    });
    if (error) clearError();
    await sendMessage({
      text: "Cancel this order",
    });
  }

  // Restore saved chat history (including tool outputs used by the confirmation gate).
  useEffect(() => {
    const saved = loadChatHistory<UIMessage>(storageKey);
    if (saved.length > 0) {
      // Seed seen tool call IDs so restoring history doesn't trigger extra cart fetches.
      for (const msg of saved) {
        for (let idx = 0; idx < msg.parts.length; idx++) {
          const part = msg.parts[idx];
          if (isToolUIPart(part)) {
            const key = `${msg.id}:${idx}:${(part as { toolCallId?: string }).toolCallId ?? ""}`;
            seenCartRefreshIds.current.add(key);
          }
        }
      }
      setMessages(saved);
    }
    setHydrated(true);
  }, [storageKey, setMessages]);

  // Persist up to the last 40 messages defensively whenever messages change.
  useEffect(() => {
    if (!hydrated) {
      return;
    }
    saveChatHistory(storageKey, messages);
  }, [hydrated, storageKey, messages]);

  function handleNewChat() {
    if (isBusy) return;
    clearChatHistory(storageKey);
    seenCartRefreshIds.current.clear();
    if (error) clearError();
    setMessages([]);
    setInput("");
  }

  useEffect(() => {
    if (status !== "submitted") {
      setWakingUp(false);
      return;
    }
    const timer = window.setTimeout(() => setWakingUp(true), 2500);
    return () => window.clearTimeout(timer);
  }, [status]);

  // Refresh the shared cart state whenever a chat add_to_cart or place_order tool completes.
  useEffect(() => {
    let shouldRefresh = false;
    for (const msg of messages) {
      for (let idx = 0; idx < msg.parts.length; idx++) {
        const part = msg.parts[idx];
        if (!isToolUIPart(part) || part.state !== "output-available") {
          continue;
        }
        const toolName = getToolName(part);
        if (!CART_REFRESH_TOOLS.has(toolName)) {
          continue;
        }
        const key = `${msg.id}:${idx}:${(part as { toolCallId?: string }).toolCallId ?? ""}`;
        if (!seenCartRefreshIds.current.has(key)) {
          seenCartRefreshIds.current.add(key);
          shouldRefresh = true;
        }
      }
    }
    if (shouldRefresh) {
      void refreshCart();
    }
  }, [messages, refreshCart]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, status]);

  const latestTurnHasCardsOrFallback = useMemo(() => {
    let lastUserIndex = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "user") {
        lastUserIndex = i;
        break;
      }
    }
    for (let i = lastUserIndex + 1; i < messages.length; i++) {
      const msg = messages[i];
      if (msg.role !== "assistant") continue;
      if (
        msg.parts.some(
          (p) =>
            p.type === "text" &&
            typeof (p as unknown as { id?: unknown }).id === "string" &&
            (p as unknown as { id: string }).id.startsWith("fallback-"),
        )
      ) {
        return true;
      }
      const toolOutputs: AssistantToolOutputItem[] = [];
      for (const part of msg.parts) {
        if (isToolUIPart(part) && part.state === "output-available") {
          toolOutputs.push({
            toolName: getToolName(part),
            input: "input" in part ? part.input : undefined,
            output: part.output,
          });
        }
      }
      const prevUserText = getUserTextBeforeIndex(messages, i);
      const requestedDiet = detectRequestedDietFromText(prevUserText);
      if (selectDishGridsForTurn(toolOutputs, requestedDiet, msg.id, prevUserText).length > 0) {
        return true;
      }
    }
    return false;
  }, [messages]);

  const showErrorBanner = Boolean(error) && !latestTurnHasCardsOrFallback;

  const cartToolRanInFailedTurn = useMemo(() => {
    if (!error) return false;
    let lastUserIndex = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "user") {
        lastUserIndex = i;
        break;
      }
    }
    for (let i = lastUserIndex + 1; i < messages.length; i++) {
      for (const part of messages[i].parts) {
        if (isToolUIPart(part) && CART_CHANGING_TOOLS.has(getToolName(part))) {
          return true;
        }
      }
    }
    return false;
  }, [error, messages]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isBusy) {
      return;
    }

    if (error) {
      clearError();
    }
    setInput("");
    await sendMessage({ text: trimmed });
  }

  async function handleRetry() {
    if (isBusy || cartToolRanInFailedTurn) {
      return;
    }
    clearError();
    await regenerate();
  }

  return (
    <section className="flex flex-1 min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-orange-100 bg-white shadow-sm">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-orange-100 px-3 py-2.5 sm:px-6 sm:py-3">
        <div className="min-w-0">
          <h1 className="truncate text-base font-bold text-gray-900 sm:text-lg">
            Twiggy&apos;s ordering assistant
          </h1>
          <p className="truncate text-sm text-gray-600">Delivering in {userCity}</p>
        </div>
        {messages.length > 0 ? (
          <button
            type="button"
            disabled={isBusy}
            onClick={handleNewChat}
            className="inline-flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-lg border border-orange-200 bg-orange-50 px-3 py-2 text-sm font-semibold text-orange-800 transition hover:bg-orange-100 disabled:opacity-60"
          >
            New chat
          </button>
        ) : null}
      </div>

      <div className="flex-1 min-h-0 min-w-0 space-y-4 overflow-y-auto overflow-x-hidden overscroll-contain px-3 py-3 sm:px-6 sm:py-4">
        {messages.length === 0 ? (
          <div className="rounded-xl border border-dashed border-orange-200 bg-orange-50/50 p-5 text-sm text-gray-700">
            <p className="font-semibold text-gray-900">What would you like to eat today?</p>
            <p className="mt-1 text-gray-600">
              Try: &ldquo;Find me spicy veg biryani under ₹300&rdquo; or &ldquo;Show my latest order&rdquo;.
            </p>
          </div>
        ) : null}

        {messages.map((message, msgIndex) => {
          const isUser = message.role === "user";

          if (isUser) {
            return (
              <div key={message.id} className="flex flex-col items-end gap-2">
                {message.parts.map((part, index) => {
                  if (part.type !== "text" || !part.text.trim()) return null;
                  return (
                    <div
                      key={`${message.id}-text-${index}`}
                      className="min-w-0 max-w-[90%] break-words whitespace-pre-wrap rounded-2xl bg-[#fc8019] px-4 py-2.5 text-sm text-white sm:max-w-[85%]"
                    >
                      {part.text}
                    </div>
                  );
                })}
              </div>
            );
          }

          const activityItems: ActivityItemInput[] = [];
          const toolOutputs: AssistantToolOutputItem[] = [];
          const textBlocks: Array<{ key: string; text: string }> = [];

          message.parts.forEach((part, index) => {
            if (part.type === "text" && part.text.trim()) {
              textBlocks.push({ key: `${message.id}-text-${index}`, text: part.text });
              return;
            }
            if (isToolUIPart(part)) {
              const toolName = getToolName(part);
              const output = part.state === "output-available" ? part.output : undefined;
              const toolInput = "input" in part ? part.input : undefined;
              const info = getFriendlyToolInfo(toolName, part.state, output);
              activityItems.push({
                toolName,
                label: info.label,
                summary: info.summary,
                badge: info.badge,
                details: {
                  tool: toolName,
                  input: toolInput,
                  output,
                },
              });

              if (part.state === "output-available") {
                toolOutputs.push({ toolName, input: toolInput, output });
              }
            }
          });

          const prevUserText = getUserTextBeforeIndex(messages, msgIndex);
          const requestedDiet = detectRequestedDietFromText(prevUserText);
          const dishGrids = selectDishGridsForTurn(
            toolOutputs,
            requestedDiet,
            message.id,
            prevUserText,
          );

          const confirmCards: Array<{ key: string; preview: PreviewSummary }> = [];
          toolOutputs.forEach((to, idx) => {
            if (to.toolName !== "preview_order") return;
            const summary = extractPreviewSummaryFromOutput(to.output);
            if (summary && summary.required_flags.length > 0) {
              confirmCards.push({
                key: `${message.id}-confirm-${idx}-${summary.confirmation_id}`,
                preview: summary,
              });
            }
          });

          return (
            <div key={message.id} className="flex min-w-0 flex-col items-start gap-2.5">
              {textBlocks.map((block) => (
                <div
                  key={block.key}
                  className="min-w-0 max-w-full break-words rounded-2xl border border-gray-100 bg-gray-50 px-4 py-2.5 text-sm text-gray-900 sm:max-w-[90%]"
                >
                  <SafeMarkdown text={block.text} />
                </div>
              ))}

              {dishGrids.map((grid) => (
                <DishCardGrid
                  key={grid.key}
                  dishes={grid.dishes as DisplayDish[]}
                  heading={grid.heading}
                  unverifiedWarning={grid.warning}
                />
              ))}

              {confirmCards.map(({ key, preview }) => {
                const isLatestPreview =
                  preview.confirmation_id === latestPreviewInfo.latestId;
                let wasCancelled = cancelledPreviewIds.has(preview.confirmation_id);
                let wasConfirmedOrPlaced = false;

                for (let j = msgIndex + 1; j < messages.length; j++) {
                  const later = messages[j];
                  if (later.role === "user") {
                    const laterText = later.parts
                      .filter(
                        (p): p is { type: "text"; text: string } =>
                          p.type === "text" && typeof p.text === "string",
                      )
                      .map((p) => p.text)
                      .join(" ");
                    if (/\bcancel\s+this\s+order\b|\bcancel\s+order\b/i.test(laterText)) {
                      wasCancelled = true;
                    }
                    const meta = parseConfirmFlagsMetadata(
                      (later as { metadata?: unknown }).metadata,
                    );
                    if (meta && meta.confirmation_id === preview.confirmation_id) {
                      wasConfirmedOrPlaced = true;
                    }
                  } else if (later.role === "assistant") {
                    for (const p of later.parts) {
                      if (
                        isToolUIPart(p) &&
                        p.state === "output-available" &&
                        getToolName(p) === "place_order" &&
                        !(
                          typeof p.output === "object" &&
                          p.output !== null &&
                          "error" in (p.output as Record<string, unknown>)
                        )
                      ) {
                        wasConfirmedOrPlaced = true;
                      }
                    }
                  }
                }

                const cardStatus = getConfirmationCardStatus({
                  preview,
                  isLatestPreview,
                  wasCancelled,
                  wasConfirmedOrPlaced,
                  nowMs,
                });

                return (
                  <OrderConfirmCard
                    key={key}
                    preview={preview}
                    status={cardStatus}
                    disabled={isBusy}
                    onCancel={() => void handleConfirmCardCancel(preview.confirmation_id)}
                    onProceed={(id, flags) => void handleConfirmCardProceed(id, flags)}
                  />
                );
              })}

              <ToolActivityLine items={activityItems} />
            </div>
          );
        })}

        <WakingUpNotice visible={wakingUp} />

        {showErrorBanner && error ? (
          <div
            role="alert"
            className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800"
          >
            <div className="min-w-0 break-words">
              <p>{getFriendlyChatError(error)}</p>
              {cartToolRanInFailedTurn ? (
                <p className="mt-1 text-sm text-red-700">
                  A cart or order action already ran during this turn. Please check your cart and orders before trying again.
                </p>
              ) : null}
            </div>
            {!cartToolRanInFailedTurn ? (
              <button
                type="button"
                onClick={handleRetry}
                disabled={isBusy}
                className="inline-flex min-h-11 items-center rounded-lg border border-red-300 bg-white px-4 py-2 text-sm font-semibold text-red-800 transition hover:bg-red-100 disabled:opacity-60"
              >
                Retry
              </button>
            ) : null}
          </div>
        ) : null}

        <div ref={bottomRef} />
      </div>

      <form
        onSubmit={handleSubmit}
        className="flex shrink-0 items-center gap-2 border-t border-orange-100 bg-white px-3 pt-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))] sm:px-6 sm:py-3"
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask Genie for dishes..."
          disabled={isBusy}
          className="min-h-11 min-w-0 flex-1 rounded-xl border border-gray-300 px-3.5 py-2.5 text-base focus:border-[#fc8019] focus:outline-none focus:ring-2 focus:ring-orange-200 disabled:opacity-60"
        />
        <button
          type="submit"
          disabled={isBusy || !input.trim()}
          className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-xl bg-[#fc8019] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#e06a0a] disabled:opacity-60 sm:px-5"
        >
          {isBusy ? "Sending..." : "Send"}
        </button>
      </form>
    </section>
  );
}
