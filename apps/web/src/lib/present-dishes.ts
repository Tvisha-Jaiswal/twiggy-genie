export const MAX_PRESENTED_DISHES = 6;

export type DietConstraint = "veg" | "jain" | "eggetarian" | "nonveg";

export interface PresentableDish {
  dish_id: string;
  restaurant_id: string;
  name: string;
  restaurant_name: string;
  veg_type: string;
  price: number;
  eta_minutes?: number;
  rating?: number;
  restaurant_rating?: number;
  spice_level?: number;
  allergens?: string[];
  cuisine?: string;
  image_url?: string | null;
  jain_friendly?: boolean;
  match_type?: "dish" | "cuisine" | "restaurant";
  over_budget?: boolean;
  budget_limit?: number;
  allowed_for_profile?: boolean;
  safety_reasons?: string[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

/**
 * Extracts a strict diet filter explicitly requested in the latest user message
 * (e.g. "highest rated veg biryani" -> "veg").
 */
export function detectRequestedDietFromText(text: string): DietConstraint | null {
  const lower = text.toLowerCase();
  if (!lower.trim()) {
    return null;
  }

  // Check jain first (stricter than veg).
  if (/\bjain\b/.test(lower)) {
    return "jain";
  }

  // Explicitly asking for non-veg should not trigger a veg filter.
  const asksNonVeg = /\bnon[\s-]?veg\b|\bchicken\b|\bmutton\b|\bfish\b|\bprawn\b/.test(lower);
  if (asksNonVeg) {
    return null;
  }

  if (/\bveg\b|\bvegetarian\b/.test(lower)) {
    return "veg";
  }

  if (/\beggetarian\b/.test(lower)) {
    return "eggetarian";
  }

  return null;
}

export function dishMatchesDietConstraint(
  dish: Pick<PresentableDish, "veg_type" | "jain_friendly">,
  diet: DietConstraint | null,
): boolean {
  if (!diet || diet === "nonveg") {
    return true;
  }
  const vegType = dish.veg_type.trim().toLowerCase();
  if (diet === "veg") {
    return vegType === "veg";
  }
  if (diet === "jain") {
    return vegType === "veg" && dish.jain_friendly === true;
  }
  if (diet === "eggetarian") {
    return vegType === "veg" || vegType === "egg";
  }
  return true;
}

export function isDishSafeToPresent(
  dish: PresentableDish,
  requestedDiet: DietConstraint | null,
): boolean {
  if (dish.allowed_for_profile === false) {
    return false;
  }
  if (!dishMatchesDietConstraint(dish, requestedDiet)) {
    return false;
  }
  return true;
}

function normalizeSearchDish(raw: Record<string, unknown>): PresentableDish | null {
  const dishId = typeof raw.dish_id === "string" ? raw.dish_id.trim() : "";
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!dishId || !name) {
    return null;
  }

  const mt =
    raw.match_type === "dish" ||
    raw.match_type === "cuisine" ||
    raw.match_type === "restaurant"
      ? raw.match_type
      : undefined;

  return {
    dish_id: dishId,
    restaurant_id: String(raw.restaurant_id ?? ""),
    name,
    restaurant_name: String(raw.restaurant_name ?? ""),
    veg_type: String(raw.veg_type ?? "veg"),
    price: Number(raw.price ?? 0),
    ...(typeof raw.eta_minutes === "number" ? { eta_minutes: raw.eta_minutes } : {}),
    ...(typeof raw.rating === "number" ? { rating: raw.rating } : {}),
    ...(typeof raw.restaurant_rating === "number"
      ? { restaurant_rating: raw.restaurant_rating }
      : {}),
    ...(typeof raw.spice_level === "number" ? { spice_level: raw.spice_level } : {}),
    ...(Array.isArray(raw.allergens) ? { allergens: raw.allergens as string[] } : {}),
    ...(typeof raw.cuisine === "string" ? { cuisine: raw.cuisine } : {}),
    ...(raw.image_url !== undefined
      ? { image_url: typeof raw.image_url === "string" ? raw.image_url : null }
      : {}),
    ...(typeof raw.jain_friendly === "boolean" ? { jain_friendly: raw.jain_friendly } : {}),
    ...(mt ? { match_type: mt } : {}),
    ...(raw.over_budget === true ? { over_budget: true } : {}),
    ...(typeof raw.budget_limit === "number" ? { budget_limit: raw.budget_limit } : {}),
  };
}

function normalizeMenuDish(
  raw: Record<string, unknown>,
  restaurant: Record<string, unknown>,
): PresentableDish | null {
  const dishId = typeof raw.dish_id === "string" ? raw.dish_id.trim() : "";
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!dishId || !name) {
    return null;
  }

