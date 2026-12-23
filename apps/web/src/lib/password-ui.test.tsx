import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PasswordInput } from "@/components/PasswordInput";
import { handleChangePasswordRequest } from "./route-handlers";
import { SESSION_COOKIE_NAME } from "./session";

describe("PasswordInput accessibility", () => {
  it("renders password input with accessible Show password button and autoComplete", () => {
    const html = renderToStaticMarkup(
      <PasswordInput
        id="pw"
        value="secret123"
        onChange={() => undefined}
        autoComplete="current-password"
        placeholder="Enter password"
      />,
    );

    assert.match(html, /type="password"/);
    assert.match(html, /autoComplete="current-password"/);
    assert.match(html, /aria-label="Show password"/);
    assert.match(html, /aria-pressed="false"/);
  });
});

describe("POST /api/auth/change-password web proxy", () => {
  it("rejects cross-site requests with 403 FORBIDDEN_ORIGIN", async () => {
    const req = new Request("http://localhost:3000/api/auth/change-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example.com",
        cookie: `${SESSION_COOKIE_NAME}=tok_123`,
      },
      body: JSON.stringify({
        current_password: "OldPassword1!",
        new_password: "NewPassword2!",
      }),
    });

    const res = await handleChangePasswordRequest(req, {
      backendUrl: "https://backend.example.com",
    });
    assert.equal(res.status, 403);
    const body = (await res.json()) as { error: { code: string } };
    assert.equal(body.error.code, "FORBIDDEN_ORIGIN");
  });

  it("returns 401 when session cookie is missing", async () => {
    const req = new Request("http://localhost:3000/api/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        current_password: "OldPassword1!",
        new_password: "NewPassword2!",
      }),
    });

    const res = await handleChangePasswordRequest(req, {
      backendUrl: "https://backend.example.com",
    });
    assert.equal(res.status, 401);
  });

  it("keeps session cookie intact on 403 INVALID_CURRENT_PASSWORD and leaks no hash or token", async () => {
    const req = new Request("http://localhost:3000/api/auth/change-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:3000",
        cookie: `${SESSION_COOKIE_NAME}=tok_secret_value`,
      },
      body: JSON.stringify({
        current_password: "WrongPassword1!",
        new_password: "NewPassword2!",
      }),
    });

    const res = await handleChangePasswordRequest(req, {
      backendUrl: "https://backend.example.com",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            code: "INVALID_CURRENT_PASSWORD",
            error: "Wrong password",
            debugHash: "should_never_leak",
          }),
          { status: 403, headers: { "Content-Type": "application/json" } },
        ),
    });

    assert.equal(res.status, 403);
    assert.equal(res.headers.get("set-cookie"), null);
    const raw = await res.text();
    const body = JSON.parse(raw) as { error: { code: string; message: string } };
    assert.equal(body.error.code, "INVALID_CURRENT_PASSWORD");
    assert.equal(raw.includes("should_never_leak"), false);
    assert.equal(raw.includes("tok_secret_value"), false);
  });

  it("rejects same password with 400 SAME_PASSWORD and forwards Bearer token on success", async () => {
    const sameReq = new Request("http://localhost:3000/api/auth/change-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:3000",
        cookie: `${SESSION_COOKIE_NAME}=tok_123`,
      },
      body: JSON.stringify({
        current_password: "SamePassword1!",
        new_password: "SamePassword1!",
      }),
    });

    const sameRes = await handleChangePasswordRequest(sameReq, {
      backendUrl: "https://backend.example.com",
    });
    assert.equal(sameRes.status, 400);
    const sameBody = (await sameRes.json()) as { error: { code: string } };
    assert.equal(sameBody.error.code, "SAME_PASSWORD");

    const okReq = new Request("http://localhost:3000/api/auth/change-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:3000",
        cookie: `${SESSION_COOKIE_NAME}=tok_123`,
      },
      body: JSON.stringify({
        current_password: "OldPassword1!",
        new_password: "NewPassword2!",
      }),
    });

    let authHeader = "";
    const okRes = await handleChangePasswordRequest(okReq, {
      backendUrl: "https://backend.example.com",
      fetchImpl: async (_url, init) => {
        authHeader = (init?.headers as Record<string, string>).Authorization;
        return new Response(
          JSON.stringify({ ok: true, revoked_other_tokens: 2 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    });
    assert.equal(okRes.status, 200);
    assert.equal(authHeader, "Bearer tok_123");
    assert.deepEqual(await okRes.json(), { ok: true, revoked_other_tokens: 2 });
  });
});
