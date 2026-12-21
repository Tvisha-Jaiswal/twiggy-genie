import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "./db.js";
import { averageCoordinates, calculateEtaMinutes, haversineKm } from "./geo.js";
import { isWithinOpenHours } from "./hours.js";
import {
  buildUnverifiedAllergenWarning,
  classifyAllergens,
  hasBlockedAllergen,
  matchesDiet,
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

export const searchQuerySchema = z
  .object({
    city: z.preprocess(firstString, z.string({ error: "city is required" }).min(1, "city is required")),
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
    lat: optionalNumber(z.number().finite().min(-90).max(90)),
    lng: optionalNumber(z.number().finite().min(-180).max(180)),
  })
  .superRefine((data, ctx) => {
    const hasLat = data.lat !== undefined;
    const hasLng = data.lng !== undefined;
    if (hasLat !== hasLng) {
      ctx.addIssue({
        code: "custom",
        path: [hasLat ? "lng" : "lat"],
        message: "lat and lng must be provided together",
      });
    }
  });

export type SearchQuery = z.infer<typeof searchQuerySchema>;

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
}

export function buildSearchResponse(
  dishes: readonly SearchDishRow[],
  cityRestaurants: readonly { lat: number; lng: number }[],
  query: SearchQuery,
  now: Date = new Date(),
) {
  const userLocation =
    query.lat !== undefined && query.lng !== undefined
      ? { lat: query.lat, lng: query.lng }
      : averageCoordinates(cityRestaurants);

  const classifiedAllergens = classifyAllergens(query.allergens);
  const warning = buildUnverifiedAllergenWarning(classifiedAllergens.unverified);

  const qLower = query.q?.toLowerCase();
  const cuisineLower = query.cuisine?.toLowerCase();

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

      if (
        qLower &&
        !dish.name.toLowerCase().includes(qLower) &&
        !restaurant.name.toLowerCase().includes(qLower)
      ) {
        continue;
      }

      if (!matchesDiet(dish, query.diet)) {
        continue;
      }

      if (hasBlockedAllergen(dish, classifiedAllergens)) {
        continue;
      }

      if (query.maxPrice !== undefined && dish.price > query.maxPrice) {
        continue;
      }

      if (query.minRating !== undefined && dish.rating < query.minRating) {
        continue;
      }

      if (query.minSpice !== undefined && dish.spice_level < query.minSpice) {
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

      if (query.maxEta !== undefined && etaMinutes > query.maxEta) {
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
      });
    }
  }

  matches.sort((a, b) => {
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

export async function handleSearch(req: Request, res: Response): Promise<void> {
  const parsed = searchQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid search query",
      details: parsed.error.issues,
    });
    return;
  }

  const query = parsed.data;
  const classifiedAllergens = classifyAllergens(query.allergens);

  const [cityRestaurants, dishes] = await Promise.all([
    prisma.restaurant.findMany({
      where: {
        city: { equals: query.city, mode: "insensitive" },
      },
      select: {
        lat: true,
        lng: true,
      },
    }),
    prisma.dish.findMany({
      where: {
        ...(query.diet === "veg" ? { veg_type: "veg" } : {}),
        ...(query.diet === "jain" ? { veg_type: "veg", jain_friendly: true } : {}),
        ...(query.diet === "eggetarian" ? { veg_type: { in: ["veg", "egg"] } } : {}),
        ...(classifiedAllergens.tracked.length > 0
          ? { NOT: { allergens: { hasSome: classifiedAllergens.tracked } } }
          : {}),
        ...(query.maxPrice !== undefined ? { price: { lte: query.maxPrice } } : {}),
        ...(query.minRating !== undefined ? { rating: { gte: query.minRating } } : {}),
        ...(query.minSpice !== undefined ? { spice_level: { gte: query.minSpice } } : {}),
        ...(query.q
          ? {
              OR: [
                { name: { contains: query.q, mode: "insensitive" } },
                { restaurant: { name: { contains: query.q, mode: "insensitive" } } },
              ],
            }
          : {}),
        restaurant: {
          city: { equals: query.city, mode: "insensitive" },
          is_open: true,
          ...(query.cuisine
            ? { cuisine: { equals: query.cuisine, mode: "insensitive" } }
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

  const response = buildSearchResponse(dishes, cityRestaurants, query, new Date());
  res.json(response);
}
