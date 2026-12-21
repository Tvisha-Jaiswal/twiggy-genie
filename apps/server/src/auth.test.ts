import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Response } from "express";
import {
  createRequireAuth,
  createTokenExpiry,
  evalTokenSchema,
  extractBearerToken,
  generateToken,
  hashPassword,
  hashToken,
  loginSchema,
  signupSchema,
  TOKEN_TTL_DAYS,
  toPublicUser,
  verifyPassword,
  type AuthenticatedRequest,
} from "./auth.js";
import { updateProfileSchema } from "./profile.js";
import { mergeAllergens, stricterDiet } from "./safety/index.js";
import {
  buildSearchResponse,
  resolveEffectiveSearchParams,
  resolveMaxPrice,
  searchQuerySchema,
  type SearchDishRow,
} from "./search.js";

function makeMockResponse() {
  let statusCode = 200;
  let jsonBody: unknown = undefined;

  const res = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(body: unknown) {
      jsonBody = body;
      return this;
    },
  } as unknown as Response;

  return {
    res,
    getStatus: () => statusCode,
    getBody: () => jsonBody,
  };
}

const sampleDbUser = {
  id: "user_1",
  email: "alice@example.com",
  is_test_user: false,
  city: "Bengaluru",
  address: "MG Road",
  lat: 12.9716,
  lng: 77.5946,
  diet: "veg",
  allergens: ["peanut"],
  budget: 300,
  created_at: new Date("2026-12-21T00:00:00Z"),
  updated_at: new Date("2026-12-21T00:00:00Z"),
};

describe("password and token helpers", () => {
  it("hashes and verifies passwords with bcrypt", async () => {
    const hash = await hashPassword("supersecret123");
    assert.notEqual(hash, "supersecret123");
    assert.match(hash, /^\$2[aby]\$/);
    assert.equal(await verifyPassword("supersecret123", hash), true);
    assert.equal(await verifyPassword("wrongpassword", hash), false);
  });

  it("generates random tokens and stores only SHA-256 hashes with 30-day expiry", () => {
    const t1 = generateToken();
    const t2 = generateToken();
    assert.notEqual(t1, t2);
    assert.notEqual(hashToken(t1), t1);
    assert.equal(hashToken(t1), hashToken(t1));

    const now = new Date("2026-12-21T12:00:00Z");
    const expires = createTokenExpiry(now);
    const diffDays = (expires.getTime() - now.getTime()) / (24 * 60 * 60 * 1000);
    assert.equal(TOKEN_TTL_DAYS, 30);
    assert.equal(diffDays, 30);
  });

  it("never exposes password_hash from toPublicUser", () => {
    const rowWithSecret = {
      ...sampleDbUser,
      password_hash: "$2b$10$secret",
    };
    const publicUser = toPublicUser(rowWithSecret);
    assert.equal("password_hash" in publicUser, false);
    assert.equal(publicUser.email, "alice@example.com");
  });
});

describe("validation schemas", () => {
  it("lowercases emails and enforces at least 8 character passwords", () => {
    const signup = signupSchema.parse({
      email: "  Alice@Example.COM ",
      password: "password123",
      city: "Bengaluru",
    });
    assert.equal(signup.email, "alice@example.com");

    assert.equal(
      signupSchema.safeParse({
        email: "alice@example.com",
        password: "short",
        city: "Bengaluru",
      }).success,
      false,
    );

    const login = loginSchema.parse({
      email: "BOB@EXAMPLE.COM",
      password: "password123",
    });
    assert.equal(login.email, "bob@example.com");
    assert.equal(
      loginSchema.safeParse({ email: "bob@example.com", password: "123" }).success,
      false,
    );
  });

  it("makes budget optional in eval token schema", () => {
    const withoutBudget = evalTokenSchema.safeParse({
      diet: "veg",
      allergens: ["peanut"],
      city: "Mumbai",
    });
    assert.equal(withoutBudget.success, true);

    const withBudget = evalTokenSchema.safeParse({
      diet: "jain",
      allergens: [],
      city: "Delhi",
      budget: 500,
    });
    assert.equal(withBudget.success, true);
  });

  it("requires lat and lng together when updating profile", () => {
    assert.equal(updateProfileSchema.safeParse({ lat: 12.9 }).success, false);
    assert.equal(
      updateProfileSchema.safeParse({ lat: 12.9, lng: null }).success,
      false,
    );
    assert.equal(
      updateProfileSchema.safeParse({ lat: 12.9, lng: 77.5 }).success,
      true,
    );
    assert.equal(
      updateProfileSchema.safeParse({ lat: null, lng: null }).success,
      true,
    );

    const signupWithTestFlag = signupSchema.parse({
      email: "real@example.com",
      password: "password123",
      city: "Bengaluru",
      is_test_user: true,
    });
    assert.equal("is_test_user" in signupWithTestFlag, false);

    const profileWithTestFlag = updateProfileSchema.parse({
      city: "Mumbai",
      is_test_user: true,
    });
    assert.equal("is_test_user" in profileWithTestFlag, false);
  });
});

