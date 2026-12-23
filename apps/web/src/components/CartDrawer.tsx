"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  shouldOpenProceedModal,
  toFriendlyMessage,
} from "@/lib/friendly-messages";
import { useCart } from "./CartContext";
import { DishImage } from "./DishImage";
import { EtaEstimateNote } from "./EtaEstimateNote";
import { WakingUpNotice } from "./WakingUpNotice";

interface PreviewResponse {
  confirmation_id: string;
  expires_at: string;
  restaurant_count: number;
  restaurants: Array<{
    restaurant: { id: string; name: string; city: string; cuisine: string };
    items: Array<{
      dish_id: string;
      name: string;
      unit_price: number;
      quantity: number;
      line_total: number;
    }>;
    subtotal: number;
    eta_minutes: number;
  }>;
  grand_total: number;
  delivery_address: string;
  is_test_default_address: boolean;
  address_note: string | null;
  budget_warning: string | null;
  requires_high_value_confirmation: boolean;
  high_value_warning: string | null;
  unverified_allergens: string[];
  requires_allergen_acknowledgement: boolean;
  allergen_warning: string | null;
}

export function CartDrawer() {
  const router = useRouter();
  const {
    cart,
    hasLocation,
    locationVersion,
    drawerOpen,
    closeDrawer,
    updateItem,
    removeItem,
    refreshCart,
  } = useCart();

  const [step, setStep] = useState<"cart" | "preview">("cart");
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [wakingUp, setWakingUp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);

  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [acceptedHighValue, setAcceptedHighValue] = useState(false);
  const [acceptedAllergens, setAcceptedAllergens] = useState(false);
  const drawerRef = useRef<HTMLElement | null>(null);
  const modalRef = useRef<HTMLDivElement | null>(null);

  // Lock background page scroll while the drawer or Proceed modal is open.
  useEffect(() => {
    if (!drawerOpen && !showConfirmModal) {
      return;
    }
    const prevOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
    };
  }, [drawerOpen, showConfirmModal]);

  // Keep keyboard focus trapped inside the active dialog (Proceed modal or cart drawer).
  useEffect(() => {
    if (!drawerOpen) {
      return;
    }
    const container = showConfirmModal ? modalRef.current : drawerRef.current;
    if (!container) {
      return;
    }

    const getFocusable = () =>
      Array.from(
        container.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );

    const previouslyFocused =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const focusables = getFocusable();
    (focusables[0] ?? container).focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") {
        return;
      }
      const list = getFocusable();
      if (list.length === 0) {
        event.preventDefault();
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      if (event.shiftKey) {
        if (document.activeElement === first || !container.contains(document.activeElement)) {
          event.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last || !container.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      if (previouslyFocused && document.contains(previouslyFocused)) {
        previouslyFocused.focus();
      }
    };
  }, [drawerOpen, showConfirmModal]);

  useEffect(() => {
    if (!drawerOpen) {
      setStep("cart");
      setPreview(null);
      setError(null);
      setErrorCode(null);
      setShowConfirmModal(false);
      setAcceptedHighValue(false);
      setAcceptedAllergens(false);
    }
  }, [drawerOpen]);

  // If the user updates/clears their location, clear stale preview ETAs and re-fetch cart.
  useEffect(() => {
    if (locationVersion > 0) {
      setPreview(null);
      setStep("cart");
      void refreshCart();
    }
  }, [locationVersion, refreshCart]);

  useEffect(() => {
    if (!busy) {
      setWakingUp(false);
      return;
    }
    const timer = window.setTimeout(() => setWakingUp(true), 2500);
    return () => window.clearTimeout(timer);
  }, [busy]);

  if (!drawerOpen) {
    return null;
  }

  // Only calls preview when user clicks "Review and order" (never on drawer open).
  async function runPreview(notice?: string) {
    setBusy(true);
    setError(notice ?? null);
    setErrorCode(null);
    try {
      const response = await fetch("/api/orders/preview", { method: "POST" });
      const data = (await response.json()) as PreviewResponse & {
        error?: { code?: string; message?: string };
      };
      if (!response.ok) {
        setErrorCode(data.error?.code ?? null);
        setError(toFriendlyMessage(data.error?.message, data.error?.code));
        return;
      }
      setPreview(data);
      setStep("preview");
      setAcceptedHighValue(false);
      setAcceptedAllergens(false);
    } catch {
      setError("Could not reach the server. Please try again shortly.");
    } finally {
      setBusy(false);
    }
  }

  async function submitPlaceOrder(highValueOk: boolean, allergensOk: boolean) {
    if (!preview) return;
    setBusy(true);
    setError(null);
    setErrorCode(null);
    try {
      const response = await fetch("/api/orders/place", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          confirmation_id: preview.confirmation_id,
          ...(preview.requires_high_value_confirmation
            ? { confirm_high_value: highValueOk }
            : {}),
          ...(preview.requires_allergen_acknowledgement
            ? { acknowledge_unverified_allergens: allergensOk }
            : {}),
        }),
      });

      const data = (await response.json()) as {
        error?: { code?: string; message?: string };
      };

      if (!response.ok) {
        const code = data.error?.code ?? null;
        if (code === "CONFIRMATION_EXPIRED" || code === "CONFIRMATION_MISMATCH") {
          setShowConfirmModal(false);
          await runPreview(
            "Your previous preview expired or changed, so we refreshed it. Please review and confirm again.",
          );
          return;
        }
        setErrorCode(code);
        setError(toFriendlyMessage(data.error?.message, code));
        return;
      }

      setShowConfirmModal(false);
      await refreshCart();
      closeDrawer();
      router.push("/orders");
      router.refresh();
    } catch {
      setError("Could not reach the server. Please try again shortly.");
    } finally {
      setBusy(false);
    }
  }

  function handleConfirmClick() {
    if (!preview) return;
    if (
      shouldOpenProceedModal(preview) &&
      !(
        (!preview.requires_high_value_confirmation || acceptedHighValue) &&
        (!preview.requires_allergen_acknowledgement || acceptedAllergens)
      )
    ) {
      setShowConfirmModal(true);
      return;
    }

    void submitPlaceOrder(acceptedHighValue, acceptedAllergens);
  }

  const isEmpty = !cart || cart.restaurants.length === 0;

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center sm:items-stretch sm:justify-end">
      <div
        className="fixed inset-0 bg-black/40"
        aria-hidden="true"
        onClick={closeDrawer}
      />

      <aside
        ref={drawerRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Your cart"
        className="relative z-50 flex h-[92dvh] max-h-dvh w-full min-w-0 flex-col overflow-hidden rounded-t-2xl bg-white shadow-xl outline-none sm:h-full sm:max-w-md sm:rounded-none"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-orange-100 px-4 py-3 sm:px-5 sm:py-4">
          <h2 className="min-w-0 truncate text-lg font-bold text-gray-900">
            {step === "preview" ? "Review and order" : "Your cart"}
          </h2>
          <button
            type="button"
            onClick={closeDrawer}
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg px-3 py-2 text-sm font-medium text-gray-600 hover:bg-gray-100 hover:text-gray-900"
          >
            Close
          </button>
        </div>

        <div className="flex-1 min-h-0 min-w-0 space-y-4 overflow-y-auto overflow-x-hidden overscroll-contain px-4 py-4 sm:px-5">
          <WakingUpNotice visible={wakingUp} />
          {!hasLocation && !isEmpty ? <EtaEstimateNote /> : null}

          {error ? (
            <div
              role="alert"
              className="break-words rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800"
            >
              <p>{error}</p>
              {errorCode === "ADDRESS_REQUIRED" ? (
                <Link
                  href="/profile"
                  onClick={closeDrawer}
                  className="mt-2 inline-flex min-h-11 items-center font-semibold text-orange-700 underline"
                >
                  Add address on Profile
                </Link>
              ) : null}
            </div>
          ) : null}

          {step === "cart" ? (
            isEmpty ? (
              <div className="rounded-xl border border-dashed border-orange-200 bg-orange-50/40 p-6 text-center text-sm text-gray-600">
                Your cart is empty. Add dishes from Genie chat to get started.
              </div>
            ) : (
              <>
                {cart.restaurants.map((group) => (
                  <div
                    key={group.restaurant.id}
                    className="min-w-0 rounded-xl border border-orange-100 bg-orange-50/30 p-3.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2 border-b border-orange-100 pb-2">
                      <div className="min-w-0">
                        <h3 className="break-words text-sm font-semibold text-gray-900">
                          {group.restaurant.name}
                        </h3>
                        <p className="break-words text-sm text-gray-500">{group.restaurant.cuisine}</p>
                      </div>
                      <span className="shrink-0 text-sm font-bold text-gray-900">
                        Subtotal: ₹{group.subtotal}
                      </span>
                    </div>

                    <div className="mt-3 space-y-3">
                      {group.items.map((item) => (
                        <div key={item.dish_id} className="flex min-w-0 flex-wrap items-center gap-2.5 sm:flex-nowrap sm:gap-3">
                          <DishImage
                            name={item.name}
                            cuisine={group.restaurant.cuisine}
                            imageUrl={item.image_url}
                            size="thumb"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="break-words text-sm font-medium text-gray-900">
                              {item.name}
                            </p>
                            <p className="text-sm text-gray-500">₹{item.unit_price} each</p>
                          </div>
                          <div className="flex shrink-0 flex-col items-end gap-1">
                            <div className="flex items-center gap-1 rounded-lg border border-orange-200 bg-white p-0.5">
                              <button
                                type="button"
                                aria-label={`Decrease ${item.name}`}
                                onClick={async () => {
                                  const res = await updateItem(item.dish_id, item.quantity - 1);
                                  if (!res.ok) setError(res.message ?? "Could not update item.");
                                }}
                                className="inline-flex h-11 w-11 items-center justify-center rounded text-base font-bold text-[#e06a0a] hover:bg-orange-50"
                              >
                                -
                              </button>
                              <span className="w-6 text-center text-sm font-bold">
                                {item.quantity}
                              </span>
                              <button
                                type="button"
                                aria-label={`Increase ${item.name}`}
                                onClick={async () => {
                                  const res = await updateItem(item.dish_id, item.quantity + 1);
                                  if (!res.ok) setError(res.message ?? "Could not update item.");
                                }}
                                className="inline-flex h-11 w-11 items-center justify-center rounded text-base font-bold text-[#e06a0a] hover:bg-orange-50"
                              >
                                +
                              </button>
                            </div>
                            <button
                              type="button"
                              onClick={async () => {
                                const res = await removeItem(item.dish_id);
                                if (!res.ok) setError(res.message ?? "Could not remove item.");
                              }}
                              className="inline-flex min-h-11 items-center px-2 text-sm font-medium text-gray-500 hover:text-red-600"
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </>
            )
          ) : preview ? (
            <div className="min-w-0 space-y-4">
              <div className="break-words rounded-xl border border-gray-200 bg-gray-50 p-3 text-sm">
                <p className="font-semibold text-gray-800">Delivering to</p>
                <p className="mt-0.5 text-gray-700">{preview.delivery_address}</p>
                {preview.address_note ? (
                  <p className="mt-1 text-amber-800">{preview.address_note}</p>
                ) : null}
              </div>

              {preview.restaurants.map((group) => (
                <div
                  key={group.restaurant.id}
                  className="min-w-0 rounded-xl border border-orange-100 bg-orange-50/30 p-3.5 text-sm"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-orange-100 pb-2">
                    <span className="min-w-0 break-words font-semibold text-gray-900">
                      {group.restaurant.name}
                    </span>
                    <span className="shrink-0 rounded-full bg-orange-100 px-2.5 py-0.5 text-xs font-semibold text-orange-800">
                      ETA {group.eta_minutes} min
                    </span>
                  </div>
                  <ul className="mt-2 space-y-1">
                    {group.items.map((item) => (
                      <li key={item.dish_id} className="flex justify-between gap-2 text-gray-700">
                        <span className="min-w-0 break-words">
                          {item.quantity}× {item.name}
                        </span>
                        <span className="shrink-0 font-medium">₹{item.line_total}</span>
                      </li>
                    ))}
                  </ul>
                  <div className="mt-2 flex justify-between border-t border-orange-100 pt-2 font-semibold text-gray-900">
                    <span>Subtotal</span>
                    <span>₹{group.subtotal}</span>
                  </div>
                </div>
              ))}

              {preview.budget_warning ? (
                <p className="break-words rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  {toFriendlyMessage(preview.budget_warning)}
                </p>
              ) : null}
              {preview.high_value_warning ? (
                <p className="break-words rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-950">
                  {toFriendlyMessage(
                    preview.high_value_warning,
                    "HIGH_VALUE_CONFIRMATION_REQUIRED",
                  )}
                </p>
              ) : null}
              {preview.allergen_warning ? (
                <p className="break-words rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm font-medium text-red-900">
                  {toFriendlyMessage(
                    preview.allergen_warning,
                    "ALLERGEN_ACKNOWLEDGEMENT_REQUIRED",
                  )}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="shrink-0 space-y-3 border-t border-orange-100 bg-white px-4 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:px-5 sm:py-4">
          <div className="flex items-center justify-between text-base font-bold text-gray-900">
            <span>Grand total</span>
            <span>₹{step === "preview" && preview ? preview.grand_total : (cart?.grand_total ?? 0)}</span>
          </div>

          {step === "cart" ? (
            <button
              type="button"
              disabled={isEmpty || busy}
              onClick={() => void runPreview()}
              className="min-h-11 w-full rounded-xl bg-[#fc8019] py-2.5 text-sm font-semibold text-white transition hover:bg-[#e06a0a] disabled:opacity-60"
            >
              {busy ? "Preparing preview..." : "Review and order"}
            </button>
          ) : (
            <div className="flex gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setStep("cart")}
                className="min-h-11 flex-1 rounded-xl border border-gray-300 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60"
              >
                Back
              </button>
              <button
                type="button"
                disabled={busy || !preview}
                onClick={handleConfirmClick}
                className="min-h-11 flex-[2] rounded-xl bg-[#fc8019] py-2.5 text-sm font-semibold text-white transition hover:bg-[#e06a0a] disabled:opacity-60"
              >
                {busy ? "Placing order..." : "Confirm"}
              </button>
            </div>
          )}
        </div>
      </aside>

      {showConfirmModal && preview ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:p-4">
          <div
            ref={modalRef}
            tabIndex={-1}
            role="alertdialog"
            aria-modal="true"
            className="max-h-[90dvh] w-full max-w-sm space-y-3 overflow-y-auto break-words rounded-2xl bg-white p-5 shadow-2xl outline-none"
          >
            <h3 className="text-base font-bold text-gray-900">Please confirm before ordering</h3>
            <p className="text-sm font-semibold text-gray-800">
              Server total: ₹{preview.grand_total}
            </p>
            {preview.requires_high_value_confirmation ? (
              <p className="break-words rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-sm text-amber-950">
                This order is above ₹2,000 (₹{preview.grand_total}). Click Proceed to explicitly confirm placing it.
              </p>
            ) : null}
            {preview.requires_allergen_acknowledgement ? (
              <p className="break-words rounded-lg border border-red-200 bg-red-50 p-2.5 text-sm text-red-900">
                We cannot confirm these dishes are free of: {preview.unverified_allergens.join(", ")}. Please check with the restaurant. Click Proceed only if you acknowledge this.
              </p>
            ) : null}
            <div className="flex flex-col gap-2 pt-2 min-[360px]:flex-row">
              <button
                type="button"
                onClick={() => setShowConfirmModal(false)}
                className="min-h-11 flex-1 rounded-lg border border-gray-300 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const hv = preview.requires_high_value_confirmation;
                  const ua = preview.requires_allergen_acknowledgement;
                  setAcceptedHighValue(hv);
                  setAcceptedAllergens(ua);
                  void submitPlaceOrder(hv, ua);
                }}
                className="min-h-11 flex-1 rounded-lg bg-[#fc8019] py-2.5 text-sm font-semibold text-white hover:bg-[#e06a0a] disabled:opacity-60"
              >
                {busy ? "Placing..." : "Proceed"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
