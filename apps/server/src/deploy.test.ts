import assert from "node:assert/strict";
import http from "node:http";
import { after, before, describe, it } from "node:test";
import { createApp } from "./app.js";
import { parseAllowedOrigins } from "./cors.js";

describe("deployment readiness: health, lazy DB, and CORS", () => {
  it("parses ALLOWED_ORIGINS safely and never allows wildcard *", () => {
    assert.deepEqual(parseAllowedOrigins(undefined), ["http://localhost:3000"]);
    assert.deepEqual(parseAllowedOrigins(""), ["http://localhost:3000"]);
    assert.deepEqual(parseAllowedOrigins("*"), []);
    assert.deepEqual(
      parseAllowedOrigins("https://app.example.com, * , https://other.example.com/"),
      ["https://app.example.com", "https://other.example.com/"],
    );
  });

  it("imports app/db cleanly without DATABASE_URL set", async () => {
    const previous = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      const app = createApp({ allowedOrigins: undefined });
      assert.ok(app);
    } finally {
      if (previous !== undefined) {
        process.env.DATABASE_URL = previous;
      }
    }
  });

  describe("HTTP /health and CORS", () => {
    let server: http.Server;
    let baseUrl: string;
    const previousDbUrl = process.env.DATABASE_URL;

    before(async () => {
      // Point at an unreachable local port to prove /health needs no DB connection.
      process.env.DATABASE_URL = "postgresql://invalid:invalid@127.0.0.1:1/nonexistent";

      const app = createApp({
        allowedOrigins: "https://web.example.com,https://admin.example.com,*",
      });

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
      if (previousDbUrl !== undefined) {
        process.env.DATABASE_URL = previousDbUrl;
      } else {
        delete process.env.DATABASE_URL;
      }
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    });

    it("returns 200 on /health without auth even when database is unreachable", async () => {
      const res = await fetch(`${baseUrl}/health`);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { status: "ok" });
    });

    it("allows configured origin with Authorization header on preflight and never emits *", async () => {
      const res = await fetch(`${baseUrl}/search`, {
        method: "OPTIONS",
        headers: {
          Origin: "https://web.example.com",
          "Access-Control-Request-Method": "GET",
          "Access-Control-Request-Headers": "Authorization",
        },
      });
      assert.equal(res.status, 204);
      assert.equal(res.headers.get("access-control-allow-origin"), "https://web.example.com");
      assert.notEqual(res.headers.get("access-control-allow-origin"), "*");
      assert.match(res.headers.get("access-control-allow-headers") ?? "", /Authorization/i);
    });

    it("omits Access-Control-Allow-Origin for disallowed origins", async () => {
      const res = await fetch(`${baseUrl}/health`, {
        headers: { Origin: "https://evil.example.com" },
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("access-control-allow-origin"), null);
    });
  });
});
