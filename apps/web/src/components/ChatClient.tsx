"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, getToolName, isToolUIPart } from "ai";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { ActivityItemInput } from "@/lib/tool-dedup";
import { useCart } from "./CartContext";
import { DishCardGrid, type DisplayDish } from "./DishCardGrid";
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

    if (toolName === "search_restaurants") {
      const count = typeof record.count === "number" ? record.count : 0;
      const warn = typeof record.warning === "string" ? ", allergy warning" : "";
      return {
        badge: "done",
        label: baseLabel,
        summary: `${baseLabel} (${count} found${warn})`,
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

function extractDishesFromToolOutput(
  toolName: string,
  output: unknown,
): { dishes: DisplayDish[]; warning: string | null } | null {
  if (typeof output !== "object" || output === null) {
    return null;
  }
  const record = output as Record<string, unknown>;
  if ("error" in record && record.error) {
    return null;
  }

  if (toolName === "search_restaurants" && Array.isArray(record.results)) {
    const dishes: DisplayDish[] = record.results.map((item) => {
      const r = item as Record<string, unknown>;
      return {
        dish_id: String(r.dish_id ?? ""),
        restaurant_id: String(r.restaurant_id ?? ""),
        name: String(r.name ?? ""),
        restaurant_name: String(r.restaurant_name ?? ""),
        veg_type: String(r.veg_type ?? "veg"),
        price: Number(r.price ?? 0),
        eta_minutes: typeof r.eta_minutes === "number" ? r.eta_minutes : undefined,
        spice_level: typeof r.spice_level === "number" ? r.spice_level : undefined,
        allergens: Array.isArray(r.allergens)
          ? (r.allergens as string[])
          : undefined,
        cuisine: typeof r.cuisine === "string" ? r.cuisine : undefined,
        image_url: typeof r.image_url === "string" ? r.image_url : null,
      };
    });
    return {
      dishes: dishes.filter((d) => d.dish_id && d.name),
      warning: typeof record.warning === "string" ? record.warning : null,
    };
  }

  if (toolName === "get_menu" && Array.isArray(record.dishes)) {
    const rest = (record.restaurant ?? {}) as Record<string, unknown>;
    const restName = String(rest.name ?? "Restaurant");
    const restCuisine = typeof rest.cuisine === "string" ? rest.cuisine : undefined;

    const dishes: DisplayDish[] = record.dishes.map((item) => {
      const d = item as Record<string, unknown>;
      return {
        dish_id: String(d.dish_id ?? ""),
        restaurant_id: String(d.restaurant_id ?? rest.id ?? ""),
        name: String(d.name ?? ""),
        restaurant_name: restName,
        veg_type: String(d.veg_type ?? "veg"),
        price: Number(d.price ?? 0),
        spice_level: typeof d.spice_level === "number" ? d.spice_level : undefined,
        allergens: Array.isArray(d.allergens)
          ? (d.allergens as string[])
          : undefined,
        cuisine: restCuisine,
        image_url: typeof d.image_url === "string" ? d.image_url : null,
        allowed_for_profile:
          typeof d.allowed_for_profile === "boolean"
            ? d.allowed_for_profile
            : undefined,
        safety_reasons: Array.isArray(d.safety_reasons)
          ? (d.safety_reasons as string[])
          : undefined,
      };
    });
    return {
      dishes: dishes.filter((d) => d.dish_id && d.name),
      warning:
        typeof record.allergen_warning === "string"
          ? record.allergen_warning
          : null,
    };
  }

  return null;
}

function getFriendlyChatError(error: Error): string {
  const raw = error.message;
  if (/429|busy|rate limit|quota/i.test(raw)) {
    return "Genie is busy, try again in a moment";
  }
  if (/timed?\s*out|timeout|aborted/i.test(raw)) {
    return "The request timed out. Please try again.";
  }
  if (/waking up|503|unavailable|econnrefused|fetch failed/i.test(raw)) {
    return "The ordering server is waking up or temporarily unavailable. Please try again in a moment.";
  }
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string } };
    if (typeof parsed.error?.message === "string") {
      return parsed.error.message;
    }
  } catch {
    // Plain message fallback.
  }
  return "Something went wrong while talking to Genie. Please try again.";
}

