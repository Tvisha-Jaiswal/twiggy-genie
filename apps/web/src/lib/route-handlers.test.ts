import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  handleGetProfileRequest,
  handleLoginRequest,
  handleLogoutRequest,
  handleSignupRequest,
  handleUpdateProfileRequest,
} from "./route-handlers";
import { SESSION_COOKIE_NAME } from "./session";

const fakeUser = {
  id: "u_1",
  email: "alice@example.com",
  is_test_user: false,
  city: "Bengaluru",
  address: null,
  lat: null,
  lng: null,
  diet: "veg",
  allergens: ["peanut"],
  budget: 300,
  created_at: "2026-12-22T00:00:00.000Z",
  updated_at: "2026-12-22T00:00:00.000Z",
};

function makeJsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("Next.js auth and profile route handlers", () => {
  it("signup sets httpOnly sameSite=lax (and secure in prod) cookie and never returns token", async () => {
    const req = new Request("http://localhost:3000/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "Alice@Example.com",
        password: "password123",
        city: "Bengaluru",
        diet: "veg",
        allergens: ["peanut"],
        budget: 300,
      }),
    });

    const res = await handleSignupRequest(req, {
      backendUrl: "https://backend.example.com",
      nodeEnv: "production",
      fetchImpl: async (url, init) => {
        assert.equal(String(url), "https://backend.example.com/api/auth/signup");
        assert.equal(init?.method, "POST");
        return makeJsonResponse({ token: "secret-backend-token", user: fakeUser }, 201);
      },
    });

    assert.equal(res.status, 201);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal("token" in body, false);
    assert.deepEqual((body.user as { email: string }).email, "alice@example.com");

    const setCookie = res.headers.get("set-cookie") ?? "";
    assert.match(setCookie, new RegExp(`${SESSION_COOKIE_NAME}=secret-backend-token`));
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=lax/i);
    assert.match(setCookie, /Secure/i);
  });

  it("login sets httpOnly cookie, omits token from body, and cleans raw backend errors", async () => {
    const okReq = new Request("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "alice@example.com", password: "password123" }),
    });

    const okRes = await handleLoginRequest(okReq, {
      backendUrl: "https://backend.example.com",
      nodeEnv: "production",
      fetchImpl: async () => makeJsonResponse({ token: "tok_123", user: fakeUser }),
    });
    assert.equal(okRes.status, 200);
    const okBody = (await okRes.json()) as Record<string, unknown>;
    assert.equal("token" in okBody, false);
    assert.match(okRes.headers.get("set-cookie") ?? "", /HttpOnly/i);

    const errReq = new Request("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "alice@example.com", password: "password123" }),
    });

    const errRes = await handleLoginRequest(errReq, {
      backendUrl: "https://backend.example.com",
      fetchImpl: async () =>
        new Response(
          "<html><body>Error at D:\\secret\\auth.ts:42 stack trace</body></html>",
          { status: 500, headers: { "Content-Type": "text/html" } },
        ),
    });

    assert.equal(errRes.status, 500);
    const errRaw = await errRes.text();
    assert.doesNotMatch(errRaw, /<html/i);
    assert.doesNotMatch(errRaw, /secret/i);
    assert.doesNotMatch(errRaw, /auth\.ts/i);
    const errJson = JSON.parse(errRaw) as { error: { code: string; message: string } };
    assert.equal(errJson.error.code, "SERVER_ERROR");
  });

  it("logout clears the session cookie", async () => {
    const res = await handleLogoutRequest({ nodeEnv: "production" });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
    const setCookie = res.headers.get("set-cookie") ?? "";
    assert.match(setCookie, new RegExp(`${SESSION_COOKIE_NAME}=;`));
    assert.match(setCookie, /Max-Age=0/i);
  });

  it("profile routes require cookie, forward Bearer token, and clean timeout/network errors", async () => {
    const noCookie = new Request("http://localhost:3000/api/profile");
    const unauthRes = await handleGetProfileRequest(noCookie, {
      backendUrl: "https://backend.example.com",
    });
    assert.equal(unauthRes.status, 401);

    const withCookie = new Request("http://localhost:3000/api/profile", {
      headers: { cookie: `${SESSION_COOKIE_NAME}=tok_abc` },
    });
    const getRes = await handleGetProfileRequest(withCookie, {
      backendUrl: "https://backend.example.com",
      fetchImpl: async (_url, init) => {
        const headers = init?.headers as Record<string, string>;
        assert.equal(headers.Authorization, "Bearer tok_abc");
        return makeJsonResponse({
          user: fakeUser,
          city_centre: { lat: 19.076, lng: 72.8777 },
        });
      },
    });
    assert.equal(getRes.status, 200);
    const getBody = (await getRes.json()) as Record<string, unknown>;
    assert.deepEqual(Object.keys(getBody).sort(), ["city_centre", "user"]);
    assert.deepEqual(getBody.city_centre, { lat: 19.076, lng: 72.8777 });

    const okPutReq = new Request("http://localhost:3000/api/profile", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        cookie: `${SESSION_COOKIE_NAME}=tok_abc`,
      },
      body: JSON.stringify({ address: "12 MG Road" }),
    });
    const okPutRes = await handleUpdateProfileRequest(okPutReq, {
      backendUrl: "https://backend.example.com",
      fetchImpl: async () => makeJsonResponse({ user: fakeUser }),
    });
    assert.equal(okPutRes.status, 200);
    const okPutBody = (await okPutRes.json()) as Record<string, unknown>;
    assert.deepEqual(Object.keys(okPutBody), ["user"]);

    const putReq = new Request("http://localhost:3000/api/profile", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        cookie: `${SESSION_COOKIE_NAME}=tok_abc`,
      },
      body: JSON.stringify({ address: "12 MG Road" }),
    });
    const timeoutRes = await handleUpdateProfileRequest(putReq, {
      backendUrl: "https://backend.example.com",
      fetchImpl: async () => {
        throw new DOMException("The operation timed out.", "TimeoutError");
      },
    });
    assert.equal(timeoutRes.status, 503);
    const timeoutJson = (await timeoutRes.json()) as {
      error: { code: string; message: string };
    };
    assert.equal(timeoutJson.error.code, "BACKEND_UNAVAILABLE");
  });

  it("clears cookie when backend rejects profile token with 401", async () => {
    const req = new Request("http://localhost:3000/api/profile", {
      headers: { cookie: `${SESSION_COOKIE_NAME}=expired_tok` },
    });
    const res = await handleGetProfileRequest(req, {
      backendUrl: "https://backend.example.com",
      fetchImpl: async () => makeJsonResponse({ error: "expired" }, 401),
    });
    assert.equal(res.status, 401);
    assert.match(res.headers.get("set-cookie") ?? "", /Max-Age=0/i);
  });
});
