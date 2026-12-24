"use client";

import { now as clockNow } from "@/lib/clock";
import type {
  ConfirmationFlag,
  PreviewSummary,
} from "@/lib/confirmation-gate";
import { isPreviewExpired } from "@/lib/confirmation-gate";

export type ConfirmationCardStatus =
  | "active"
  | "expired"
  | "cancelled"
  | "confirmed";

export function getConfirmationCardStatus(input: {
  preview: PreviewSummary;
  isLatestPreview: boolean;
  wasCancelled: boolean;
  wasConfirmedOrPlaced: boolean;
  nowMs?: number;
  clockOffsetMs?: number;
}): ConfirmationCardStatus {
  const {
    preview,
    isLatestPreview,
    wasCancelled,
    wasConfirmedOrPlaced,
    clockOffsetMs = 0,
    nowMs = clockNow().getTime() + clockOffsetMs,
  } = input;

  if (wasConfirmedOrPlaced) {
    return "confirmed";
  }
  if (wasCancelled) {
    return "cancelled";
  }
  if (!isLatestPreview || isPreviewExpired(preview.expires_at, nowMs)) {
    return "expired";
  }
  return "active";
}

export function OrderConfirmCard({
  preview,
  status,
  disabled,
  onCancel,
  onProceed,
}: {
  preview: PreviewSummary;
  status: ConfirmationCardStatus;
  disabled?: boolean;
  onCancel: () => void;
  onProceed: (confirmationId: string, flags: ConfirmationFlag[]) => void;
}) {
  const isActive = status === "active";

  const etaText =
    preview.eta_minutes_list.length === 0
      ? "Calculated at checkout"
      : preview.eta_minutes_list.length === 1
        ? `${preview.eta_minutes_list[0].eta_minutes} min`
        : preview.eta_minutes_list
            .map((e) => `${e.restaurant_name}: ${e.eta_minutes} min`)
            .join(" · ");

  const badgeText =
    status === "active"
      ? "Action required"
      : status === "expired"
        ? "Expired"
        : status === "cancelled"
          ? "Cancelled"
          : "Confirmed";

  const badgeClass =
    status === "active"
      ? "bg-amber-100 text-amber-900"
      : status === "confirmed"
        ? "bg-green-100 text-green-800"
        : "bg-gray-100 text-gray-600";

  return (
    <div
      role="region"
      aria-label="Order confirmation required"
      className={`w-full min-w-0 max-w-md space-y-3 rounded-2xl border p-3.5 shadow-xs sm:p-4 ${
        isActive
          ? "border-amber-300 bg-amber-50/70"
          : "border-gray-200 bg-gray-50"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-gray-900">
          Confirm your order
        </h3>
        <span
          className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${badgeClass}`}
        >
          {badgeText}
        </span>
      </div>

      <dl className="grid grid-cols-1 gap-2 text-sm text-gray-700 min-[360px]:grid-cols-2">
        <div className="min-w-0">
          <dt className="text-xs text-gray-500">Server total</dt>
          <dd className="text-sm font-bold text-gray-900">
            ₹{preview.grand_total}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-gray-500">Restaurants</dt>
          <dd className="font-semibold text-gray-900">
            {preview.restaurant_count}
          </dd>
        </div>
        <div className="min-w-0 min-[360px]:col-span-2">
          <dt className="text-xs text-gray-500">Estimated delivery (ETA)</dt>
          <dd className="break-words font-medium text-gray-900">{etaText}</dd>
        </div>
        {preview.delivery_address ? (
          <div className="min-w-0 min-[360px]:col-span-2">
            <dt className="text-xs text-gray-500">Delivering to</dt>
            <dd className="break-words font-medium text-gray-900">
              {preview.delivery_address}
            </dd>
          </div>
        ) : null}
      </dl>

      {preview.requires_high_value ? (
        <p className="break-words rounded-lg border border-amber-200 bg-white px-3 py-2 text-sm text-amber-950">
          {isActive
            ? "This order is above ₹2,000. Please click Proceed with order below to confirm placing it."
            : "This order is above ₹2,000 and required explicit confirmation."}
        </p>
      ) : null}

      {preview.requires_allergens ? (
        <p className="break-words rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">
          Menu data cannot confirm these dishes are free of:{" "}
          <strong>
            {preview.unverified_allergens.length > 0
              ? preview.unverified_allergens.join(", ")
              : "listed allergens"}
          </strong>
          . Please check with the restaurant before ordering.
        </p>
      ) : null}

      {status === "expired" ? (
        <p className="break-words text-sm font-medium text-gray-600">
          This preview has expired or was replaced by a newer preview. Ask Genie to prepare a fresh order summary before proceeding.
        </p>
      ) : status === "cancelled" ? (
        <p className="break-words text-sm font-medium text-gray-600">
          This order was cancelled. Ask Genie if you would like to review a new order.
        </p>
      ) : status === "confirmed" ? (
        <p className="text-sm font-medium text-green-800">
          Confirmation sent.
        </p>
      ) : (
        <div className="flex flex-col gap-2 pt-1 min-[360px]:flex-row">
          <button
            type="button"
            disabled={disabled}
            onClick={onCancel}
            className="min-h-11 rounded-xl border border-gray-300 bg-white px-4 py-2.5 text-sm font-semibold text-gray-700 transition hover:bg-gray-100 disabled:opacity-60 min-[360px]:flex-1"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() =>
              onProceed(preview.confirmation_id, preview.required_flags)
            }
            className="min-h-11 rounded-xl bg-[#fc8019] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#e06a0a] disabled:opacity-60 min-[360px]:flex-[2]"
          >
            Proceed with order
          </button>
        </div>
      )}
    </div>
  );
}
