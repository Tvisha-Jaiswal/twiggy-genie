import type { Response } from "express";
import { z } from "zod";
import {
  dietSchema,
  publicUserSelect,
  toPublicUser,
  type AuthenticatedRequest,
} from "./auth.js";
import { prisma } from "./db.js";
import { averageCoordinates } from "./geo.js";

export const updateProfileSchema = z
  .object({
    city: z.string().trim().min(1, "city cannot be empty").optional(),
    address: z.string().trim().nullable().optional(),
    lat: z.number().finite().min(-90).max(90).nullable().optional(),
    lng: z.number().finite().min(-180).max(180).nullable().optional(),
    diet: dietSchema.optional(),
    allergens: z.array(z.string().trim().min(1)).optional(),
    budget: z.number().int().min(0).nullable().optional(),
  })
  .superRefine((data, ctx) => {
    const hasLatField = data.lat !== undefined;
    const hasLngField = data.lng !== undefined;
    if (hasLatField !== hasLngField) {
      ctx.addIssue({
        code: "custom",
        path: [hasLatField ? "lng" : "lat"],
        message: "lat and lng must be provided together",
      });
      return;
    }

    if (hasLatField && hasLngField) {
      const latIsNull = data.lat === null;
      const lngIsNull = data.lng === null;
      if (latIsNull !== lngIsNull) {
        ctx.addIssue({
          code: "custom",
          path: [latIsNull ? "lat" : "lng"],
          message: "lat and lng must both be set or both be null",
        });
      }
    }
  });

export async function handleGetProfile(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  if (!req.user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const cityCoords = await prisma.restaurant.findMany({
    where: {
      city: { equals: req.user.city, mode: "insensitive" },
    },
    select: {
      lat: true,
      lng: true,
    },
  });

  const cityCentre = averageCoordinates(cityCoords);

  res.json({
    user: req.user,
    city_centre: cityCentre,
  });
}

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

export function buildProfileUpdateData(
  currentCity: string,
  data: UpdateProfileInput,
) {
  const cityChanged =
    data.city !== undefined &&
    data.city.trim().toLowerCase() !== currentCity.trim().toLowerCase();
  const providedNewValidCoords =
    typeof data.lat === "number" && typeof data.lng === "number";

  const shouldClearCoords = cityChanged && !providedNewValidCoords;

  return {
    ...(data.city !== undefined ? { city: data.city } : {}),
    ...(data.address !== undefined ? { address: data.address } : {}),
    ...(shouldClearCoords
      ? { lat: null, lng: null }
      : {
          ...(data.lat !== undefined ? { lat: data.lat } : {}),
          ...(data.lng !== undefined ? { lng: data.lng } : {}),
        }),
    ...(data.diet !== undefined ? { diet: data.diet } : {}),
    ...(data.allergens !== undefined ? { allergens: data.allergens } : {}),
    ...(data.budget !== undefined ? { budget: data.budget } : {}),
  };
}

export async function handleUpdateProfile(
  req: AuthenticatedRequest,
  res: Response,
): Promise<void> {
  if (!req.user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const parsed = updateProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid profile payload",
      details: parsed.error.issues,
    });
    return;
  }

  const updated = await prisma.user.update({
    where: { id: req.user.id },
    data: buildProfileUpdateData(req.user.city, parsed.data),
    select: publicUserSelect,
  });

  res.json({ user: toPublicUser(updated) });
}
