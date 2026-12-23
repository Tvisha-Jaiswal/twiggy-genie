export const MAX_SEARCH_CALLS_PER_TURN = 3;
export const SEARCH_LIMIT_NOTE =
  "Search limit reached for this message. Answer using the results you already have";

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

export function getMaxPriceFromArgs(args: unknown): number | null {
  const rec = asRecord(args);
  if (!rec) {
    return null;
  }
  const value = rec.maxPrice;
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value;
  }
  return null;
}

export function stripMaxPrice(args: unknown): Record<string, unknown> {
  const rec = asRecord(args);
  if (!rec) {
    return {};
  }
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rec)) {
    if (key === "maxPrice") {
      continue;
    }
    copy[key] = value;
  }
  return copy;
}

export function hasDishTierMatch(result: unknown): boolean {
  const rec = asRecord(result);
  if (!rec || !Array.isArray(rec.results)) {
    return false;
  }
  return rec.results.some((entry) => {
    const item = asRecord(entry);
    return item !== null && item.match_type === "dish";
  });
}

export function buildRelaxedSearchResult(
  originalArgs: unknown,
  maxPrice: number,
  secondTrimmedResult: unknown,
): Record<string, unknown> | null {
  const rec = asRecord(secondTrimmedResult);
  if (!rec || "error" in rec || !Array.isArray(rec.results)) {
    return null;
  }

  const dishMatches = rec.results
    .map(asRecord)
    .filter((item): item is Record<string, unknown> => item !== null && item.match_type === "dish")
    .map((item) => ({
      ...item,
      over_budget: true,
      budget_limit: maxPrice,
    }));

  if (dishMatches.length === 0) {
    return null;
  }

  const argRec = asRecord(originalArgs);
  const query =
    argRec && typeof argRec.q === "string" && argRec.q.trim()
      ? argRec.q.trim()
      : undefined;

  return {
    ...rec,
    count: dishMatches.length,
    results: dishMatches,
    relaxed_price: true,
    budget_limit: maxPrice,
    ...(query ? { query } : {}),
    note: "relaxed_price: true",
  };
}

export function buildSearchLimitResult(): Record<string, unknown> {
  return {
    count: 0,
    results: [],
    unverified_allergens: [],
    warning: null,
    search_limit_reached: true,
    note: SEARCH_LIMIT_NOTE,
  };
}

export function getQueryFromArgs(args: unknown): string {
  const rec = asRecord(args);
  if (!rec || typeof rec.q !== "string") {
    return "";
  }
  return rec.q.trim();
}

/**
 * Builds a plain no-q search payload for the same profile while keeping any
 * stricter diet or allergen constraints sent in the current call.
 */
export function buildNoQArgs(args: unknown): Record<string, unknown> {
  const rec = asRecord(args);
  const next: Record<string, unknown> = {};
  if (!rec) {
    return next;
  }
  if (typeof rec.diet === "string" && rec.diet.trim()) {
    next.diet = rec.diet.trim();
  }
  if (Array.isArray(rec.allergens) && rec.allergens.length > 0) {
    next.allergens = rec.allergens;
  }
  return next;
}

export interface NoMatchAlternative {
  name: string;
  restaurant_name: string;
  cuisine?: string;
  price?: number;
  eta_minutes?: number;
}

export function extractNoMatchAlternatives(
  noQTrimmedResult: unknown,
  maxItems: number = 3,
): NoMatchAlternative[] {
  const rec = asRecord(noQTrimmedResult);
  if (!rec || "error" in rec || !Array.isArray(rec.results)) {
    return [];
  }

  const picked: NoMatchAlternative[] = [];
  const seenKeys = new Set<string>();

  for (const entry of rec.results) {
    const item = asRecord(entry);
    if (!item) continue;
    const name = typeof item.name === "string" ? item.name.trim() : "";
    const restaurantName =
      typeof item.restaurant_name === "string" ? item.restaurant_name.trim() : "";
    if (!name || !restaurantName) continue;

    const dedupKey = `${restaurantName.toLowerCase()}::${name.toLowerCase()}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    picked.push({
      name,
      restaurant_name: restaurantName,
      ...(typeof item.cuisine === "string" && item.cuisine.trim()
        ? { cuisine: item.cuisine.trim() }
        : {}),
      ...(typeof item.price === "number" ? { price: item.price } : {}),
      ...(typeof item.eta_minutes === "number" ? { eta_minutes: item.eta_minutes } : {}),
    });

    if (picked.length >= maxItems) {
      break;
    }
  }

  return picked;
}

export function buildNoMatchSearchResult(
  originalArgs: unknown,
  strictTrimmedResult: unknown,
  alternatives: readonly NoMatchAlternative[],
): Record<string, unknown> {
  const rec = asRecord(strictTrimmedResult) ?? {};
  const query = getQueryFromArgs(originalArgs);

  return {
    count: 0,
    unverified_allergens: Array.isArray(rec.unverified_allergens)
      ? rec.unverified_allergens
      : [],
    warning: typeof rec.warning === "string" ? rec.warning : null,
    no_match: true,
    ...(query ? { no_match_query: query } : {}),
    no_match_alternatives: alternatives.slice(0, 3),
    note: `No dish matched "${query}". Say nothing matched in the user's city and offer up to 3 concrete alternatives from no_match_alternatives. Do not show cuisine or restaurant-only matches unless the user asks for them.`,
    results: [],
  };
}

export interface SearchTurnController {
  canCallSearch(): boolean;
  recordSearchCall(): number;
  canRelax(): boolean;
  markRelaxedUsed(): void;
  getSearchCount(): number;
  hasRelaxedUsed(): boolean;
}

export function createSearchTurnController(
  maxSearches: number = MAX_SEARCH_CALLS_PER_TURN,
): SearchTurnController {
  let searchCount = 0;
  let relaxedUsed = false;

  return {
    canCallSearch() {
      return searchCount < maxSearches;
    },
    recordSearchCall() {
      searchCount += 1;
      return searchCount;
    },
    canRelax() {
      return !relaxedUsed && searchCount < maxSearches;
    },
    markRelaxedUsed() {
      relaxedUsed = true;
    },
    getSearchCount() {
      return searchCount;
    },
    hasRelaxedUsed() {
      return relaxedUsed;
    },
  };
}