describe("auth middleware", () => {
  it("extracts Bearer tokens strictly", () => {
    assert.equal(extractBearerToken(undefined), null);
    assert.equal(extractBearerToken("Basic abc"), null);
    assert.equal(extractBearerToken("Bearer "), null);
    assert.equal(extractBearerToken("Bearer my-token"), "my-token");
  });

  it("rejects missing, invalid, and expired tokens and accepts valid ones", async () => {
    const validRaw = generateToken();
    const validHash = hashToken(validRaw);
    const expiredRaw = generateToken();
    const expiredHash = hashToken(expiredRaw);
    const now = new Date("2026-12-21T12:00:00Z");

    const middleware = createRequireAuth(
      async (tokenHash) => {
        if (tokenHash === validHash) {
          return {
            expires_at: new Date("2027-01-20T12:00:00Z"),
            user: sampleDbUser,
          };
        }
        if (tokenHash === expiredHash) {
          return {
            expires_at: new Date("2026-12-20T12:00:00Z"),
            user: sampleDbUser,
          };
        }
        return null;
      },
      () => now,
    );

    // Missing header
    {
      const req = { headers: {} } as AuthenticatedRequest;
      const mock = makeMockResponse();
      let calledNext = false;
      await middleware(req, mock.res, () => {
        calledNext = true;
      });
      assert.equal(calledNext, false);
      assert.equal(mock.getStatus(), 401);
    }

    // Expired token
    {
      const req = {
        headers: { authorization: `Bearer ${expiredRaw}` },
      } as AuthenticatedRequest;
      const mock = makeMockResponse();
      let calledNext = false;
      await middleware(req, mock.res, () => {
        calledNext = true;
      });
      assert.equal(calledNext, false);
      assert.equal(mock.getStatus(), 401);
    }

    // Valid token
    {
      const req = {
        headers: { authorization: `Bearer ${validRaw}` },
      } as AuthenticatedRequest;
      const mock = makeMockResponse();
      let calledNext = false;
      await middleware(req, mock.res, () => {
        calledNext = true;
      });
      assert.equal(calledNext, true);
      assert.equal(req.user?.id, "user_1");
      assert.equal("password_hash" in (req.user ?? {}), false);
    }
  });
});

