import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { redactSecrets, scanForLeaks } from "./leak-scanner.js";

describe("leak scanner self-test", () => {
  it("allows normal human messages (including words containing 'at ')", () => {
    const safeMessages = [
      "Please say that you ate",
      "Order placed at 7:30 pm",
      "Great choice! Enjoy your meal at the restaurant.",
      "Look at the cart before placing your order.",
      "Invalid quantity. Provide a whole number from 1 to 50.",
      "No dish matched your request. Try a different filter.",
    ];
    for (const msg of safeMessages) {
      assert.deepEqual(scanForLeaks(msg), [], `expected no leak for: ${msg}`);
    }
  });

  it("flags stack traces, file paths, node_modules, line numbers, and SQL/Prisma internals", () => {
    const samples = [
      "Error: boom\n    at handleOrder (src/commerce/index.ts:120:15)",
      "at file:///app/dist/index.js:42:9",
      '{"error":"bad","stack":"Error: fail"}',
      "Failed at D:\\Projects\\twiggy-genie\\apps\\server\\src\\auth.ts",
      "Read /app/src/index.ts failed",
      "loaded from node_modules/@prisma/client/index.js",
      "crash in handler.ts:44:3",
      "SELECT id, email FROM users WHERE id = 1",
      "INSERT INTO orders (total) VALUES (500)",
      "DELETE FROM tokens WHERE user_id = 1",
      "prisma.user.findUnique failed",
      "PrismaClientKnownRequestError",
    ];
    for (const sample of samples) {
      assert.ok(
        scanForLeaks(sample).length > 0,
        `expected leak detection for: ${sample}`,
      );
    }
  });

  it("redacts tokens, emails, passwords, and Authorization headers", () => {
    const dirty =
      'Authorization: Bearer abc.def.ghi {"token":"xyz","password":"pw","email":"alice@example.com"}';
    const clean = redactSecrets(dirty);
    assert.equal(clean.includes("abc.def.ghi"), false);
    assert.equal(clean.includes("xyz"), false);
    assert.equal(clean.includes("alice@example.com"), false);
    assert.match(clean, /\[REDACTED\]/);
    assert.match(clean, /\[REDACTED_EMAIL\]/);
  });
});
