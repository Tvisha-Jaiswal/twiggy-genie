import { z } from "zod";

export const TRACKED_ALLERGENS = [
  { key: "peanut", label: "Peanut" },
  { key: "tree_nut", label: "Tree nut" },
  { key: "dairy", label: "Dairy" },
  { key: "gluten", label: "Gluten" },
  { key: "soy", label: "Soy" },
  { key: "egg", label: "Egg" },
  { key: "shellfish", label: "Shellfish" },
] as const;

export const DIET_OPTIONS = [
  { value: "veg", label: "Vegetarian" },
  { value: "jain", label: "Jain" },
  { value: "eggetarian", label: "Eggetarian" },
  { value: "nonveg", label: "Non-veg" },
] as const;

export const dietSchema = z.enum(["veg", "jain", "eggetarian", "nonveg"]);
export type Diet = z.infer<typeof dietSchema>;

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email("Enter a valid email address");

export const passwordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters");

export const signupPayloadSchema = z
  .object({
    email: emailSchema,
    password: passwordSchema,
    city: z.string().trim().min(1, "City is required"),
    address: z.string().trim().nullable().optional(),
    lat: z.number().finite().min(-90).max(90).nullable().optional(),
    lng: z.number().finite().min(-180).max(180).nullable().optional(),
    diet: dietSchema.default("nonveg"),
    allergens: z.array(z.string().trim().min(1)).default([]),
    budget: z.number().int().min(0).nullable().optional(),
  })
  .superRefine((data, ctx) => {
    const hasLat = data.lat !== undefined && data.lat !== null;
    const hasLng = data.lng !== undefined && data.lng !== null;
    if (hasLat !== hasLng) {
      ctx.addIssue({
        code: "custom",
        path: [hasLat ? "lng" : "lat"],
        message: "Latitude and longitude must be provided together",
      });
    }
  });

export const loginPayloadSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
});

export const changePasswordPayloadSchema = z.object({
  current_password: z.string().min(1, "Current password is required"),
  new_password: passwordSchema,
});

export const profileUpdatePayloadSchema = z
  .object({
    city: z.string().trim().min(1, "City cannot be empty").optional(),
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
        message: "Latitude and longitude must be provided together",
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
          message: "Latitude and longitude must both be set or both be empty",
        });
      }
    }
  });

export interface UserProfile {
  id: string;
  email: string;
  is_test_user: boolean;
  city: string;
  address: string | null;
  lat: number | null;
  lng: number | null;
  diet: Diet;
  allergens: string[];
  budget: number | null;
  created_at: string;
  updated_at: string;
}

export function sanitizeUser(raw: unknown): UserProfile | null {
  if (typeof raw !== "object" || raw === null) {
    return null;
  }
  const u = raw as Record<string, unknown>;
  if (typeof u.id !== "string" || typeof u.email !== "string" || typeof u.city !== "string") {
    return null;
  }
  const dietParsed = dietSchema.safeParse(u.diet);
  const diet: Diet = dietParsed.success ? dietParsed.data : "nonveg";

  return {
    id: u.id,
    email: u.email,
    is_test_user: u.is_test_user === true,
    city: u.city,
    address: typeof u.address === "string" ? u.address : null,
    lat: typeof u.lat === "number" ? u.lat : null,
    lng: typeof u.lng === "number" ? u.lng : null,
    diet,
    allergens: Array.isArray(u.allergens)
      ? u.allergens.filter((item): item is string => typeof item === "string")
      : [],
    budget: typeof u.budget === "number" ? u.budget : null,
    created_at: typeof u.created_at === "string" ? u.created_at : "",
    updated_at: typeof u.updated_at === "string" ? u.updated_at : "",
  };
}
