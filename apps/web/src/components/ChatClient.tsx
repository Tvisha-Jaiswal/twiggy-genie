"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, getToolName, isToolUIPart } from "ai";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { WakingUpNotice } from "./WakingUpNotice";

function shortenText(value: unknown, maxLength = 120): string {
  const raw = typeof value === "string" ? value : JSON.stringify(value);
  if (!raw) return "";
  return raw.length > maxLength ? `${raw.slice(0, maxLength)}…` : raw;
}

function summarizeToolOutput(
  toolName: string,
  output: unknown,
): { blocked: boolean; summary: string } {
  if (typeof output !== "object" || output === null) {
    return { blocked: false, summary: shortenText(output) || "Done" };
  }

  const record = output as Record<string, unknown>;
  if (typeof record.error === "object" && record.error !== null) {
    const err = record.error as Record<string, unknown>;
    const code = typeof err.code === "string" ? err.code : "ERROR";
    const message = typeof err.message === "string" ? err.message : "Action blocked.";
    return { blocked: true, summary: `${code}: ${message}` };
  }

  if (toolName === "search_restaurants") {
    const count = typeof record.count === "number" ? record.count : 0;
    const warning = typeof record.warning === "string" ? " · warning included" : "";
    return { blocked: false, summary: `${count} dish(es) found${warning}` };
  }

  if (toolName === "get_menu") {
    const rest = record.restaurant as { name?: string } | undefined;
    const dishes = Array.isArray(record.dishes) ? record.dishes.length : 0;
    return { blocked: false, summary: `${rest?.name ?? "Restaurant"} · ${dishes} dishes` };
  }

  if (toolName === "view_cart" || toolName === "add_to_cart") {
    const count = typeof record.restaurant_count === "number" ? record.restaurant_count : 0;
    const total = typeof record.grand_total === "number" ? record.grand_total : 0;
    return { blocked: false, summary: `${count} restaurant(s) · ₹${total}` };
  }

  if (toolName === "preview_order") {
    const count = typeof record.restaurant_count === "number" ? record.restaurant_count : 0;
    const total = typeof record.grand_total === "number" ? record.grand_total : 0;
    const warnings: string[] = [];
    if (record.requires_high_value_confirmation) warnings.push("high-value");
    if (record.requires_allergen_acknowledgement) warnings.push("unverified allergen");
    if (record.budget_warning) warnings.push("over budget");
    return {
      blocked: false,
      summary: `${count} restaurant(s) · ₹${total}${warnings.length ? ` (${warnings.join(", ")})` : ""}`,
    };
  }

  if (toolName === "place_order") {
    const orders = Array.isArray(record.orders) ? record.orders.length : 0;
    const total = typeof record.grand_total === "number" ? record.grand_total : 0;
    return { blocked: false, summary: `${orders} order(s) placed · ₹${total}` };
  }

  if (toolName === "track_order") {
    const orders = Array.isArray(record.orders)
      ? (record.orders as Array<{ status?: string }>)
      : [];
    const statuses = orders.map((o) => o.status ?? "UNKNOWN").join(", ");
    return { blocked: false, summary: `${orders.length} order(s)${statuses ? `: ${statuses}` : ""}` };
  }

  if (toolName === "cancel_order") {
    const restName = typeof record.restaurant_name === "string" ? record.restaurant_name : "Order";
    const status = typeof record.status === "string" ? record.status : "CANCELLED";
    return { blocked: false, summary: `${restName} · ${status}` };
  }

  return { blocked: false, summary: shortenText(output) };
}

function getFriendlyChatError(error: Error): string {
  const raw = error.message;
  if (/429|busy|rate limit/i.test(raw)) {
    return "Genie is busy, try again in a moment";
  }
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string } };
    if (typeof parsed.error?.message === "string") {
      return parsed.error.message;
    }
  } catch {
    // Plain message fallback.
  }
  return raw || "Something went wrong while talking to Genie. Please try again.";
}

