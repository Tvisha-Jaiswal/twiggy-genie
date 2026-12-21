import assert from "node:assert/strict";
import http from "node:http";
import { after, before, describe, it } from "node:test";
import express from "express";
import { createRequireAuth } from "./auth.js";
import { globalErrorHandler, isDatabaseUnavailableError } from "./errorHandler.js";
import { createMcpExpressHandler } from "./mcp/index.js";

function assertNoStackOrPaths(rawBody: string) {
  assert.doesNotMatch(rawBody, /<!doctype html/i);
  assert.doesNotMatch(rawBody, /<html/i);
  assert.doesNotMatch(rawBody, /\bat\s+[\w.<>]+\s*\(/);
  assert.doesNotMatch(rawBody, /src[\\/]/i);
  assert.doesNotMatch(rawBody, /D:\\/i);
}

describe("isDatabaseUnavailableError", () => {
  it("detects Prisma, pg, and Node connection errors including nested causes", () => {
    assert.equal(isDatabaseUnavailableError({ code: "P1001" }), true);
    assert.equal(isDatabaseUnavailableError({ code: "ECONNREFUSED" }), true);
    assert.equal(isDatabaseUnavailableError({ code: "57P03" }), true);
    assert.equal(
      isDatabaseUnavailableError({ name: "PrismaClientInitializationError" }),
      true,
    );
    assert.equal(
      isDatabaseUnavailableError(
        new Error("query failed", { cause: { code: "ENOTFOUND" } }),
      ),
      true,
    );
    assert.equal(isDatabaseUnavailableError(new Error("boom")), false);
    assert.equal(isDatabaseUnavailableError({ code: "P2002" }), false);
  });
});

describe("global Express error handler over HTTP", () => {
  let server: http.Server;
  let baseUrl: string;
  let nextError: Error;

  before(async () => {
    nextError = Object.assign(new Error("Can't reach database server at host:5432"), {
      code: "P1001",
    });

    const app = express();
    app.use(express.json());

    const failingAuth = createRequireAuth(async () => {
      throw nextError;
    });

    app.get("/api/profile", failingAuth, (_req, res) => {
      res.json({ ok: true });
    });

    app.get("/api/async-boom", async () => {
      throw new Error("unexpected failure at D:\\Projects\\twiggy-genie\\apps\\server\\src\\secret.ts:10");
    });

    app.all("/mcp", failingAuth, createMcpExpressHandler());

    app.use(globalErrorHandler);

    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        assert.ok(addr && typeof addr === "object");
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it("returns 503 JSON with no stack or paths when DB fails during requireAuth on REST", async () => {
    nextError = Object.assign(new Error("DB unreachable"), { code: "P1001" });

    const res = await fetch(`${baseUrl}/api/profile`, {
      headers: { Authorization: "Bearer some-token" },
    });
    const raw = await res.text();

    assert.equal(res.status, 503);
    assert.match(res.headers.get("content-type") ?? "", /application\/json/i);
    assertNoStackOrPaths(raw);

    const body = JSON.parse(raw) as { error: { code: string; message: string } };
    assert.equal(body.error.code, "DATABASE_UNAVAILABLE");
    assert.ok(body.error.message.length > 0);
  });

  it("returns 503 JSON with no stack or paths when DB fails during requireAuth on /mcp", async () => {
    nextError = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });

    const res = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        Authorization: "Bearer some-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const raw = await res.text();

    assert.equal(res.status, 503);
    assert.match(res.headers.get("content-type") ?? "", /application\/json/i);
    assertNoStackOrPaths(raw);

    const body = JSON.parse(raw) as { error: { code: string; message: string } };
    assert.equal(body.error.code, "DATABASE_UNAVAILABLE");
    assert.ok(body.error.message.length > 0);
  });

  it("returns 500 JSON with no stack or paths for unexpected async route errors", async () => {
    const res = await fetch(`${baseUrl}/api/async-boom`);
    const raw = await res.text();

    assert.equal(res.status, 500);
    assert.match(res.headers.get("content-type") ?? "", /application\/json/i);
    assertNoStackOrPaths(raw);

    const body = JSON.parse(raw) as { error: { code: string; message: string } };
    assert.equal(body.error.code, "INTERNAL_ERROR");
    assert.ok(body.error.message.length > 0);
  });
});
