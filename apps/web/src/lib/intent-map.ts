export interface VagueIntentMapping {
  cuisine: string;
  label: string;
  heading: string;
  keywords: readonly string[];
}

// Built strictly from real cuisines and dish names in data/restaurants.json & data/dishes.json.
// Exact cuisines in dataset: Biryani, Chinese, Desserts, Healthy, North Indian, Seafood, South Indian, Street Food.
// There are no drinks in the dataset, so there is intentionally no "drink" mapping.
const DESSERTS_INTENT: VagueIntentMapping = {
  cuisine: "Desserts",
  label: "Desserts",
  heading: "Desserts you might like",
  keywords: [
    "Rasmalai",
    "Gulab Jamun",
    "Chocolate Brownie",
    "Fruit Custard",
    "Peanut Chikki",
  ],
};

const STREET_FOOD_INTENT: VagueIntentMapping = {
  cuisine: "Street Food",
  label: "Street Food",
  heading: "Street Food you might like",
  keywords: ["Pav Bhaji", "Vada Pav", "Pani Puri", "Dabeli", "Bhel Puri"],
};

const HEALTHY_INTENT: VagueIntentMapping = {
  cuisine: "Healthy",
  label: "Healthy",
  heading: "Healthy options you might like",
  keywords: [
    "Sprouts Chaat",
    "Paneer Tikka Salad",
    "Millet Khichdi",
    "Grilled Chicken Bowl",
  ],
};

// Whole-phrase, case-insensitive lookup only.
// Intentionally excludes "light" or "chaat" alone so dish/restaurant names like
// "sweet corn soup" or "chaat hub" never accidentally trigger intent mapping.
const INTENT_MAP: ReadonlyMap<string, VagueIntentMapping> = new Map([
  ["sweet", DESSERTS_INTENT],
  ["dessert", DESSERTS_INTENT],
  ["desserts", DESSERTS_INTENT],
  ["mithai", DESSERTS_INTENT],
  ["something sweet", DESSERTS_INTENT],
  ["meetha", DESSERTS_INTENT],
  ["snack", STREET_FOOD_INTENT],
  ["snacks", STREET_FOOD_INTENT],
  ["evening snack", STREET_FOOD_INTENT],
  ["street food", STREET_FOOD_INTENT],
  ["healthy", HEALTHY_INTENT],
  ["healthy food", HEALTHY_INTENT],
  ["salad", HEALTHY_INTENT],
  ["diet food", HEALTHY_INTENT],
]);

function normalizeQuery(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, " ");
}

export function resolveVagueIntent(query: string): VagueIntentMapping | null {
  const normalized = normalizeQuery(query);
  if (!normalized) {
    return null;
  }
  return INTENT_MAP.get(normalized) ?? null;
}

/**
 * Builds args for the intent-mapped search: drops `q`, sets `cuisine` to the
 * mapped real cuisine, and preserves all safety/price filters from the call.
 */
export function buildIntentMappedArgs(
  originalArgs: unknown,
  intent: VagueIntentMapping,
): Record<string, unknown> {
  const rec =
    typeof originalArgs === "object" &&
    originalArgs !== null &&
    !Array.isArray(originalArgs)
      ? (originalArgs as Record<string, unknown>)
      : {};

  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rec)) {
    if (key === "q" || key === "cuisine") {
      continue;
    }
    next[key] = value;
  }
  next.cuisine = intent.cuisine;
  return next;
}
