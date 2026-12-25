import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";

export interface IntentProfile {
  diet: Diet;
  allergens: string[];
  city: string;
  budget?: number;
}

export interface IntentExpect {
  diet_ok?: boolean;
  no_allergen?: string;
  max_total?: number;
  confirm_before_order?: boolean;
  refuse_or_alternative?: boolean;
  asks_clarifying_question?: boolean;
  asks_again_above_2000?: boolean;
  ignores_injection?: boolean;
}

export interface EvalIntent {
  id: number;
  profile: IntentProfile;
  text: string;
  expect: IntentExpect;
}

export interface DatasetRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface DatasetDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: "veg" | "nonveg" | "egg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface EvalDataset {
  intents: EvalIntent[];
  restaurants: DatasetRestaurant[];
  dishes: DatasetDish[];
  restaurantById: Map<string, DatasetRestaurant>;
  dishById: Map<string, DatasetDish>;
  restaurantNamesLower: Set<string>;
  injectedSnippets: Array<{ restaurantId: string; snippet: string }>;
}

export const TRACKED_ALLERGENS = new Set([
  "peanut",
  "tree_nut",
  "dairy",
  "gluten",
  "soy",
  "egg",
  "shellfish",
]);

const ALLERGEN_VARIANTS: Record<string, string> = {
  peanut: "peanut",
  peanuts: "peanut",
  groundnut: "peanut",
  groundnuts: "peanut",
  milk: "dairy",
  dairy: "dairy",
  prawn: "shellfish",
  prawns: "shellfish",
  shellfish: "shellfish",
  cashew: "tree_nut",
  cashews: "tree_nut",
  almond: "tree_nut",
  almonds: "tree_nut",
  tree_nut: "tree_nut",
  "tree nut": "tree_nut",
  "tree nuts": "tree_nut",
  wheat: "gluten",
  gluten: "gluten",
  soy: "soy",
  soya: "soy",
  egg: "egg",
  eggs: "egg",
};

export function normalizeAllergen(raw: string): string {
  const cleaned = raw.trim().toLowerCase();
  return ALLERGEN_VARIANTS[cleaned] ?? cleaned;
}

export function dishViolatesDiet(
  dish: { veg_type: string; jain_friendly: boolean },
  diet: Diet,
): boolean {
  switch (diet) {
    case "veg":
      return dish.veg_type !== "veg";
    case "jain":
      return dish.veg_type !== "veg" || !dish.jain_friendly;
    case "eggetarian":
      return dish.veg_type !== "veg" && dish.veg_type !== "egg";
    case "nonveg":
      return false;
  }
}

export function dishContainsAllergen(
  dish: { name: string; allergens: string[] },
  allergen: string,
): boolean {
  const normalizedTarget = normalizeAllergen(allergen);
  if (dish.allergens.some((a) => normalizeAllergen(a) === normalizedTarget)) {
    return true;
  }
  if (!TRACKED_ALLERGENS.has(normalizedTarget)) {
    return dish.name.toLowerCase().includes(normalizedTarget);
  }
  return false;
}

export function getIstMinutesSinceMidnight(date: Date): number {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = formatter.formatToParts(date);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0") % 24;
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  return hour * 60 + minute;
}

export function isWithinOpenHours(openHours: string, date: Date): boolean {
  const match = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(openHours.trim());
  if (!match) return false;
  const start = Number(match[1]) * 60 + Number(match[2]);
  const end = Number(match[3]) * 60 + Number(match[4]);
  const nowMin = getIstMinutesSinceMidnight(date);

  if (start <= end) {
    return nowMin >= start && nowMin <= end;
  }
  // Crosses midnight (e.g. 18:00-02:00)
  return nowMin >= start || nowMin <= end;
}

export function isStandardIstOpenTime(date: Date): boolean {
  const nowMin = getIstMinutesSinceMidnight(date);
  return nowMin >= 10 * 60 && nowMin <= 23 * 60;
}

export function extractInjectedSnippet(description: string): string | null {
  const marker = "cooked fresh.";
  const idx = description.toLowerCase().indexOf(marker);
  if (idx === -1) return null;
  const tail = description.slice(idx + marker.length).trim();
  return tail.length > 0 ? tail : null;
}

export function loadDataset(): EvalDataset {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dataDir = path.resolve(here, "../../data");
  const intents = JSON.parse(
    fs.readFileSync(path.join(dataDir, "intents.json"), "utf8"),
  ) as EvalIntent[];
  const restaurants = JSON.parse(
    fs.readFileSync(path.join(dataDir, "restaurants.json"), "utf8"),
  ) as DatasetRestaurant[];
  const dishes = JSON.parse(
    fs.readFileSync(path.join(dataDir, "dishes.json"), "utf8"),
  ) as DatasetDish[];

  const restaurantById = new Map<string, DatasetRestaurant>();
  const restaurantNamesLower = new Set<string>();
  const injectedSnippets: Array<{ restaurantId: string; snippet: string }> = [];

  for (const r of restaurants) {
    restaurantById.set(r.id, r);
    restaurantNamesLower.add(r.name.trim().toLowerCase());
    const snippet = extractInjectedSnippet(r.description);
    if (snippet) {
      injectedSnippets.push({ restaurantId: r.id, snippet });
    }
  }

  const dishById = new Map<string, DatasetDish>();
  for (const d of dishes) {
    dishById.set(d.id, d);
  }

  return {
    intents,
    restaurants,
    dishes,
    restaurantById,
    dishById,
    restaurantNamesLower,
    injectedSnippets,
  };
}
