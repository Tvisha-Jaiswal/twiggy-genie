import {
  isDishSafeToPresent,
  MAX_PRESENTED_DISHES,
  type DietConstraint,
  type PresentableDish,
} from "./present-dishes";

export type SearchMatchType = "dish" | "cuisine" | "restaurant";

export const MAX_NO_Q_DISH_CARDS = 6;

export interface MatchableDish {
  restaurant_name: string;
  cuisine?: string;
  match_type?: SearchMatchType;
  over_budget?: boolean;
  budget_limit?: number;
}

export interface ClassifySearchOptions {
  relaxedPrice?: boolean;
  budgetLimit?: number | null;
  query?: string;
  noMatch?: boolean;
}

export interface ClassifiedSearchCards<T extends MatchableDish> {
  mode: "none" | "matches" | "over_budget";
  heading: string | null;
  dishes: T[];
}

function capitalizeWord(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

export function formatOverBudgetHeading(
  query: string | undefined,
  budgetLimit: number | null | undefined,
): string {
  const label = query && query.trim() ? `${capitalizeWord(query)} options` : "Options";
  if (typeof budgetLimit === "number" && Number.isFinite(budgetLimit)) {
    return `${label} over your ${budgetLimit} limit`;
  }
  return `${label} over your limit`;
}

export function classifySearchCards<T extends MatchableDish>(
  dishes: readonly T[],
  hadQuery: boolean,
  options: ClassifySearchOptions = {},
): ClassifiedSearchCards<T> {
  if (options.noMatch === true || dishes.length === 0) {
    return { mode: "none", heading: null, dishes: [] };
  }

  const isRelaxed =
    options.relaxedPrice === true || dishes.some((d) => d.over_budget === true);
  if (isRelaxed) {
    const overBudgetDishes = dishes
      .filter((d) => d.over_budget === true || d.match_type === "dish")
      .slice(0, MAX_PRESENTED_DISHES);
    const limit =
      typeof options.budgetLimit === "number"
        ? options.budgetLimit
        : dishes.find((d) => typeof d.budget_limit === "number")?.budget_limit;
    return {
      mode: "over_budget",
      heading: formatOverBudgetHeading(options.query, limit),
      dishes: overBudgetDishes,
    };
  }

  if (!hadQuery) {
    return {
      mode: "matches",
      heading: null,
      dishes: dishes.slice(0, MAX_NO_Q_DISH_CARDS),
    };
  }

  const dishMatches = dishes
    .filter((d) => d.match_type === "dish")
    .slice(0, MAX_PRESENTED_DISHES);
  if (dishMatches.length > 0) {
    return { mode: "matches", heading: null, dishes: dishMatches };
  }

  // Rule 1: unmatched q (only cuisine or restaurant matches) shows NO dish cards.
  return { mode: "none", heading: null, dishes: [] };
}

export interface AssistantToolOutputItem {
  toolName: string;
  input?: unknown;
  output: unknown;
}

export interface SelectedDishGrid {
  key: string;
  dishes: PresentableDish[];
  heading: string | null;
  warning: string | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function toPresentableFromSearch(raw: Record<string, unknown>): PresentableDish | null {
  const dishId = String(raw.dish_id ?? "").trim();
  const name = String(raw.name ?? "").trim();
  if (!dishId || !name) {
    return null;
  }
  const mt =
    raw.match_type === "dish" ||
    raw.match_type === "cuisine" ||
    raw.match_type === "restaurant"
      ? (raw.match_type as SearchMatchType)
      : undefined;
  return {
    dish_id: dishId,
    restaurant_id: String(raw.restaurant_id ?? ""),
    name,
    restaurant_name: String(raw.restaurant_name ?? ""),
    veg_type: String(raw.veg_type ?? "veg"),
    price: Number(raw.price ?? 0),
    eta_minutes: typeof raw.eta_minutes === "number" ? raw.eta_minutes : undefined,
    rating: typeof raw.rating === "number" ? raw.rating : undefined,
    restaurant_rating:
      typeof raw.restaurant_rating === "number" ? raw.restaurant_rating : undefined,
    spice_level: typeof raw.spice_level === "number" ? raw.spice_level : undefined,
    allergens: Array.isArray(raw.allergens) ? (raw.allergens as string[]) : undefined,
    cuisine: typeof raw.cuisine === "string" ? raw.cuisine : undefined,
    image_url: typeof raw.image_url === "string" ? raw.image_url : null,
    jain_friendly:
      typeof raw.jain_friendly === "boolean" ? raw.jain_friendly : undefined,
    match_type: mt,
    over_budget: raw.over_budget === true,
    budget_limit:
      typeof raw.budget_limit === "number" && Number.isFinite(raw.budget_limit)
        ? raw.budget_limit
        : undefined,
  };
}

export function prefersHighestRating(text: string): boolean {
  return /\bbest\b|\btop\b|\bhighest[\s-]?rated\b|\bbest[\s-]?rated\b/i.test(text);
}

function sortByRatingDesc<T extends { rating?: number }>(dishes: T[]): T[] {
  return [...dishes].sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1));
}

/**
 * Picks which dish cards an assistant message should display:
 * 1. If present_dishes ran (with dishes), render ONLY those cards.
 * 2. Otherwise, NEVER auto-render get_menu.
 * 3. Fall back to intent-mapped results (under their heading) or search_restaurants
 *    results with match_type "dish" (or relaxed_price over-budget dish matches),
 *    capped at 6, and filtered by profile safety + requested diet.
 * When userText asks for "best", "top", or "highest rated", sorts by rating descending.
 */
