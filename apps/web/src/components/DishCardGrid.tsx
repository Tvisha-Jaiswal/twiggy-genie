"use client";

import { useState } from "react";
import { getCartDishQuantity } from "@/lib/cart-types";
import type { SearchMatchType } from "@/lib/dish-card-filter";
import { toFriendlyMessage } from "@/lib/friendly-messages";
import { useCart } from "./CartContext";
import { DishImage } from "./DishImage";
import { EtaEstimateNote } from "./EtaEstimateNote";

export interface DisplayDish {
  dish_id: string;
  restaurant_id: string;
  name: string;
  restaurant_name: string;
  veg_type: string;
  price: number;
  eta_minutes?: number;
  rating?: number;
  restaurant_rating?: number;
  jain_friendly?: boolean;
  spice_level?: number;
  allergens?: string[];
  cuisine?: string;
  image_url?: string | null;
  match_type?: SearchMatchType;
  over_budget?: boolean;
  budget_limit?: number;
  allowed_for_profile?: boolean;
  safety_reasons?: string[];
}

function VegDot({ vegType }: { vegType: string }) {
  const lower = vegType.toLowerCase();
  const colorClass =
    lower === "veg"
      ? "border-green-600 text-green-600"
      : lower === "egg"
        ? "border-amber-600 text-amber-600"
        : "border-red-600 text-red-600";
  const dotClass =
    lower === "veg"
      ? "bg-green-600"
      : lower === "egg"
        ? "bg-amber-600"
        : "bg-red-600";
  const label =
    lower === "veg" ? "Vegetarian" : lower === "egg" ? "Contains egg" : "Non-veg";

  return (
    <span
      title={label}
      aria-label={label}
      className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border ${colorClass}`}
    >
      <span className={`h-2 w-2 rounded-full ${dotClass}`} />
    </span>
  );
}

export function DishCardGrid({
  dishes,
  heading,
  unverifiedWarning,
}: {
  dishes: DisplayDish[];
  heading?: string | null;
  unverifiedWarning?: string | null;
}) {
  const { cart, hasLocation, addItem, updateItem } = useCart();
  const [busyDishId, setBusyDishId] = useState<string | null>(null);
  const [cardErrors, setCardErrors] = useState<Record<string, string>>({});

  if (dishes.length === 0) {
    return null;
  }

  const showsAnyEta = dishes.some((d) => typeof d.eta_minutes === "number");

  async function handleAdd(dishId: string) {
    setBusyDishId(dishId);
    setCardErrors((prev) => {
      const next = { ...prev };
      delete next[dishId];
      return next;
    });
    const res = await addItem(dishId, 1);
    if (!res.ok) {
      setCardErrors((prev) => ({
        ...prev,
        [dishId]: toFriendlyMessage(res.message, res.code),
      }));
    }
    setBusyDishId(null);
  }

  async function handleStep(dishId: string, nextQty: number) {
    setBusyDishId(dishId);
    setCardErrors((prev) => {
      const next = { ...prev };
      delete next[dishId];
      return next;
    });
    const res = await updateItem(dishId, nextQty);
    if (!res.ok) {
      setCardErrors((prev) => ({
        ...prev,
        [dishId]: toFriendlyMessage(res.message, res.code),
      }));
    }
    setBusyDishId(null);
  }

  return (
    <div className="w-full min-w-0 space-y-2">
      {heading ? (
        <p className="break-words text-sm font-semibold text-gray-700">{heading}</p>
      ) : null}
      {showsAnyEta && !hasLocation ? <EtaEstimateNote /> : null}
      {unverifiedWarning ? (
        <div className="break-words rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {toFriendlyMessage(unverifiedWarning)}
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {dishes.map((dish) => {
          const quantity = getCartDishQuantity(cart, dish.dish_id);
          const isBusy = busyDishId === dish.dish_id;
          const errMsg = cardErrors[dish.dish_id];
          const allergens = dish.allergens ?? [];
          const isBlockedByProfile = dish.allowed_for_profile === false;

          return (
            <article
              key={`${dish.restaurant_id}-${dish.dish_id}`}
              className="flex min-w-0 flex-col rounded-xl border border-orange-100 bg-white p-3 shadow-xs transition hover:border-orange-200"
            >
              <DishImage
                name={dish.name}
                cuisine={dish.cuisine}
                imageUrl={dish.image_url}
              />

              <div className="mt-2.5 flex min-w-0 items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <h3 className="flex min-w-0 items-start gap-1.5 text-sm font-semibold text-gray-900">
                    <span className="mt-0.5 shrink-0">
                      <VegDot vegType={dish.veg_type} />
                    </span>
                    <span className="break-words">{dish.name}</span>
                  </h3>
                  <p className="break-words text-sm text-gray-500">
                    {dish.restaurant_name}
                  </p>
                </div>
                <span
                  className={`shrink-0 text-sm font-bold ${
                    dish.over_budget ? "text-[#e06a0a]" : "text-gray-900"
                  }`}
                >
                  ₹{dish.price}
                </span>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-sm text-gray-600">
                {typeof dish.rating === "number" ? (
                  <span
                    aria-label={`Dish rating ${dish.rating.toFixed(1)}`}
                    className="rounded-full bg-green-50 px-2 py-0.5 text-xs font-semibold text-green-800"
                  >
                    ★ {dish.rating.toFixed(1)}
                  </span>
                ) : null}
                {typeof dish.restaurant_rating === "number" ? (
                  <span
                    aria-label={`Restaurant rating ${dish.restaurant_rating.toFixed(1)}`}
                    className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-700"
                  >
                    Rest. ★ {dish.restaurant_rating.toFixed(1)}
                  </span>
                ) : null}
                {dish.over_budget ? (
                  <span className="max-w-full break-words rounded-full border border-orange-300 bg-orange-100 px-2 py-0.5 text-xs font-semibold text-[#c25400]">
                    Over your limit
                  </span>
                ) : null}
                {typeof dish.eta_minutes === "number" ? (
                  <span className="rounded-full bg-orange-50 px-2 py-0.5 text-xs font-medium text-orange-800">
                    {dish.eta_minutes} min
                  </span>
                ) : null}
                {typeof dish.spice_level === "number" && dish.spice_level > 0 ? (
                  <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700">
                    {"🌶".repeat(Math.min(dish.spice_level, 5))}
                  </span>
                ) : null}
                {allergens.length > 0 ? (
                  <span className="max-w-full break-words rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800">
                    Contains: {allergens.join(", ")}
                  </span>
                ) : null}
              </div>

              {isBlockedByProfile && dish.safety_reasons?.length ? (
                <p className="mt-2 break-words rounded-lg bg-red-50 px-2.5 py-1.5 text-sm font-medium text-red-700">
                  {dish.safety_reasons[0]}
                </p>
              ) : null}

              {errMsg ? (
                <p
                  role="alert"
                  className="mt-2 break-words rounded-lg bg-red-50 px-2.5 py-1.5 text-sm font-medium text-red-700"
                >
                  {errMsg}
                </p>
              ) : null}

              <div className="mt-auto pt-3">
                {quantity === 0 ? (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleAdd(dish.dish_id)}
                    className="min-h-11 w-full rounded-lg border border-[#fc8019] bg-orange-50 py-2 text-sm font-semibold text-[#e06a0a] transition hover:bg-[#fc8019] hover:text-white disabled:opacity-60"
                  >
                    {isBusy ? "Adding..." : "Add"}
                  </button>
                ) : (
                  <div className="flex min-h-11 items-center justify-between rounded-lg border border-[#fc8019] bg-orange-50 px-1.5 py-1">
                    <button
                      type="button"
                      disabled={isBusy}
                      aria-label={`Decrease quantity of ${dish.name}`}
                      onClick={() => void handleStep(dish.dish_id, quantity - 1)}
                      className="h-11 w-11 rounded bg-white text-base font-bold text-[#e06a0a] shadow-2xs hover:bg-orange-100 disabled:opacity-50"
                    >
                      -
                    </button>
                    <span className="text-sm font-bold text-gray-900">
                      {isBusy ? "..." : quantity}
                    </span>
                    <button
                      type="button"
                      disabled={isBusy || quantity >= 50}
                      aria-label={`Increase quantity of ${dish.name}`}
                      onClick={() => void handleStep(dish.dish_id, quantity + 1)}
                      className="h-11 w-11 rounded bg-[#fc8019] text-base font-bold text-white shadow-2xs hover:bg-[#e06a0a] disabled:opacity-50"
                    >
                      +
                    </button>
                  </div>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
