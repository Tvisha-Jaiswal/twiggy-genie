import type { Response } from "express";
import { z } from "zod";
import type { AuthenticatedRequest, PublicUser } from "./auth.js";
import { now as clockNow } from "./clock.js";
import { sanitizeImageUrl } from "./commerce/image.js";
import { prisma } from "./db.js";
import {
  averageCoordinates,
  calculateEtaMinutes,
  haversineKm,
  resolveEffectiveUserCoords,
} from "./geo.js";
import { isWithinOpenHours } from "./hours.js";
import {
  buildUnverifiedAllergenWarning,
  classifyAllergens,
  hasBlockedAllergen,
  matchesDiet,
  mergeAllergens,
  stricterDiet,
  type Diet,
} from "./safety/index.js";

const MAX_RESULTS = 20;

function firstString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

const optionalTrimmedString = z.preprocess(
  firstString,
  z.string().min(1).optional(),
);

function parseOptionalNumber(value: unknown): unknown {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") {
      return undefined;
    }
    return Number(trimmed);
  }
  return value;
}

const optionalNumber = (schema: z.ZodNumber) =>
  z.preprocess(parseOptionalNumber, schema.optional());

function parseAllergensParam(value: unknown): string[] | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  const rawItems = Array.isArray(value) ? value : [value];
  const parsed: string[] = [];

  for (const item of rawItems) {
    if (typeof item !== "string") {
      return item as never;
    }
    for (const part of item.split(",")) {
      const trimmed = part.trim();
      if (trimmed.length > 0) {
        parsed.push(trimmed);
      }
    }
  }

  return parsed;
}

export const searchQuerySchema = z.object({
  q: optionalTrimmedString,
  cuisine: optionalTrimmedString,
  diet: z.preprocess(
    (value) => (typeof value === "string" ? value.trim().toLowerCase() || undefined : value),
    z.enum(["veg", "jain", "eggetarian", "nonveg"]).optional(),
  ),
  allergens: z.preprocess(
    parseAllergensParam,
    z.array(z.string()).default([]),
  ),
  maxPrice: optionalNumber(z.number().finite().min(0)),
  minRating: optionalNumber(z.number().finite().min(0).max(5)),
  minSpice: optionalNumber(z.number().int().min(0).max(5)),
  maxEta: optionalNumber(z.number().finite().min(0)),
});

export type SearchQuery = z.infer<typeof searchQuerySchema>;

export interface EffectiveSearchParams {
  city: string;
  lat: number | null;
  lng: number | null;
  q?: string;
  cuisine?: string;
  diet: Diet;
  allergens: string[];
  maxPrice?: number;
  minRating?: number;
  minSpice?: number;
  maxEta?: number;
}

export function resolveMaxPrice(
  profileBudget: number | null | undefined,
  requestMaxPrice?: number,
): number | undefined {
  if (requestMaxPrice !== undefined) {
    return requestMaxPrice;
  }
  return profileBudget ?? undefined;
}

export function resolveEffectiveSearchParams(
  profile: Pick<PublicUser, "city" | "lat" | "lng" | "diet" | "allergens" | "budget">,
  query: SearchQuery,
): EffectiveSearchParams {
  return {
    city: profile.city,
    lat: profile.lat,
    lng: profile.lng,
    q: query.q,
    cuisine: query.cuisine,
    diet: stricterDiet(profile.diet, query.diet),
    allergens: mergeAllergens(profile.allergens, query.allergens),
    maxPrice: resolveMaxPrice(profile.budget, query.maxPrice),
    minRating: query.minRating,
    minSpice: query.minSpice,
    maxEta: query.maxEta,
  };
}

export interface SearchDishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
  image_url?: string | null;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    lat: number;
    lng: number;
    rating: number;
    open_hours: string;
    is_open: boolean;
    price_band: number;
  };
}

export type SearchMatchType = "dish" | "cuisine" | "restaurant";

const MATCH_TYPE_RANK: Record<SearchMatchType, number> = {
  dish: 0,
  cuisine: 1,
  restaurant: 2,
};

export interface SearchResultItem {
  dish_id: string;
  restaurant_id: string;
  name: string;
  restaurant_name: string;
  city: string;
  cuisine: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
  restaurant_rating: number;
  price_band: number;
  open_hours: string;
  distance_km: number;
  eta_minutes: number;
  image_url: string | null;
  match_type: SearchMatchType;
}