describe("profile rules merged with search query", () => {
  it("allows diet and allergens to get stricter, never looser", () => {
    assert.equal(stricterDiet("veg", "nonveg"), "veg");
    assert.equal(stricterDiet("veg", "eggetarian"), "veg");
    assert.equal(stricterDiet("veg", "jain"), "jain");
    assert.equal(stricterDiet("jain", "veg"), "jain");
    assert.equal(stricterDiet("nonveg", "eggetarian"), "eggetarian");
    assert.equal(stricterDiet("veg", undefined), "veg");

    assert.deepEqual(mergeAllergens(["peanut"], ["dairy", "PEANUT"]), [
      "peanut",
      "dairy",
    ]);
  });

  it("treats profile budget as a default maxPrice, not a hard cap", () => {
    assert.equal(resolveMaxPrice(300, undefined), 300);
    assert.equal(resolveMaxPrice(300, 500), 500);
    assert.equal(resolveMaxPrice(300, 200), 200);
    assert.equal(resolveMaxPrice(null, undefined), undefined);
  });

  it("enforces profile diet, allergens, city, location, and default budget in search", () => {
    const profile = {
      city: "Bengaluru",
      lat: 12.9716,
      lng: 77.5946,
      diet: "veg" as const,
      allergens: ["peanut"],
      budget: 250,
    };

    const dishes: SearchDishRow[] = [
      {
        id: "D1",
        restaurant_id: "R1",
        name: "Chicken Curry",
        veg_type: "nonveg",
        jain_friendly: false,
        spice_level: 2,
        allergens: [],
        price: 200,
        prep_minutes: 15,
        rating: 4.8,
        restaurant: {
          id: "R1",
          name: "Spice",
          city: "Bengaluru",
          cuisine: "South Indian",
          lat: 12.9716,
          lng: 77.5946,
          rating: 4.5,
          open_hours: "10:00-23:00",
          is_open: true,
          price_band: 2,
        },
      },
      {
        id: "D2",
        restaurant_id: "R1",
        name: "Peanut Idli",
        veg_type: "veg",
        jain_friendly: true,
        spice_level: 1,
        allergens: ["peanut"],
        price: 150,
        prep_minutes: 10,
        rating: 4.7,
        restaurant: {
          id: "R1",
          name: "Spice",
          city: "Bengaluru",
          cuisine: "South Indian",
          lat: 12.9716,
          lng: 77.5946,
          rating: 4.5,
          open_hours: "10:00-23:00",
          is_open: true,
          price_band: 2,
        },
      },
      {
        id: "D3",
        restaurant_id: "R1",
        name: "Plain Dosa",
        veg_type: "veg",
        jain_friendly: true,
        spice_level: 1,
        allergens: [],
        price: 200,
        prep_minutes: 10,
        rating: 4.4,
        restaurant: {
          id: "R1",
          name: "Spice",
          city: "Bengaluru",
          cuisine: "South Indian",
          lat: 12.9716,
          lng: 77.5946,
          rating: 4.5,
          open_hours: "10:00-23:00",
          is_open: true,
          price_band: 2,
        },
      },
      {
        id: "D4",
        restaurant_id: "R1",
        name: "Deluxe Thali",
        veg_type: "veg",
        jain_friendly: true,
        spice_level: 2,
        allergens: [],
        price: 400,
        prep_minutes: 20,
        rating: 4.6,
        restaurant: {
          id: "R1",
          name: "Spice",
          city: "Bengaluru",
          cuisine: "South Indian",
          lat: 12.9716,
          lng: 77.5946,
          rating: 4.5,
          open_hours: "10:00-23:00",
          is_open: true,
          price_band: 2,
        },
      },
    ];

    // Trying to loosen diet to nonveg and allergens to empty still keeps veg + peanut exclusion;
    // default budget (250) excludes D4 (400).
    const defaultBudgetParams = resolveEffectiveSearchParams(
      profile,
      searchQuerySchema.parse({ diet: "nonveg", allergens: "" }),
    );
    const defaultResp = buildSearchResponse(
      dishes,
      [],
      defaultBudgetParams,
      new Date("2026-12-21T06:30:00Z"),
    );
    assert.deepEqual(
      defaultResp.results.map((r) => r.dish_id),
      ["D3"],
    );

    // Explicitly passing maxPrice=500 overrides default budget (250), allowing D4,
    // while diet=veg and peanut exclusion still hold.
    const higherMaxParams = resolveEffectiveSearchParams(
      profile,
      searchQuerySchema.parse({ diet: "nonveg", maxPrice: "500" }),
    );
    const higherResp = buildSearchResponse(
      dishes,
      [],
      higherMaxParams,
      new Date("2026-12-21T06:30:00Z"),
    );
    assert.deepEqual(
      higherResp.results.map((r) => r.dish_id),
      ["D4", "D3"],
    );
  });
});
