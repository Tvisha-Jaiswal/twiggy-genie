export const TRACKED_ALLERGENS = [
  "peanut",
  "tree_nut",
  "dairy",
  "gluten",
  "soy",
  "egg",
  "shellfish",
] as const;

export type TrackedAllergen = (typeof TRACKED_ALLERGENS)[number];
export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";

const DIET_STRICTNESS: Record<Diet, number> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3,
};

export function isDiet(value: string): value is Diet {
  return value === "veg" || value === "jain" || value === "eggetarian" || value === "nonveg";
}

export function stricterDiet(profileDiet: Diet, requestDiet?: Diet): Diet {
  if (!requestDiet) {
    return profileDiet;
  }

  return DIET_STRICTNESS[requestDiet] > DIET_STRICTNESS[profileDiet]
    ? requestDiet
    : profileDiet;
}

export function mergeAllergens(
  profileAllergens: readonly string[],
  requestAllergens: readonly string[] = [],
): string[] {
  const merged = new Set<string>();
  for (const item of [...profileAllergens, ...requestAllergens]) {
    const normalized = normalizeAllergenTerm(item);
    if (normalized) {
      merged.add(normalized);
    }
  }
  return [...merged];
}

export interface DishSafetyFields {
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  allergens: readonly string[];
}

export interface ClassifiedAllergens {
  tracked: TrackedAllergen[];
  unverified: string[];
}

const ALLERGEN_ALIASES: Record<string, TrackedAllergen> = {
  peanut: "peanut",
  peanuts: "peanut",
  groundnut: "peanut",
  groundnuts: "peanut",
  tree_nut: "tree_nut",
  "tree nut": "tree_nut",
  "tree nuts": "tree_nut",
  treenut: "tree_nut",
  treenuts: "tree_nut",
  cashew: "tree_nut",
  cashews: "tree_nut",
  almond: "tree_nut",
  almonds: "tree_nut",
  dairy: "dairy",
  milk: "dairy",
  gluten: "gluten",
  wheat: "gluten",
  soy: "soy",
  soya: "soy",
  egg: "egg",
  eggs: "egg",
  shellfish: "shellfish",
  prawn: "shellfish",
  prawns: "shellfish",
};

export function normalizeAllergenTerm(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, " ");
}

export function resolveTrackedAllergen(raw: string): TrackedAllergen | null {
  const normalized = normalizeAllergenTerm(raw);
  return ALLERGEN_ALIASES[normalized] ?? null;
}

export function classifyAllergens(rawAllergens: readonly string[]): ClassifiedAllergens {
  const trackedSet = new Set<TrackedAllergen>();
  const unverifiedSet = new Set<string>();

  for (const raw of rawAllergens) {
    const normalized = normalizeAllergenTerm(raw);
    if (!normalized) {
      continue;
    }

    const mapped = ALLERGEN_ALIASES[normalized];
    if (mapped) {
      trackedSet.add(mapped);
    } else {
      unverifiedSet.add(normalized);
    }
  }

  return {
    tracked: [...trackedSet],
    unverified: [...unverifiedSet],
  };
}

export function buildUnverifiedAllergenWarning(unverified: readonly string[]): string | null {
  if (unverified.length === 0) {
    return null;
  }

  return `Our allergen data only tracks ${TRACKED_ALLERGENS.join(", ")}. We cannot confirm these dishes are free of: ${unverified.join(", ")}. Dishes whose names contain those terms were excluded.`;
}

export function matchesDiet(
  dish: Pick<DishSafetyFields, "veg_type" | "jain_friendly">,
  diet?: Diet,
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

  return false;
}

export function hasBlockedAllergen(
  dish: Pick<DishSafetyFields, "name" | "allergens">,
  blocked: ClassifiedAllergens,
): boolean {
  if (blocked.tracked.length === 0 && blocked.unverified.length === 0) {
    return false;
  }

  const trackedSet = new Set<string>(blocked.tracked);
  const dishAllergensNormalized = dish.allergens.map(normalizeAllergenTerm);

  for (const allergen of dishAllergensNormalized) {
    const mapped = ALLERGEN_ALIASES[allergen] ?? allergen;
    if (trackedSet.has(mapped)) {
      return true;
    }
  }

  const dishNameLower = dish.name.toLowerCase();
  for (const term of blocked.unverified) {
    if (dishNameLower.includes(term) || dishAllergensNormalized.includes(term)) {
      return true;
    }
  }

  return false;
}

export function isDishAllowed(
  dish: DishSafetyFields,
  options: { diet?: Diet; allergens?: readonly string[] },
): boolean {
  if (!matchesDiet(dish, options.diet)) {
    return false;
  }

  const blocked = classifyAllergens(options.allergens ?? []);
  return !hasBlockedAllergen(dish, blocked);
}