export function ChatClient({ userCity }: { userCity: string }) {
  const transport = useMemo(() => new DefaultChatTransport({ api: "/api/chat" }), []);
  const { messages, sendMessage, status, error, clearError } = useChat({ transport });

  const [input, setInput] = useState("");
  const [wakingUp, setWakingUp] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const isBusy = status === "submitted" || status === "streaming";

  useEffect(() => {
    if (status !== "submitted") {
      setWakingUp(false);
      return;
    }
    const timer = window.setTimeout(() => setWakingUp(true), 2500);
    return () => window.clearTimeout(timer);
  }, [status]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, status]);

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

  return (
    <section className="flex h-[calc(100vh-11rem)] min-h-[460px] flex-col rounded-2xl border border-orange-100 bg-white shadow-sm">
      <div className="border-b border-orange-100 px-4 py-3 sm:px-6">
        <h1 className="text-lg font-bold text-gray-900">Genie</h1>
        <p className="text-xs text-gray-600">
          Ordering assistant for {userCity}. Genie always asks for your yes before placing an order.
        </p>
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
          return (
            <div
              key={message.id}
              className={`flex flex-col gap-2 ${isUser ? "items-end" : "items-start"}`}
            >
              {message.parts.map((part, index) => {
                if (part.type === "text") {
                  if (!part.text.trim()) return null;
                  return (
                    <div
                      key={`${message.id}-text-${index}`}
                      className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                        isUser
                          ? "bg-[#fc8019] text-white"
                          : "border border-gray-100 bg-gray-50 text-gray-900"
                      }`}
                    >
                      {part.text}
                    </div>
                  );
                }

                if (isToolUIPart(part)) {
                  const toolName = getToolName(part);
                  const partState = part.state;
                  const shortArgs =
                    "input" in part && part.input !== undefined
                      ? shortenText(part.input, 100)
                      : "";

                  let badge: "running" | "done" | "blocked" = "running";
                  let summary = "Running...";

                  if (partState === "output-error") {
                    badge = "blocked";
                    summary = "Blocked: could not complete tool call.";
                  } else if (partState === "output-available") {
                    const info = summarizeToolOutput(toolName, part.output);
                    badge = info.blocked ? "blocked" : "done";
                    summary = info.summary;
                  }

                  const badgeStyles =
                    badge === "blocked"
                      ? "bg-red-100 text-red-800 border-red-200"
                      : badge === "done"
                        ? "bg-green-100 text-green-800 border-green-200"
                        : "bg-orange-100 text-orange-800 border-orange-200";

                  const badgeLabel =
                    badge === "blocked"
                      ? "Blocked"
                      : badge === "done"
                        ? "Done"
                        : "Running";

                  return (
                    <div
                      key={`${message.id}-tool-${index}`}
                      className={`w-full max-w-md rounded-xl border px-3.5 py-2.5 text-xs ${
                        badge === "blocked"
                          ? "border-red-200 bg-red-50/70"
                          : "border-orange-100 bg-orange-50/40"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-gray-900">
                          {toolName}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${badgeStyles}`}
                        >
                          {badgeLabel}
                        </span>
                      </div>
                      {shortArgs && shortArgs !== "{}" ? (
                        <p className="mt-1 truncate font-mono text-[11px] text-gray-500">
                          {shortArgs}
                        </p>
                      ) : null}
                      <p
                        className={`mt-1 text-xs ${
                          badge === "blocked" ? "font-medium text-red-800" : "text-gray-700"
                        }`}
                      >
                        {summary}
                      </p>
                    </div>
                  );
                }

                return null;
              })}
            </div>
          );
        })}

        <WakingUpNotice visible={wakingUp} />

        {error ? (
          <div
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
          >
            {getFriendlyChatError(error)}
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
          placeholder="Ask Genie to find dishes, check your cart, or place an order..."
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
