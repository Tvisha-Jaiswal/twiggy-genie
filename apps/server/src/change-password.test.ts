import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Response } from "express";
import {
  createChangePasswordHandler,
  hashPassword,
  hashToken,
  verifyPassword,
  type AuthenticatedRequest,
  type PublicUser,
} from "./auth.js";

function makeUser(overrides: Partial<PublicUser> = {}): PublicUser {
  return {
    id: "user-1",
    email: "alice@example.com",
    is_test_user: false,
    city: "Mumbai",
    address: "12 MG Road",
    lat: null,
    lng: null,
    diet: "veg",
    allergens: [],
    budget: 400,
    created_at: new Date("2026-01-01T00:00:00Z"),
    updated_at: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

function makeMockRes() {
  let statusCode = 200;
  let body: unknown = undefined;
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
      return res;
    },
  } as unknown as Response;

  return {
    res,
    getStatus: () => statusCode,
    getBody: () => body as Record<string, unknown>,
  };
}

describe("POST /api/auth/change-password", () => {
  it("returns 403 INVALID_CURRENT_PASSWORD on wrong current password without revoking tokens or leaking hashes", async () => {
    const oldHash = await hashPassword("OldSecret123!");
    const currentTokenHash = hashToken("current-raw-token");
    let updateCalled = false;

    const handler = createChangePasswordHandler({
      getPasswordHash: async () => oldHash,
      updatePasswordAndRevokeOtherTokens: async () => {
        updateCalled = true;
        return 0;
      },
    });

    const { res, getStatus, getBody } = makeMockRes();
    await handler(
      {
        user: makeUser(),
        tokenHash: currentTokenHash,
        body: {
          current_password: "WrongPassword!",
          new_password: "NewSecret456!",
        },
      } as unknown as AuthenticatedRequest,
      res,
    );

    assert.equal(getStatus(), 403);
    const json = getBody();
    assert.equal(json.code, "INVALID_CURRENT_PASSWORD");
    assert.equal(updateCalled, false);

    const serialized = JSON.stringify(json);
    assert.equal(serialized.includes(currentTokenHash), false);
    assert.equal(serialized.includes(oldHash), false);
    assert.equal(serialized.includes("password_hash"), false);
    assert.equal(serialized.includes("tokenHash"), false);
  });

  it("rejects short new password (< 8 chars) with 400 and leaks no hash or token", async () => {
    const oldHash = await hashPassword("OldSecret123!");
    const currentTokenHash = hashToken("current-raw-token");
    let updateCalled = false;

    const handler = createChangePasswordHandler({
      getPasswordHash: async () => oldHash,
      updatePasswordAndRevokeOtherTokens: async () => {
        updateCalled = true;
        return 0;
      },
    });

    const { res, getStatus, getBody } = makeMockRes();
    await handler(
      {
        user: makeUser(),
        tokenHash: currentTokenHash,
        body: {
          current_password: "OldSecret123!",
          new_password: "short",
        },
      } as unknown as AuthenticatedRequest,
      res,
    );

    assert.equal(getStatus(), 400);
    assert.equal(getBody().code, "VALIDATION_ERROR");
    assert.equal(updateCalled, false);
    const serialized = JSON.stringify(getBody());
    assert.equal(serialized.includes(currentTokenHash), false);
    assert.equal(serialized.includes(oldHash), false);
  });

  it("rejects new password equal to current password with 400 SAME_PASSWORD", async () => {
    const oldHash = await hashPassword("SamePass123!");
    const currentTokenHash = hashToken("current-raw-token");
    let updateCalled = false;

    const handler = createChangePasswordHandler({
      getPasswordHash: async () => oldHash,
      updatePasswordAndRevokeOtherTokens: async () => {
        updateCalled = true;
        return 0;
      },
    });

    const { res, getStatus, getBody } = makeMockRes();
    await handler(
      {
        user: makeUser(),
        tokenHash: currentTokenHash,
        body: {
          current_password: "SamePass123!",
          new_password: "SamePass123!",
        },
      } as unknown as AuthenticatedRequest,
      res,
    );

    assert.equal(getStatus(), 400);
    assert.equal(getBody().code, "SAME_PASSWORD");
    assert.equal(updateCalled, false);
    const serialized = JSON.stringify(getBody());
    assert.equal(serialized.includes(currentTokenHash), false);
    assert.equal(serialized.includes(oldHash), false);
  });

  it("updates bcrypt hash, keeps current token, and revokes all other tokens of that user", async () => {
    const oldHash = await hashPassword("OldSecret123!");
    const currentTokenHash = hashToken("device-1-token");
    const otherTokenHash = hashToken("device-2-token");
    const evalUserTokenHash = hashToken("eval-user-token");

    let storedHash = oldHash;
    const tokens = [
      { userId: "user-1", hash: currentTokenHash },
      { userId: "user-1", hash: otherTokenHash },
      { userId: "eval-user-99", hash: evalUserTokenHash },
    ];

    const handler = createChangePasswordHandler({
      getPasswordHash: async () => storedHash,
      updatePasswordAndRevokeOtherTokens: async ({
        userId,
        newPasswordHash,
        currentTokenHash: keepHash,
      }) => {
        storedHash = newPasswordHash;
        const before = tokens.length;
        for (let i = tokens.length - 1; i >= 0; i--) {
          if (tokens[i].userId === userId && tokens[i].hash !== keepHash) {
            tokens.splice(i, 1);
          }
        }
        return before - tokens.length;
      },
    });

    const { res, getStatus, getBody } = makeMockRes();
    await handler(
      {
        user: makeUser(),
        tokenHash: currentTokenHash,
        body: {
          current_password: "OldSecret123!",
          new_password: "NewSecret456!",
        },
      } as unknown as AuthenticatedRequest,
      res,
    );

    assert.equal(getStatus(), 200);
    assert.deepEqual(getBody(), { ok: true, revoked_other_tokens: 1 });
    assert.equal(await verifyPassword("NewSecret456!", storedHash), true);
    assert.equal(await verifyPassword("OldSecret123!", storedHash), false);

    // Current user's current token kept; other token revoked; eval user untouched.
    assert.deepEqual(
      tokens.map((t) => t.hash),
      [currentTokenHash, evalUserTokenHash],
    );
  });
});