  return {
    dish_id: dishId,
    restaurant_id: String(raw.restaurant_id ?? restaurant.id ?? ""),
    name,
    restaurant_name: String(restaurant.name ?? "Restaurant"),
    veg_type: String(raw.veg_type ?? "veg"),
    price: Number(raw.price ?? 0),
    ...(typeof raw.rating === "number" ? { rating: raw.rating } : {}),
    ...(typeof restaurant.rating === "number"
      ? { restaurant_rating: restaurant.rating }
      : {}),
    ...(typeof raw.spice_level === "number" ? { spice_level: raw.spice_level } : {}),
    ...(Array.isArray(raw.allergens) ? { allergens: raw.allergens as string[] } : {}),
    ...(typeof restaurant.cuisine === "string" ? { cuisine: restaurant.cuisine } : {}),
    ...(raw.image_url !== undefined
      ? { image_url: typeof raw.image_url === "string" ? raw.image_url : null }
      : {}),
    ...(typeof raw.jain_friendly === "boolean" ? { jain_friendly: raw.jain_friendly } : {}),
    ...(typeof raw.allowed_for_profile === "boolean"
      ? { allowed_for_profile: raw.allowed_for_profile }
      : {}),
    ...(Array.isArray(raw.safety_reasons)
      ? { safety_reasons: raw.safety_reasons as string[] }
      : {}),
  };
}

export interface DishCatalogTracker {
  recordToolResult(toolName: string, result: unknown): void;
  present(args: { dish_ids: readonly string[]; heading?: string }): PresentDishesResult;
  hasPresented(): boolean;
  size(): number;
}

export interface PresentDishesResult {
  heading: string | null;
  count: number;
  dishes: PresentableDish[];
  dropped_ids?: string[];
  already_presented?: boolean;
  note?: string;
}

/**
 * Tracks dishes seen in search_restaurants and get_menu during ONE turn.
 * Local present_dishes tool can only return dish IDs from this turn's catalog
 * that pass profile safety and the latest user message's diet constraint.
 */
export function createDishCatalogTracker(
  requestedDiet: DietConstraint | null = null,
): DishCatalogTracker {
  const catalog = new Map<string, PresentableDish>();
  let presented = false;

  return {
    recordToolResult(toolName, result) {
      const rec = asRecord(result);
      if (!rec || ("error" in rec && rec.error)) {
        return;
      }

      if (toolName === "search_restaurants" && Array.isArray(rec.results)) {
        for (const entry of rec.results) {
          const item = asRecord(entry);
          if (!item) continue;
          const dish = normalizeSearchDish(item);
          if (dish) {
            catalog.set(dish.dish_id, dish);
          }
        }
        return;
      }

      if (toolName === "get_menu" && Array.isArray(rec.dishes)) {
        const rest = asRecord(rec.restaurant) ?? {};
        for (const entry of rec.dishes) {
          const item = asRecord(entry);
          if (!item) continue;
          const dish = normalizeMenuDish(item, rest);
          if (dish) {
            catalog.set(dish.dish_id, dish);
          }
        }
      }
    },

    present({ dish_ids, heading }) {
      if (presented) {
        return {
          heading: null,
          count: 0,
          dishes: [],
          already_presented: true,
          note: "present_dishes was already called for this answer. Write your reply using the dishes already shown.",
        };
      }

      const selected: PresentableDish[] = [];
      const seen = new Set<string>();
      const dropped: string[] = [];

      for (const rawId of dish_ids) {
        const id = typeof rawId === "string" ? rawId.trim() : "";
        if (!id || seen.has(id)) {
          continue;
        }
        seen.add(id);

        const dish = catalog.get(id);
        if (!dish || !isDishSafeToPresent(dish, requestedDiet)) {
          dropped.push(id);
          continue;
        }

        if (selected.length < MAX_PRESENTED_DISHES) {
          selected.push(dish);
        }
      }

      presented = true;
      const cleanHeading =
        typeof heading === "string" && heading.trim() ? heading.trim() : null;

      return {
        heading: cleanHeading,
        count: selected.length,
        dishes: selected,
        ...(dropped.length > 0 ? { dropped_ids: dropped } : {}),
      };
    },

    hasPresented() {
      return presented;
    },

    size() {
      return catalog.size;
    },
  };
}
