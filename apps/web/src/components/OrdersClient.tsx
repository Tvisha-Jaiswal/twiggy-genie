"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toFriendlyMessage } from "@/lib/friendly-messages";
import { WakingUpNotice } from "./WakingUpNotice";

const ACTIVE_STATUS_STEPS = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
] as const;

interface OrderRecord {
  order_id: string;
  checkout_id: string | null;
  restaurant_id: string;
  restaurant_name: string;
  status: string;
  can_cancel: boolean;
  delivery_address: string;
  total: number;
  eta_minutes: number;
  placed_at: string;
  cancelled_at: string | null;
  items: Array<{
    dish_id: string;
    name: string;
    unit_price: number;
    quantity: number;
    line_total: number;
  }>;
}

interface CheckoutGroup {
  groupKey: string;
  checkoutId: string | null;
  placedAt: string;
  orders: OrderRecord[];
  grandTotal: number;
}

function groupOrdersByCheckout(orders: OrderRecord[]): CheckoutGroup[] {
  const groups = new Map<string, CheckoutGroup>();

  for (const order of orders) {
    // Legacy orders with no checkout_id get their own group keyed by order_id.
    const key = order.checkout_id ? `co:${order.checkout_id}` : `ord:${order.order_id}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        groupKey: key,
        checkoutId: order.checkout_id,
        placedAt: order.placed_at,
        orders: [],
        grandTotal: 0,
      };
      groups.set(key, group);
    }
    group.orders.push(order);
    group.grandTotal += order.total;
  }

  return [...groups.values()].sort(
    (a, b) => new Date(b.placedAt).getTime() - new Date(a.placedAt).getTime(),
  );
}

function StatusSteps({ status }: { status: string }) {
  if (status === "CANCELLED") {
    return (
      <span className="inline-flex rounded-full border border-red-200 bg-red-50 px-2.5 py-0.5 text-xs font-semibold text-red-700">
        CANCELLED
      </span>
    );
  }

  const currentIdx = ACTIVE_STATUS_STEPS.indexOf(
    status as (typeof ACTIVE_STATUS_STEPS)[number],
  );

  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs">
      {ACTIVE_STATUS_STEPS.map((step, idx) => {
        const done = idx <= currentIdx;
        return (
          <span
            key={step}
            className={`rounded-full px-2.5 py-1 font-semibold ${
              done
                ? "bg-[#fc8019] text-white"
                : "bg-gray-100 text-gray-500"
            }`}
          >
            {step.replaceAll("_", " ")}
          </span>
        );
      })}
    </div>
  );
}

export function OrdersClient() {
  const router = useRouter();
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [wakingUp, setWakingUp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const loadOrders = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const response = await fetch("/api/orders", { cache: "no-store" });
        if (response.status === 401) {
          router.replace("/login");
          return;
        }
        const data = (await response.json()) as {
          orders?: OrderRecord[];
          error?: { code?: string; message?: string };
        };
        if (!response.ok || !Array.isArray(data.orders)) {
          if (!silent) {
            setError(toFriendlyMessage(data.error?.message, data.error?.code));
          }
          return;
        }
        setOrders(data.orders);
        setError(null);
      } catch {
        if (!silent) {
          setError("Could not reach the server. Please try again shortly.");
        }
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [router],
  );

  useEffect(() => {
    void loadOrders(false);
  }, [loadOrders]);

  useEffect(() => {
    if (!loading) {
      setWakingUp(false);
      return;
    }
    const timer = window.setTimeout(() => setWakingUp(true), 2500);
    return () => window.clearTimeout(timer);
  }, [loading]);

  const hasActiveOrders = useMemo(
    () => orders.some((o) => o.status !== "DELIVERED" && o.status !== "CANCELLED"),
    [orders],
  );

  // Auto-refresh every 15 seconds while any order is active.
  useEffect(() => {
    if (!hasActiveOrders) {
      return;
    }
    const interval = window.setInterval(() => {
      void loadOrders(true);
    }, 15_000);
    return () => window.clearInterval(interval);
  }, [hasActiveOrders, loadOrders]);

  async function handleCancel(orderId: string) {
    setCancellingId(orderId);
    setError(null);
    try {
      const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}/cancel`, {
        method: "POST",
      });
      const data = (await response.json()) as {
        error?: { code?: string; message?: string };
      };
      if (!response.ok) {
        setError(toFriendlyMessage(data.error?.message, data.error?.code));
        return;
      }
      await loadOrders(true);
    } catch {
      setError("Could not reach the server. Please try again shortly.");
    } finally {
      setCancellingId(null);
    }
  }

  const groups = useMemo(() => groupOrdersByCheckout(orders), [orders]);

  return (
    <main className="mx-auto w-full max-w-4xl space-y-4 px-3 py-5 pb-[calc(2rem+env(safe-area-inset-bottom))] sm:space-y-5 sm:px-4 sm:py-8">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-gray-900">Your orders</h1>
          <p className="text-sm text-gray-600">
            {hasActiveOrders
              ? "Auto-refreshing every 15 seconds while orders are active."
              : "Past and active orders, newest first."}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadOrders(false)}
          disabled={loading}
          className="inline-flex min-h-11 items-center rounded-lg border border-orange-200 bg-white px-4 py-2 text-sm font-semibold text-orange-800 hover:bg-orange-50 disabled:opacity-60"
        >
          Refresh
        </button>
      </div>

      <WakingUpNotice visible={wakingUp} />

      {error ? (
        <div
          role="alert"
          className="break-words rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {error}
        </div>
      ) : null}

      {loading ? (
        <p className="text-sm text-gray-500">Loading your orders...</p>
      ) : groups.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-orange-200 bg-white p-6 text-center sm:p-8">
          <p className="text-base font-semibold text-gray-800">No orders yet</p>
          <p className="mt-1 text-sm text-gray-500">
            Find something delicious with Genie and place your first order.
          </p>
          <Link
            href="/"
            className="mt-4 inline-flex min-h-11 items-center rounded-lg bg-[#fc8019] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#e06a0a]"
          >
            Go to chat
          </Link>
        </div>
      ) : (
        <div className="space-y-4 sm:space-y-5">
          {groups.map((group) => (
            <section
              key={group.groupKey}
              className="min-w-0 space-y-4 rounded-2xl border border-orange-100 bg-white p-3.5 shadow-xs sm:p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-orange-100 pb-3">
                <div className="min-w-0">
                  <p className="break-words text-sm font-semibold text-gray-600">
                    {new Date(group.placedAt).toLocaleString("en-IN", {
                      timeZone: "Asia/Kolkata",
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                    {group.orders.length > 1 ? ` · ${group.orders.length} restaurants` : ""}
                  </p>
                </div>
                <p className="shrink-0 text-base font-bold text-gray-900">
                  Total: ₹{group.grandTotal}
                </p>
              </div>

              <div className="space-y-3 sm:space-y-4">
                {group.orders.map((order) => (
                  <article
                    key={order.order_id}
                    className="min-w-0 space-y-2.5 rounded-xl border border-gray-100 bg-orange-50/20 p-3 sm:p-3.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h2 className="break-words text-base font-bold text-gray-900">
                          {order.restaurant_name}
                        </h2>
                        <p className="text-sm text-gray-600">
                          ETA: {order.eta_minutes} min · ₹{order.total}
                        </p>
                      </div>
                      {order.can_cancel ? (
                        <button
                          type="button"
                          disabled={cancellingId === order.order_id}
                          onClick={() => void handleCancel(order.order_id)}
                          className="inline-flex min-h-11 items-center rounded-lg border border-red-200 bg-white px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60"
                        >
                          {cancellingId === order.order_id ? "Cancelling..." : "Cancel"}
                        </button>
                      ) : null}
                    </div>

                    <StatusSteps status={order.status} />

                    <ul className="space-y-1.5 text-sm text-gray-700">
                      {order.items.map((item) => (
                        <li key={item.dish_id} className="flex justify-between gap-2">
                          <span className="min-w-0 break-words">
                            {item.quantity}× {item.name}
                          </span>
                          <span className="shrink-0 font-medium">₹{item.line_total}</span>
                        </li>
                      ))}
                    </ul>
                  </article>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </main>
  );
}
