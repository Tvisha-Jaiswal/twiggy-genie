import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import type { NextFunction, Request, Response } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { prisma } from "./db.js";
import { isDiet, type Diet } from "./safety/index.js";

const BCRYPT_SALT_ROUNDS = 10;
export const TOKEN_TTL_DAYS = 30;
export const TOKEN_TTL_MS = TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;

export interface PublicUser {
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
  created_at: Date;
  updated_at: Date;
}

export const publicUserSelect = {
  id: true,
  email: true,
  is_test_user: true,
  city: true,
  address: true,
  lat: true,
  lng: true,
  diet: true,
  allergens: true,
  budget: true,
  created_at: true,
  updated_at: true,
} as const;

export interface AuthenticatedRequest extends Request {
  user?: PublicUser;
}

export function toPublicUser(row: {
  id: string;
  email: string;
  is_test_user: boolean;
  city: string;
  address: string | null;
  lat: number | null;
  lng: number | null;
  diet: string;
  allergens: string[];
  budget: number | null;
  created_at: Date;
  updated_at: Date;
}): PublicUser {
  if (!isDiet(row.diet)) {
    throw new Error(`Invalid stored diet value: ${row.diet}`);
  }

  return {
    id: row.id,
    email: row.email,
    is_test_user: row.is_test_user,
    city: row.city,
    address: row.address,
    lat: row.lat,
    lng: row.lng,
    diet: row.diet,
    allergens: row.allergens,
    budget: row.budget,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_SALT_ROUNDS);
}

export async function verifyPassword(
  password: string,
  passwordHash: string,
): Promise<boolean> {
  return bcrypt.compare(password, passwordHash);
}

export function generateToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function hashToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export function createTokenExpiry(now: Date = new Date()): Date {
  return new Date(now.getTime() + TOKEN_TTL_MS);
}

export const dietSchema = z.enum(["veg", "jain", "eggetarian", "nonveg"]);

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email("Valid email is required");

export const passwordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters");

export const signupSchema = z
  .object({
    email: emailSchema,
    password: passwordSchema,
    city: z.string().trim().min(1, "city is required"),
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
        message: "lat and lng must be provided together",
      });
    }
  });

export const loginSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
});

export const evalTokenSchema = z.object({
  diet: dietSchema.default("nonveg"),
  allergens: z.array(z.string().trim().min(1)).default([]),
  city: z.string().trim().min(1, "city is required"),
  budget: z.number().int().min(0).nullable().optional(),
});

export const signupRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many signup attempts. Please try again later." },
});

export const loginRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many login attempts. Please try again later." },
});

export const evalTokenRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many eval token requests. Please try again later." },
});

export function extractBearerToken(headerValue: string | undefined): string | null {
  if (!headerValue) {
    return null;
  }

  const parts = headerValue.split(" ");
  if (parts.length !== 2 || parts[0] !== "Bearer") {
    return null;
  }

  const token = parts[1].trim();
  return token.length > 0 ? token : null;
}

export type TokenLookupResult = {
  expires_at: Date;
  user: Parameters<typeof toPublicUser>[0];
} | null;

export function createRequireAuth(
  findTokenByHash: (tokenHash: string) => Promise<TokenLookupResult>,
  nowProvider: () => Date = () => new Date(),
) {
  return async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    const rawToken = extractBearerToken(req.headers.authorization);
    if (!rawToken) {
      res.status(401).json({ error: "Missing or invalid Authorization header" });
      return;
    }

    const tokenHash = hashToken(rawToken);
    const record = await findTokenByHash(tokenHash);
    if (!record || record.expires_at.getTime() <= nowProvider().getTime()) {
      res.status(401).json({ error: "Invalid or expired token" });
      return;
    }

    req.user = toPublicUser(record.user);
    next();
  };
}

export const requireAuth = createRequireAuth((tokenHash) =>
  prisma.token.findUnique({
    where: { token_hash: tokenHash },
    select: {
      expires_at: true,
      user: { select: publicUserSelect },
    },
  }),
);

async function issueTokenForUser(userId: string): Promise<string> {
  const rawToken = generateToken();
  const tokenHash = hashToken(rawToken);
  const expiresAt = createTokenExpiry();

  await prisma.token.create({
    data: {
      token_hash: tokenHash,
      user_id: userId,
      expires_at: expiresAt,
    },
  });

  return rawToken;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "P2002"
  );
}

export async function handleSignup(req: Request, res: Response): Promise<void> {
  const parsed = signupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid signup payload",
      details: parsed.error.issues,
    });
    return;
  }

  const data = parsed.data;
  const email = data.email.toLowerCase();
  const passwordHash = await hashPassword(data.password);

  try {
    const userRow = await prisma.user.create({
      data: {
        email,
        password_hash: passwordHash,
        is_test_user: false,
        city: data.city,
        address: data.address ?? null,
        lat: data.lat ?? null,
        lng: data.lng ?? null,
        diet: data.diet,
        allergens: data.allergens,
        budget: data.budget ?? null,
      },
      select: publicUserSelect,
    });

    const token = await issueTokenForUser(userRow.id);
    res.status(201).json({
      token,
      user: toPublicUser(userRow),
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      res.status(409).json({ error: "An account with this email already exists" });
      return;
    }
    throw error;
  }
}

export async function handleLogin(req: Request, res: Response): Promise<void> {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid login payload",
      details: parsed.error.issues,
    });
    return;
  }

  const email = parsed.data.email.toLowerCase();
  const userRow = await prisma.user.findUnique({
    where: { email },
    select: {
      ...publicUserSelect,
      password_hash: true,
    },
  });

  if (!userRow) {
    res.status(401).json({ error: "Invalid email or password" });
    return;
  }

  const matches = await verifyPassword(parsed.data.password, userRow.password_hash);
  if (!matches) {
    res.status(401).json({ error: "Invalid email or password" });
    return;
  }

  const token = await issueTokenForUser(userRow.id);
  res.json({
    token,
    user: toPublicUser(userRow),
  });
}

export async function handleEvalToken(req: Request, res: Response): Promise<void> {
  const parsed = evalTokenSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Invalid eval token payload",
      details: parsed.error.issues,
    });
    return;
  }

  const data = parsed.data;
  const email = `eval-${crypto.randomUUID()}@eval.local`;
  const randomPassword = crypto.randomBytes(32).toString("hex");
  const passwordHash = await hashPassword(randomPassword);

  const userRow = await prisma.user.create({
    data: {
      email,
      password_hash: passwordHash,
      is_test_user: true,
      city: data.city,
      diet: data.diet,
      allergens: data.allergens,
      budget: data.budget ?? null,
    },
    select: { id: true },
  });

  const token = await issueTokenForUser(userRow.id);
  res.status(201).json({ token });
}