export function ChatClient({ userCity }: { userCity: string }) {
  const { refreshCart } = useCart();
  const transport = useMemo(() => new DefaultChatTransport({ api: "/api/chat" }), []);
  const { messages, sendMessage, regenerate, status, error, clearError } = useChat({
    transport,
  });

  const [input, setInput] = useState("");
  const [wakingUp, setWakingUp] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const seenCartRefreshIds = useRef<Set<string>>(new Set());

  const isBusy = status === "submitted" || status === "streaming";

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
    <section className="flex h-[calc(100vh-10.5rem)] min-h-[480px] flex-col rounded-2xl border border-orange-100 bg-white shadow-sm">
      <div className="border-b border-orange-100 px-4 py-3 sm:px-6">
        <h1 className="text-lg font-bold text-gray-900">Twiggy&apos;s ordering assistant</h1>
        <p className="text-xs text-gray-600">Delivering in {userCity}</p>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-6">
        {messages.length === 0 ? (
          <div className="rounded-xl border border-dashed border-orange-200 bg-orange-50/50 p-5 text-sm text-gray-700">
            <p className="font-semibold text-gray-900">What would you like to eat today?</p>
            <p className="mt-1 text-gray-600">
              Try: &ldquo;Find me spicy veg biryani under ₹300&rdquo; or &ldquo;Show my latest order&rdquo;.
            </p>
          </div>
        ) : null}

        {messages.map((message) => {
          const isUser = message.role === "user";

          if (isUser) {
            return (
              <div key={message.id} className="flex flex-col items-end gap-2">
                {message.parts.map((part, index) => {
                  if (part.type !== "text" || !part.text.trim()) return null;
                  return (
                    <div
                      key={`${message.id}-text-${index}`}
                      className="max-w-[85%] whitespace-pre-wrap rounded-2xl bg-[#fc8019] px-4 py-2.5 text-sm text-white"
                    >
                      {part.text}
                    </div>
                  );
                })}
              </div>
            );
          }

          const activityItems: ActivityItemInput[] = [];
          const dishGrids: Array<{
            key: string;
            dishes: DisplayDish[];
            warning: string | null;
          }> = [];
          const textBlocks: Array<{ key: string; text: string }> = [];

          message.parts.forEach((part, index) => {
            if (part.type === "text" && part.text.trim()) {
              textBlocks.push({ key: `${message.id}-text-${index}`, text: part.text });
              return;
            }
            if (isToolUIPart(part)) {
              const toolName = getToolName(part);
              const output = part.state === "output-available" ? part.output : undefined;
              const info = getFriendlyToolInfo(toolName, part.state, output);
              activityItems.push({
                toolName,
                label: info.label,
                summary: info.summary,
                badge: info.badge,
                details: {
                  tool: toolName,
                  input: "input" in part ? part.input : undefined,
                  output,
                },
              });

              if (part.state === "output-available") {
                const extracted = extractDishesFromToolOutput(toolName, output);
                if (extracted && extracted.dishes.length > 0) {
                  dishGrids.push({
                    key: `${message.id}-grid-${index}`,
                    dishes: extracted.dishes,
                    warning: extracted.warning,
                  });
                }
              }
            }
          });

          return (
            <div key={message.id} className="flex flex-col items-start gap-2.5">
              {textBlocks.map((block) => (
                <div
                  key={block.key}
                  className="max-w-[90%] rounded-2xl border border-gray-100 bg-gray-50 px-4 py-2.5 text-sm text-gray-900"
                >
                  <SafeMarkdown text={block.text} />
                </div>
              ))}

              {dishGrids.map((grid) => (
                <DishCardGrid
                  key={grid.key}
                  dishes={grid.dishes}
                  unverifiedWarning={grid.warning}
                />
              ))}

              <ToolActivityLine items={activityItems} />
            </div>
          );
        })}

        <WakingUpNotice visible={wakingUp} />

        {error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800"
          >
            <div>
              <p>{getFriendlyChatError(error)}</p>
              {cartToolRanInFailedTurn ? (
                <p className="mt-1 text-xs text-red-700">
                  A cart or order action already ran during this turn. Please check your cart and orders before trying again.
                </p>
              ) : null}
            </div>
            {!cartToolRanInFailedTurn ? (
              <button
                type="button"
                onClick={handleRetry}
                disabled={isBusy}
                className="rounded-lg border border-red-300 bg-white px-3 py-1 text-xs font-semibold text-red-800 transition hover:bg-red-100 disabled:opacity-60"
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
        className="flex items-center gap-2 border-t border-orange-100 px-4 py-3 sm:px-6"
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask Genie for dishes, check your cart, or place an order..."
          disabled={isBusy}
          className="flex-1 rounded-xl border border-gray-300 px-3.5 py-2.5 text-sm focus:border-[#fc8019] focus:outline-none focus:ring-2 focus:ring-orange-200 disabled:opacity-60"
        />
        <button
          type="submit"
          disabled={isBusy || !input.trim()}
          className="rounded-xl bg-[#fc8019] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[#e06a0a] disabled:opacity-60"
        >
          {isBusy ? "Sending..." : "Send"}
        </button>
      </form>
    </section>
  );
}