export function buildSearchResponse(
  dishes: readonly SearchDishRow[],
  cityRestaurants: readonly { lat: number; lng: number }[],
  params: EffectiveSearchParams,
  now: Date = clockNow(),
) {
  const cityCentre = averageCoordinates(cityRestaurants);
  const savedCoords =
    params.lat !== null && params.lng !== null
      ? { lat: params.lat, lng: params.lng }
      : null;
  const userLocation = resolveEffectiveUserCoords(savedCoords, cityCentre);

  const classifiedAllergens = classifyAllergens(params.allergens);
  const warning = buildUnverifiedAllergenWarning(classifiedAllergens.unverified);

  const qLower = params.q?.toLowerCase();
  const cuisineLower = params.cuisine?.toLowerCase();

  const matches: SearchResultItem[] = [];

  if (userLocation) {
    for (const dish of dishes) {
      const restaurant = dish.restaurant;

      if (!restaurant.is_open || !isWithinOpenHours(restaurant.open_hours, now)) {
        continue;
      }

      if (cuisineLower && restaurant.cuisine.toLowerCase() !== cuisineLower) {
        continue;
      }

      let matchType: SearchMatchType = "dish";
      if (qLower) {
        if (dish.name.toLowerCase().includes(qLower)) {
          matchType = "dish";
        } else if (restaurant.cuisine.toLowerCase().includes(qLower)) {
          matchType = "cuisine";
        } else if (restaurant.name.toLowerCase().includes(qLower)) {
          matchType = "restaurant";
        } else {
          continue;
        }
      }

      if (!matchesDiet(dish, params.diet)) {
        continue;
      }

      if (hasBlockedAllergen(dish, classifiedAllergens)) {
        continue;
      }

      if (params.maxPrice !== undefined && dish.price > params.maxPrice) {
        continue;
      }

      if (params.minRating !== undefined && dish.rating < params.minRating) {
        continue;
      }

      if (params.minSpice !== undefined && dish.spice_level < params.minSpice) {
        continue;
      }

      const distanceKm = haversineKm(userLocation, {
        lat: restaurant.lat,
        lng: restaurant.lng,
      });
      const etaMinutes = calculateEtaMinutes(dish.prep_minutes, userLocation, {
        lat: restaurant.lat,
        lng: restaurant.lng,
      });

      if (params.maxEta !== undefined && etaMinutes > params.maxEta) {
        continue;
      }

      matches.push({
        dish_id: dish.id,
        restaurant_id: restaurant.id,
        name: dish.name,
        restaurant_name: restaurant.name,
        city: restaurant.city,
        cuisine: restaurant.cuisine,
        veg_type: dish.veg_type,
        jain_friendly: dish.jain_friendly,
        spice_level: dish.spice_level,
        allergens: dish.allergens,
        price: dish.price,
        prep_minutes: dish.prep_minutes,
        rating: dish.rating,
        restaurant_rating: restaurant.rating,
        price_band: restaurant.price_band,
        open_hours: restaurant.open_hours,
        distance_km: Number(distanceKm.toFixed(2)),
        eta_minutes: etaMinutes,
        image_url: sanitizeImageUrl(dish.image_url),
        match_type: matchType,
      });
    }
  }

  // Rank before applying MAX_RESULTS so dish matches are never crowded out by restaurant-only matches.
  matches.sort((a, b) => {
    const tierDiff = MATCH_TYPE_RANK[a.match_type] - MATCH_TYPE_RANK[b.match_type];
    if (tierDiff !== 0) return tierDiff;
    if (b.rating !== a.rating) return b.rating - a.rating;
    if (a.eta_minutes !== b.eta_minutes) return a.eta_minutes - b.eta_minutes;
    if (a.price !== b.price) return a.price - b.price;
    return a.dish_id.localeCompare(b.dish_id);
  });

  const results = matches.slice(0, MAX_RESULTS);

  return {
    count: results.length,
    unverified_allergens: classifiedAllergens.unverified,
    warning,
    results,
  };
}

export interface SearchOptions {
  now?: () => Date;
}

export async function searchDishes(
  user: Pick<PublicUser, "city" | "lat" | "lng" | "diet" | "allergens" | "budget">,
  query: SearchQuery,
  options: SearchOptions = {},
) {
  const params = resolveEffectiveSearchParams(user, query);
  const classifiedAllergens = classifyAllergens(params.allergens);
  const now = (options.now ?? clockNow)();

  const [cityRestaurants, dishes] = await Promise.all([
    prisma.restaurant.findMany({
      where: {
        city: { equals: params.city, mode: "insensitive" },
      },
      select: {
        lat: true,
        lng: true,
      },
    }),
    prisma.dish.findMany({
      where: {
        ...(params.diet === "veg" ? { veg_type: "veg" } : {}),
        ...(params.diet === "jain" ? { veg_type: "veg", jain_friendly: true } : {}),
        ...(params.diet === "eggetarian" ? { veg_type: { in: ["veg", "egg"] } } : {}),
        ...(classifiedAllergens.tracked.length > 0
          ? { NOT: { allergens: { hasSome: classifiedAllergens.tracked } } }
          : {}),
        ...(params.maxPrice !== undefined ? { price: { lte: params.maxPrice } } : {}),
        ...(params.minRating !== undefined ? { rating: { gte: params.minRating } } : {}),
        ...(params.minSpice !== undefined ? { spice_level: { gte: params.minSpice } } : {}),
        ...(params.q
          ? {
              OR: [
                { name: { contains: params.q, mode: "insensitive" } },
                { restaurant: { cuisine: { contains: params.q, mode: "insensitive" } } },
                { restaurant: { name: { contains: params.q, mode: "insensitive" } } },
              ],
            }
          : {}),
        restaurant: {
          city: { equals: params.city, mode: "insensitive" },
          is_open: true,
          ...(params.cuisine
            ? { cuisine: { equals: params.cuisine, mode: "insensitive" } }
            : {}),
        },
      },
      select: {
        id: true,
        restaurant_id: true,
        name: true,
        veg_type: true,
        jain_friendly: true,
        spice_level: true,
        allergens: true,
        price: true,
        prep_minutes: true,
        rating: true,
        image_url: true,
        restaurant: {
          select: {
            id: true,
            name: true,
            city: true,
            cuisine: true,
            lat: true,
            lng: true,
            rating: true,
            open_hours: true,
            is_open: true,
            price_band: true,
          },
        },
      },
    }),
  ]);

  return buildSearchResponse(dishes, cityRestaurants, params, now);
}

export async function handleSearch(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  if (!req.user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const parsed = searchQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid search query",
      details: parsed.error.issues,
    });
    return;
  }

  const response = await searchDishes(req.user, parsed.data);
  res.json(response);
}