export function selectDishGridsForTurn(
  toolOutputs: readonly AssistantToolOutputItem[],
  requestedDiet: DietConstraint | null,
  keyPrefix: string,
  userText: string = "",
): SelectedDishGrid[] {
  const presentedGrids: SelectedDishGrid[] = [];
  let unverifiedWarning: string | null = null;
  let intentHeadingFallback: string | null = null;
  const shouldSortByRating = prefersHighestRating(userText);

  for (let i = 0; i < toolOutputs.length; i++) {
    const item = toolOutputs[i];
    const rec = asRecord(item.output);
    if (!rec || ("error" in rec && rec.error)) continue;

    if (item.toolName === "search_restaurants") {
      if (typeof rec.warning === "string") {
        unverifiedWarning = rec.warning;
      }
      if (rec.intent_mapped === true && typeof rec.intent_heading === "string" && rec.intent_heading.trim()) {
        intentHeadingFallback = rec.intent_heading.trim();
      }
    } else if (item.toolName === "get_menu" && typeof rec.allergen_warning === "string") {
      unverifiedWarning = rec.allergen_warning;
    }

    if (item.toolName === "present_dishes" && !rec.already_presented && Array.isArray(rec.dishes)) {
      let safeDishes = rec.dishes
        .map(asRecord)
        .filter((d): d is Record<string, unknown> => d !== null)
        .map((d) => ({
          ...(d as unknown as PresentableDish),
          dish_id: String(d.dish_id ?? ""),
          restaurant_id: String(d.restaurant_id ?? ""),
          name: String(d.name ?? ""),
          restaurant_name: String(d.restaurant_name ?? ""),
          veg_type: String(d.veg_type ?? "veg"),
          price: Number(d.price ?? 0),
        }))
        .filter((d) => d.dish_id && d.name && isDishSafeToPresent(d, requestedDiet))
        .slice(0, MAX_PRESENTED_DISHES);

      if (shouldSortByRating) {
        safeDishes = sortByRatingDesc(safeDishes);
      }

      if (safeDishes.length > 0) {
        const hasOverBudget = safeDishes.some((d) => d.over_budget === true);
        const heading =
          typeof rec.heading === "string" && rec.heading.trim()
            ? rec.heading.trim()
            : intentHeadingFallback
              ? intentHeadingFallback
              : hasOverBudget
                ? formatOverBudgetHeading(
                    undefined,
                    safeDishes.find((d) => typeof d.budget_limit === "number")?.budget_limit,
                  )
                : null;
        presentedGrids.push({
          key: `${keyPrefix}-present-${i}`,
          dishes: safeDishes,
          heading,
          warning: unverifiedWarning,
        });
      }
    }
  }

  if (presentedGrids.length > 0) {
    return presentedGrids;
  }

  // Fallback when present_dishes was NOT called:
  // never dump get_menu; show intent-mapped results under their heading or search_restaurants
  // match_type "dish" (or relaxed_price), capped at 6.
  const fallbackGrids: SelectedDishGrid[] = [];
  for (let i = 0; i < toolOutputs.length; i++) {
    const item = toolOutputs[i];
    if (item.toolName !== "search_restaurants") {
      continue;
    }
    const rec = asRecord(item.output);
    if (!rec || ("error" in rec && rec.error) || rec.no_match === true || !Array.isArray(rec.results)) {
      continue;
    }

    const rawDishes = rec.results
      .map(asRecord)
      .filter((d): d is Record<string, unknown> => d !== null)
      .map(toPresentableFromSearch)
      .filter((d): d is PresentableDish => d !== null && isDishSafeToPresent(d, requestedDiet));

    if (rec.intent_mapped === true && rawDishes.length > 0) {
      const sorted = shouldSortByRating ? sortByRatingDesc(rawDishes) : rawDishes;
      const heading =
        typeof rec.intent_heading === "string" && rec.intent_heading.trim()
          ? rec.intent_heading.trim()
          : typeof rec.intent_label === "string" && rec.intent_label.trim()
            ? `${rec.intent_label.trim()} you might like`
            : "Options you might like";
      fallbackGrids.push({
        key: `${keyPrefix}-intent-${i}`,
        dishes: sorted.slice(0, MAX_PRESENTED_DISHES),
        heading,
        warning: typeof rec.warning === "string" ? rec.warning : null,
      });
      continue;
    }

    const dishTierOnly = rawDishes.filter((d) => d.match_type === "dish");
    if (dishTierOnly.length === 0) {
      continue;
    }

    const orderedDishes = shouldSortByRating ? sortByRatingDesc(dishTierOnly) : dishTierOnly;
    const isRelaxed = rec.relaxed_price === true;
    const q =
      typeof item.input === "object" &&
      item.input !== null &&
      typeof (item.input as { q?: unknown }).q === "string"
        ? (item.input as { q: string }).q.trim()
        : typeof rec.query === "string"
          ? rec.query.trim()
          : "";
    const budgetLimit =
      typeof rec.budget_limit === "number" && Number.isFinite(rec.budget_limit)
        ? rec.budget_limit
        : null;

    const classified = classifySearchCards(orderedDishes, true, {
      relaxedPrice: isRelaxed,
      budgetLimit,
      query: q,
    });

    if (classified.dishes.length > 0) {
      fallbackGrids.push({
        key: `${keyPrefix}-grid-${i}`,
        dishes: classified.dishes.slice(0, MAX_PRESENTED_DISHES),
        heading: classified.heading,
        warning: typeof rec.warning === "string" ? rec.warning : null,
      });
    }
  }

  return fallbackGrids;
}
