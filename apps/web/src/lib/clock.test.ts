import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getConfirmationCardStatus } from "@/components/OrderConfirmCard";
import { formatIndiaTime } from "./chat-prompt";
import { createClock } from "./clock";
import { extractPreviewSummaryFromOutput } from "./confirmation-gate";

describe("dev-only web test clock (TEST_NOW_IST)", () => {
  it("returns real time with offset 0 when no override is set", () => {
    let realMs = Date.parse("2026-06-15T10:00:00.000Z");
    const clock = createClock({}, () => realMs, { warn: () => undefined });

    assert.equal(clock.isOverrideActive(), false);
    assert.equal(clock.getOffsetMs(), 0);
    assert.equal(clock.now().getTime(), realMs);

    realMs += 15_000;
    assert.equal(clock.now().getTime(), realMs);
  });

  it("applies TEST_NOW_IST in Asia/Kolkata, keeps advancing, and formats prompt India time", () => {
    const warnings: string[] = [];
    let realMs = Date.parse("2026-06-15T00:00:00.000Z");
    const clock = createClock(
      { NODE_ENV: "development", TEST_NOW_IST: "2026-06-15T13:05" },
      () => realMs,
      { warn: (m) => warnings.push(m) },
    );

    const expectedMs = Date.parse("2026-06-15T13:05:00+05:30");
    assert.equal(clock.isOverrideActive(), true);
    assert.equal(clock.now().getTime(), expectedMs);
    assert.match(formatIndiaTime(clock.now()), /01:05 pm/i);
    assert.ok(warnings.some((w) => w.includes("DEV TEST CLOCK ACTIVE")));

    realMs += 60_000;
    assert.equal(clock.now().getTime(), expectedMs + 60_000);
  });

  it("ignores invalid values and production/Render/Vercel environments with warnings", () => {
    const realMs = Date.parse("2026-06-15T10:00:00.000Z");

    const invalidWarnings: string[] = [];
    const invalidClock = createClock(
      { NODE_ENV: "development", TEST_NOW_IST: "2026-02-30T10:00" },
      () => realMs,
      { warn: (m) => invalidWarnings.push(m) },
    );
    assert.equal(invalidClock.isOverrideActive(), false);
    assert.equal(invalidClock.getOffsetMs(), 0);
    assert.ok(invalidWarnings.some((w) => w.includes("Invalid TEST_NOW_IST")));

    const hostedEnvs: Array<Record<string, string | undefined>> = [
      { NODE_ENV: "production", TEST_NOW_IST: "2026-06-15T13:00" },
      { NODE_ENV: "development", RENDER: "true", TEST_NOW_IST: "2026-06-15T13:00" },
      { NODE_ENV: "development", VERCEL: "1", TEST_NOW_IST: "2026-06-15T13:00" },
    ];
    for (const env of hostedEnvs) {
      const warnings: string[] = [];
      const clock = createClock(env, () => realMs, {
        warn: (m) => warnings.push(m),
      });
      assert.equal(clock.isOverrideActive(), false);
      assert.equal(clock.getOffsetMs(), 0);
      assert.ok(warnings.some((w) => w.includes("ignored")));
    }
  });

  it("does NOT show a fresh preview as expired when the test clock is earlier than real time", () => {
    // Real browser time is 2026-12-24 02:15 IST, while test clock is set earlier (2026-06-15 13:00 IST).
    const realNowMs = Date.parse("2026-12-24T02:15:00+05:30");
    const clock = createClock(
      { NODE_ENV: "development", TEST_NOW_IST: "2026-06-15T13:00" },
      () => realNowMs,
      { warn: () => undefined },
    );

    const serverOffsetMs = clock.getOffsetMs();
    assert.ok(serverOffsetMs < 0, "expected test clock offset to be negative");

    const freshPreview = extractPreviewSummaryFromOutput({
      confirmation_id: "conf_early_clock",
      expires_at: new Date(clock.now().getTime() + 5 * 60_000).toISOString(),
      grand_total: 2500,
      restaurant_count: 1,
      requires_high_value_confirmation: true,
    })!;

    // Using raw real time would wrongly treat the preview as expired...
    assert.equal(
      getConfirmationCardStatus({
        preview: freshPreview,
        isLatestPreview: true,
        wasCancelled: false,
        wasConfirmedOrPlaced: false,
        nowMs: realNowMs,
      }),
      "expired",
    );

    // ...whereas real browser time + server clockOffsetMs keeps it active!
    assert.equal(
      getConfirmationCardStatus({
        preview: freshPreview,
        isLatestPreview: true,
        wasCancelled: false,
        wasConfirmedOrPlaced: false,
        nowMs: realNowMs + serverOffsetMs,
      }),
      "active",
    );
  });
});
