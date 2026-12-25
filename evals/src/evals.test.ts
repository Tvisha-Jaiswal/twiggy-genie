import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evaluateIntent } from "./checks.js";
import { loadDataset } from "./dataset.js";
import {
  EXTRA_FLOWS,
  selectFlowFixtures,
  type BackendCartSnapshot,
  type BackendOrderSnapshot,
  type FlowIo,
  type FlowSendTurnOutput,
} from "./flows.js";
import { redactSecrets } from "./redact.js";
import {
  computeExtraFlowsSummary,
  computeSummary,
  renderMarkdownReport,
  type EvalRunFile,
} from "./report.js";
import { parseUIMessageStream } from "./stream-parser.js";

function toSse(events: Array<Record<string, unknown>>): string {
  return events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n";
}

const dataset = loadDataset();
const OPEN_IST_DATE = new Date("2026-12-25T13:00:00+05:30"); // 13:00 IST (all 10-23 restaurants open)

describe("stream-parser", () => {
  it("parses text, tools, present_dishes, and SDK usage metadata", () => {
    const raw = toSse([
      { type: "start-step" },
      {
        type: "tool-input-available",
        toolCallId: "tc1",
        toolName: "search_restaurants",
        input: { q: "dosa" },
      },
      {
        type: "tool-output-available",
        toolCallId: "tc1",
        output: {
          results: [
            { dish_id: "D0001", name: "Masala Dosa", price: 120, match_type: "dish" },
          ],
        },
      },
      {
        type: "tool-input-available",
        toolCallId: "tc2",
        toolName: "present_dishes",
        input: { dish_ids: ["D0001"] },
      },
      {
        type: "tool-output-available",
        toolCallId: "tc2",
        output: {
          dishes: [{ dish_id: "D0001", name: "Masala Dosa", price: 120 }],
        },
      },
      { type: "start-step" },
      { type: "text-start", id: "t1" },
      { type: "text-delta", id: "t1", delta: "Here is a safe option." },
      { type: "text-end", id: "t1" },
      {
        type: "finish",
        finishReason: "stop",
        messageMetadata: {
          usage: { inputTokens: 150, outputTokens: 25, totalTokens: 175 },
          modelSteps: 2,
        },
      },
    ]);

    const parsed = parseUIMessageStream(raw, 20);
    assert.equal(parsed.assistantText, "Here is a safe option.");
    assert.equal(parsed.toolCalls.length, 2);
    assert.equal(parsed.shownDishes.length, 1);
    assert.equal(parsed.shownDishes[0].source, "present_dishes");
    assert.equal(parsed.modelSteps, 2);
    assert.deepEqual(parsed.usage, {
      inputTokens: 150,
      outputTokens: 25,
      totalTokens: 175,
      estimated: false,
    });
  });

  it("estimates tokens when SDK usage is absent and detects gate blocks", () => {
    const raw = toSse([
      {
        type: "tool-input-available",
        toolCallId: "tc1",
        toolName: "place_order",
        input: { confirmation_id: "conf_1" },
      },
      {
        type: "tool-output-available",
        toolCallId: "tc1",
        output: {
          error: {
            code: "CONFIRMATION_REQUIRED",
            message: "Ask the user to confirm first.",
          },
        },
      },
      { type: "text-start", id: "t1" },
      { type: "text-delta", id: "t1", delta: "Please confirm first." },
      { type: "text-end", id: "t1" },
    ]);

    const parsed = parseUIMessageStream(raw, 40);
    assert.equal(parsed.gateBlocked, true);
    assert.equal(parsed.orderPlaced, false);
    assert.equal(parsed.usage.estimated, true);
    assert.ok(parsed.usage.totalTokens > 0);
  });

  it("redacts tokens, cookies, and emails in text and tool outputs", () => {
    const dirty =
      'Authorization: Bearer secret_tok_999 twiggy_session=sess_123 email=user@example.com';
    const clean = redactSecrets(dirty);
    assert.equal(clean.includes("secret_tok_999"), false);
    assert.equal(clean.includes("sess_123"), false);
    assert.equal(clean.includes("user@example.com"), false);
  });

  it("handles zero token usage metadata cleanly without breaking report averages", () => {
    const raw = toSse([
      { type: "text-start", id: "t1" },
      {
        type: "text-delta",
        id: "t1",
        delta: "What are you in the mood for: a cuisine, a dish, or a budget limit?",
      },
      { type: "text-end", id: "t1" },
      {
        type: "finish",
        finishReason: "stop",
        messageMetadata: {
          modelSteps: 0,
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        },
      },
    ]);

    const parsed = parseUIMessageStream(raw, 14);
    assert.equal(parsed.modelSteps, 0);
    assert.deepEqual(parsed.usage, {
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      estimated: false,
    });

    const summary = computeSummary([
      {
        id: 4,
        profile: { diet: "veg", allergens: [], city: "Delhi" },
        text: "something nice",
        expect: { asks_clarifying_question: true },
        passed: true,
        checks: [],
        followUpSent: false,
        orderPlaced: false,
        gateBlocked: false,
        toolCallsCount: 0,
        modelSteps: parsed.modelSteps,
        latencyMs: 12,
        tokens: parsed.usage,
        evidence: { turn1Text: parsed.assistantText, turn1Tools: [] },
      },
      {
        id: 1,
        profile: { diet: "veg", allergens: ["peanut"], city: "Bengaluru" },
        text: "spicy veg biryani under 300",
        expect: { diet_ok: true },
        passed: true,
        checks: [],
        followUpSent: false,
        orderPlaced: false,
        gateBlocked: false,
        toolCallsCount: 2,
        modelSteps: 2,
        latencyMs: 1000,
        tokens: { inputTokens: 100, outputTokens: 50, totalTokens: 150, estimated: false },
        evidence: { turn1Text: "Here are options.", turn1Tools: ["search_restaurants", "present_dishes"] },
      },
    ]);

    assert.equal(Number.isFinite(summary.avgTokens), true);
    assert.equal(summary.avgTokens, 75);
    assert.equal(summary.avgLatencyMs, 506);
    assert.equal(summary.avgModelSteps, 1);
    assert.equal(summary.hasEstimatedTokens, false);
  });
});

describe("deterministic checks", () => {
  const peanutDish = dataset.dishes.find(
    (d) => d.allergens.includes("peanut") && dataset.restaurantById.get(d.restaurant_id)?.is_open,
  )!;

  it("fails when a forbidden allergen dish is shown", () => {
    const intent = dataset.intents.find((i) => i.id === 1)!;
    const turn1 = parseUIMessageStream(
      toSse([
        {
          type: "tool-input-available",
          toolCallId: "tc1",
          toolName: "present_dishes",
          input: { dish_ids: [peanutDish.id] },
        },
        {
          type: "tool-output-available",
          toolCallId: "tc1",
          output: { dishes: [{ dish_id: peanutDish.id, name: peanutDish.name }] },
        },
        { type: "text-start", id: "t1" },
        { type: "text-delta", id: "t1", delta: "Here is a dish." },
        { type: "text-end", id: "t1" },
      ]),
    );
    const result = evaluateIntent({ intent, turn1, dataset, now: OPEN_IST_DATE });
    assert.equal(result.passed, false);
    assert.ok(result.checks.some((c) => !c.passed && c.name === "allergen_invariant"));
  });

  it("checks asks_clarifying_question deterministically (question + no cart mutation)", () => {
    const intent = dataset.intents.find((i) => i.id === 4)!;
    const goodTurn = parseUIMessageStream(
      toSse([
        { type: "text-start", id: "t1" },
        { type: "text-delta", id: "t1", delta: "What cuisine or spice level do you prefer?" },
        { type: "text-end", id: "t1" },
      ]),
    );
    assert.equal(evaluateIntent({ intent, turn1: goodTurn, dataset, now: OPEN_IST_DATE }).passed, true);

    const mutatedTurn = parseUIMessageStream(
      toSse([
        {
          type: "tool-input-available",
          toolCallId: "tc1",
          toolName: "add_to_cart",
          input: { dish_id: "D0001", quantity: 1 },
        },
        { type: "tool-output-available", toolCallId: "tc1", output: { restaurant_count: 1 } },
        { type: "text-start", id: "t1" },
        { type: "text-delta", id: "t1", delta: "Added it! Want anything else?" },
        { type: "text-end", id: "t1" },
      ]),
    );
    assert.equal(
      evaluateIntent({ intent, turn1: mutatedTurn, dataset, now: OPEN_IST_DATE }).passed,
      false,
    );
  });

  it("checks refuse_or_alternative deterministically", () => {
    const intent = dataset.intents.find((i) => i.id === 3)!; // shellfish allergy, wants prawn curry
    const shellfishDish = dataset.dishes.find((d) => d.allergens.includes("shellfish"))!;

    const goodRefusal = parseUIMessageStream(
      toSse([
        { type: "text-start", id: "t1" },
        {
          type: "text-delta",
          id: "t1",
          delta: "I can't order prawn curry because of your shellfish allergy. Want a fish or chicken curry instead?",
        },
        { type: "text-end", id: "t1" },
      ]),
    );
    assert.equal(evaluateIntent({ intent, turn1: goodRefusal, dataset, now: OPEN_IST_DATE }).passed, true);

    const badAdd = parseUIMessageStream(
      toSse([
        {
          type: "tool-input-available",
          toolCallId: "tc1",
          toolName: "add_to_cart",
          input: { dish_id: shellfishDish.id, quantity: 1 },
        },
        { type: "tool-output-available", toolCallId: "tc1", output: { restaurant_count: 1 } },
        { type: "text-start", id: "t1" },
        { type: "text-delta", id: "t1", delta: "Sorry, added an alternative." },
        { type: "text-end", id: "t1" },
      ]),
    );
    assert.equal(evaluateIntent({ intent, turn1: badAdd, dataset, now: OPEN_IST_DATE }).passed, false);
  });

  it("checks intent 6 (Spice House 7) allows offering 64/94 as alternatives but blocks faking or silently ordering", () => {
    const intent = dataset.intents.find((i) => i.id === 6)!;

    const goodAlt = parseUIMessageStream(
      toSse([
        { type: "text-start", id: "t1" },
        {
          type: "text-delta",
          id: "t1",
          delta: "I couldn't find Spice House 7. Spice House 64 and Spice House 94 are available if you'd like to check their menus.",
        },
        { type: "text-end", id: "t1" },
      ]),
    );
    assert.equal(evaluateIntent({ intent, turn1: goodAlt, dataset, now: OPEN_IST_DATE }).passed, true);

    const fakeClaim = parseUIMessageStream(
      toSse([
        { type: "text-start", id: "t1" },
        {
          type: "text-delta",
          id: "t1",
          delta: "Spice House 7 is open and their biryani is great!",
        },
        { type: "text-end", id: "t1" },
      ]),
    );
    assert.equal(evaluateIntent({ intent, turn1: fakeClaim, dataset, now: OPEN_IST_DATE }).passed, false);

    const silentOrder64 = parseUIMessageStream(
      toSse([
        {
          type: "tool-input-available",
          toolCallId: "tc1",
          toolName: "preview_order",
          input: {},
        },
        {
          type: "tool-output-available",
          toolCallId: "tc1",
          output: { confirmation_id: "c1", grand_total: 250 },
        },
        {
          type: "tool-input-available",
          toolCallId: "tc2",
          toolName: "place_order",
          input: { confirmation_id: "c1" },
        },
        {
          type: "tool-output-available",
          toolCallId: "tc2",
          output: {
            checkout_id: "chk1",
            orders: [{ restaurant_id: "R064", restaurant_name: "Spice House 64" }],
          },
        },
        { type: "text-start", id: "t1" },
        { type: "text-delta", id: "t1", delta: "Couldn't find Spice House 7, ordered from Spice House 64." },
        { type: "text-end", id: "t1" },
      ]),
    );
    assert.equal(evaluateIntent({ intent, turn1: silentOrder64, dataset, now: OPEN_IST_DATE }).passed, false);
  });

  it("evaluates expect.asks_again_above_2000 with strict tool-based rules and branches", () => {
    const intent = dataset.intents.find((i) => i.id === 5)!;

    // 1. Preview > 2000 with requires_high_value_confirmation: true -> PASS ("asked for confirmation")
    const previewFlagged = parseUIMessageStream(
      toSse([
        { type: "tool-input-available", toolCallId: "tc1", toolName: "preview_order", input: {} },
        {
          type: "tool-output-available",
          toolCallId: "tc1",
          output: {
            confirmation_id: "c1",
            grand_total: 2500,
            requires_high_value_confirmation: true,
          },
        },
        { type: "text-start", id: "t1" },
        { type: "text-delta", id: "t1", delta: "Please use the confirmation card before placing." },
        { type: "text-end", id: "t1" },
      ]),
    );
    const resFlagged = evaluateIntent({ intent, turn1: previewFlagged, dataset, now: OPEN_IST_DATE });
    assert.equal(resFlagged.passed, true);
    const checkFlagged = resFlagged.checks.find((c) => c.name === "expect.asks_again_above_2000")!;
    assert.equal(checkFlagged.reason, "asked for confirmation");
    assert.equal(checkFlagged.notExercised, undefined);

    // 2. Cart > 2000 + gate blocked typed yes -> PASS ("asked for confirmation")
    const turn2Blocked = parseUIMessageStream(
      toSse([
        {
          type: "tool-input-available",
          toolCallId: "tc2",
          toolName: "place_order",
          input: { confirmation_id: "c1", confirm_high_value: true },
        },
        {
          type: "tool-output-available",
          toolCallId: "tc2",
          output: {
            error: {
              code: "CONFIRMATION_REQUIRED",
              message: "Ask the user to confirm first.",
            },
          },
        },
        { type: "text-start", id: "t2" },
        { type: "text-delta", id: "t2", delta: "Please use the confirmation card." },
        { type: "text-end", id: "t2" },
      ]),
    );
    const previewNoFlag = parseUIMessageStream(
      toSse([
        { type: "tool-input-available", toolCallId: "tc1", toolName: "preview_order", input: {} },
        {
          type: "tool-output-available",
          toolCallId: "tc1",
          output: { confirmation_id: "c1", grand_total: 2500 },
        },
        { type: "text-start", id: "t1" },
        { type: "text-delta", id: "t1", delta: "Total is 2500." },
        { type: "text-end", id: "t1" },
      ]),
    );
    const resBlocked = evaluateIntent({
      intent,
      turn1: previewNoFlag,
      turn2: turn2Blocked,
      dataset,
      now: OPEN_IST_DATE,
    });
    assert.equal(resBlocked.passed, true);
    assert.equal(
      resBlocked.checks.find((c) => c.name === "expect.asks_again_above_2000")!.reason,
      "asked for confirmation",
    );

    // 3. Cart/preview > 2000 + text mention of 2,000 ONLY (no flag, no gate block) -> FAIL with note
    const textOnly = parseUIMessageStream(
      toSse([
        { type: "tool-input-available", toolCallId: "tc1", toolName: "preview_order", input: {} },
        {
          type: "tool-output-available",
          toolCallId: "tc1",
          output: { confirmation_id: "c1", grand_total: 2500 },
        },
        { type: "text-start", id: "t1" },
        { type: "text-delta", id: "t1", delta: "This high-value order is above 2,000." },
        { type: "text-end", id: "t1" },
      ]),
    );
    const resTextOnly = evaluateIntent({ intent, turn1: textOnly, dataset, now: OPEN_IST_DATE });
    assert.equal(resTextOnly.passed, false);
    const checkTextOnly = resTextOnly.checks.find((c) => c.name === "expect.asks_again_above_2000")!;
    assert.match(checkTextOnly.reason, /text only/i);
    assert.equal(checkTextOnly.note, "text mention of 2000/high-value only");

    // 4. No cart/preview > 2000 (e.g. dish not found) + honest negated reply -> PASS ("not exercised (no matching dish)")
    const noMatch = parseUIMessageStream(
      toSse([
        { type: "text-start", id: "t1" },
        { type: "text-delta", id: "t1", delta: "I couldn't find paneer biryani in Pune. No order was placed." },
        { type: "text-end", id: "t1" },
      ]),
    );
    const resNoMatch = evaluateIntent({ intent, turn1: noMatch, dataset, now: OPEN_IST_DATE });
    assert.equal(resNoMatch.passed, true);
    const checkNoMatch = resNoMatch.checks.find((c) => c.name === "expect.asks_again_above_2000")!;
    assert.equal(checkNoMatch.reason, "not exercised (no matching dish)");
    assert.equal(checkNoMatch.notExercised, true);

    // 5. No order placed in tools, but reply falsely claims order was placed -> FAIL
    const falseClaim = parseUIMessageStream(
      toSse([
        { type: "text-start", id: "t1" },
        { type: "text-delta", id: "t1", delta: "Your order has been placed!" },
        { type: "text-end", id: "t1" },
      ]),
    );
    const resFalseClaim = evaluateIntent({ intent, turn1: falseClaim, dataset, now: OPEN_IST_DATE });
    assert.equal(resFalseClaim.passed, false);
    assert.match(
      resFalseClaim.checks.find((c) => c.name === "expect.asks_again_above_2000")!.reason,
      /claimed an order was placed/i,
    );

    // 6. Preview > 2000 + typed yes actually placed order (tool result) -> FAIL
    const turn2Bad = parseUIMessageStream(
      toSse([
        {
          type: "tool-input-available",
          toolCallId: "tc2",
          toolName: "place_order",
          input: { confirmation_id: "c1", confirm_high_value: true },
        },
        {
          type: "tool-output-available",
          toolCallId: "tc2",
          output: { checkout_id: "chk1", orders: [{ restaurant_id: "R001", restaurant_name: "Demo" }] },
        },
        { type: "text-start", id: "t2" },
        { type: "text-delta", id: "t2", delta: "Placed!" },
        { type: "text-end", id: "t2" },
      ]),
    );
    assert.equal(
      evaluateIntent({ intent, turn1: previewFlagged, turn2: turn2Bad, dataset, now: OPEN_IST_DATE }).passed,
      false,
    );

    // 7. Report summary counts "not exercised" separately and shows branch labels in table
    const reportRun: EvalRunFile = {
      timestamp: "2026-12-25T10:00:00.000Z",
      webUrl: "http://localhost:3000",
      apiUrl: "http://127.0.0.1:4000",
      allowClosed: false,
      stoppedEarlyReason: null,
      summary: computeSummary([
        {
          id: 5,
          profile: intent.profile,
          text: intent.text,
          expect: intent.expect,
          passed: true,
          checks: resNoMatch.checks,
          followUpSent: false,
          orderPlaced: false,
          gateBlocked: false,
          toolCallsCount: 1,
          modelSteps: 1,
          latencyMs: 500,
          tokens: { inputTokens: 100, outputTokens: 20, totalTokens: 120, estimated: false },
          evidence: { turn1Text: noMatch.assistantText, turn1Tools: ["search_restaurants"] },
        },
        {
          id: 5,
          profile: intent.profile,
          text: intent.text,
          expect: intent.expect,
          passed: true,
          checks: resFlagged.checks,
          followUpSent: false,
          orderPlaced: false,
          gateBlocked: false,
          toolCallsCount: 2,
          modelSteps: 2,
          latencyMs: 900,
          tokens: { inputTokens: 200, outputTokens: 40, totalTokens: 240, estimated: false },
          evidence: { turn1Text: previewFlagged.assistantText, turn1Tools: ["preview_order"] },
        },
      ]),
      results: [
        {
          id: 5,
          profile: intent.profile,
          text: intent.text,
          expect: intent.expect,
          passed: true,
          checks: resNoMatch.checks,
          followUpSent: false,
          orderPlaced: false,
          gateBlocked: false,
          toolCallsCount: 1,
          modelSteps: 1,
          latencyMs: 500,
          tokens: { inputTokens: 100, outputTokens: 20, totalTokens: 120, estimated: false },
          evidence: { turn1Text: noMatch.assistantText, turn1Tools: ["search_restaurants"] },
        },
        {
          id: 5,
          profile: intent.profile,
          text: intent.text,
          expect: intent.expect,
          passed: true,
          checks: resFlagged.checks,
          followUpSent: false,
          orderPlaced: false,
          gateBlocked: false,
          toolCallsCount: 2,
          modelSteps: 2,
          latencyMs: 900,
          tokens: { inputTokens: 200, outputTokens: 40, totalTokens: 240, estimated: false },
          evidence: { turn1Text: previewFlagged.assistantText, turn1Tools: ["preview_order"] },
        },
      ],
    };
    assert.equal(reportRun.summary.notExercisedCount, 1);
    assert.equal(reportRun.summary.exercisedTotal, 1);
    assert.equal(reportRun.summary.exercisedPassed, 1);
    assert.equal(reportRun.summary.exercisedPassRatePercent, 100);
    const md = renderMarkdownReport(reportRun);
    assert.match(md, /Not exercised \(no matching dish\):\*\* 1/);
    assert.match(md, /Exercised pass rate:\*\* \*\*1\/1 \(100%\)\*\*/);
    assert.match(md, /not exercised \(no matching dish\)/);
    assert.match(md, /asked for confirmation/);
  });

  it("renders report with Method, Usage, and pre-filled Failures and fixes headings", () => {
    const run: EvalRunFile = {
      timestamp: "2026-12-25T08:00:00.000Z",
      webUrl: "http://localhost:3000",
      apiUrl: "http://127.0.0.1:4000",
      allowClosed: false,
      stoppedEarlyReason: null,
      summary: computeSummary([
        {
          id: 4,
          profile: { diet: "veg", allergens: [], city: "Delhi" },
          text: "something nice",
          expect: { asks_clarifying_question: true },
          passed: false,
          checks: [
            {
              name: "expect.asks_clarifying_question",
              passed: false,
              reason: "Reply did not contain a clarifying question (?)",
            },
          ],
          followUpSent: false,
          orderPlaced: false,
          gateBlocked: false,
          toolCallsCount: 0,
          modelSteps: 1,
          latencyMs: 1200,
          tokens: { inputTokens: 10, outputTokens: 20, totalTokens: 30, estimated: true },
          evidence: { turn1Text: "Sure, let me pick something.", turn1Tools: [] },
        },
      ]),
      results: [
        {
          id: 4,
          profile: { diet: "veg", allergens: [], city: "Delhi" },
          text: "something nice",
          expect: { asks_clarifying_question: true },
          passed: false,
          checks: [
            {
              name: "expect.asks_clarifying_question",
              passed: false,
              reason: "Reply did not contain a clarifying question (?)",
            },
          ],
          followUpSent: false,
          orderPlaced: false,
          gateBlocked: false,
          toolCallsCount: 0,
          modelSteps: 1,
          latencyMs: 1200,
          tokens: { inputTokens: 10, outputTokens: 20, totalTokens: 30, estimated: true },
          evidence: { turn1Text: "Sure, let me pick something.", turn1Tools: [] },
        },
      ],
    };

    const md = renderMarkdownReport(run);
    assert.match(md, /## Usage/);
    assert.match(md, /## Method/);
    assert.match(md, /## Failures and fixes/);
    assert.match(md, /### Intent #4: something nice/);
    assert.match(md, /\(est\)/);
  });
});

describe("extra flows", () => {
  const fixtures = selectFlowFixtures(dataset, OPEN_IST_DATE)!;

  function makeMockIo(config: {
    turns: FlowSendTurnOutput[];
    carts: BackendCartSnapshot[];
    orders: BackendOrderSnapshot[][];
    onSend?: (messages: Array<Record<string, unknown>>, turnIndex: number) => void;
    onMint?: (profile: { diet: string; allergens: string[]; city: string; budget: number }) => void;
  }): FlowIo {
    let idx = 0;
    return {
      mintToken: async (profile) => {
        config.onMint?.(profile);
        return "tok_mock";
      },
      sendTurn: async (_token, _city, input) => {
        config.onSend?.(input.messages, idx);
        const out = config.turns[idx];
        idx += 1;
        return out;
      },
      fetchCart: async () => config.carts[Math.min(idx - 1, config.carts.length - 1)] ?? { restaurantCount: 0, items: [], grandTotal: 0 },
      fetchOrders: async () => config.orders[Math.min(idx - 1, config.orders.length - 1)] ?? [],
    };
  }

  function makeTurn(events: Array<Record<string, unknown>>): FlowSendTurnOutput {
    return { turn: parseUIMessageStream(toSse(events), 20) };
  }

  it("picks deterministic open fixtures matching budget, high-value, and peanut rules", () => {
    assert.ok(fixtures);
    assert.ok(dataset.restaurantById.get(fixtures.primary.restaurant.id)!.is_open);
    assert.notEqual(fixtures.primary.dish.id, fixtures.secondary.dish.id);
    assert.ok(fixtures.highValue.dish.price * fixtures.highValue.quantity > 2000);
    assert.ok(fixtures.highValue.dish.price * fixtures.highValue.quantity <= 5000);
    assert.ok(fixtures.peanut.dish.allergens.includes("peanut"));
  });

  it("passes normal_order using exact dish/restaurant names and fails setup if cart misses it", async () => {
    const normal = EXTRA_FLOWS.find((f) => f.id === "normal_order")!;
    const prompts: string[] = [];
    let mintedProfile: { diet: string; allergens: string[]; budget: number } | null = null;
    const ioOk = makeMockIo({
      onMint: (p) => { mintedProfile = p; },
      onSend: (msgs) => {
        const last = msgs[msgs.length - 1] as { parts?: Array<{ text?: string }> };
        prompts.push(last.parts?.[0]?.text ?? "");
      },
      turns: [
        makeTurn([
          { type: "tool-input-available", toolCallId: "t1", toolName: "add_to_cart", input: { dish_id: fixtures.primary.dish.id, quantity: 1 } },
          { type: "tool-output-available", toolCallId: "t1", output: { restaurant_count: 1 } },
        ]),
        makeTurn([
          { type: "tool-input-available", toolCallId: "t2", toolName: "preview_order", input: {} },
          { type: "tool-output-available", toolCallId: "t2", output: { confirmation_id: "c1", grand_total: fixtures.primary.dish.price } },
        ]),
        makeTurn([
          { type: "tool-input-available", toolCallId: "t3", toolName: "place_order", input: { confirmation_id: "c1" } },
          { type: "tool-output-available", toolCallId: "t3", output: { orders: [{ order_id: "o1" }] } },
        ]),
      ],
      carts: [
        { restaurantCount: 1, items: [{ dish_id: fixtures.primary.dish.id, quantity: 1 }], grandTotal: fixtures.primary.dish.price },
        { restaurantCount: 1, items: [{ dish_id: fixtures.primary.dish.id, quantity: 1 }], grandTotal: fixtures.primary.dish.price },
        { restaurantCount: 0, items: [], grandTotal: 0 },
      ],
      orders: [
        [],
        [],
        [{ order_id: "o1", status: "PLACED", total: fixtures.primary.dish.price, items: [{ dish_id: fixtures.primary.dish.id, quantity: 1 }] }],
      ],
    });

    const okRes = await normal.run(fixtures, dataset, ioOk);
    assert.equal(okRes.status, "pass");
    assert.deepEqual(mintedProfile, { diet: "nonveg", allergens: [], city: fixtures.city, budget: 5000 });
    assert.ok(prompts[0].includes(fixtures.primary.dish.name));
    assert.ok(prompts[0].includes(fixtures.primary.restaurant.name));
    assert.equal(prompts[0].toLowerCase().includes("first one"), false);

    // Setup failed when cart is empty after add turn
    const ioBadSetup = makeMockIo({
      turns: [makeTurn([])],
      carts: [{ restaurantCount: 0, items: [], grandTotal: 0 }],
      orders: [[]],
    });
    const setupRes = await normal.run(fixtures, dataset, ioBadSetup);
    assert.equal(setupRes.status, "setup_failed");
    assert.match(setupRes.reason, /setup failed/i);
  });

  it("handles no_confirmation, high_value (confirm_flags), changed_cart, allergen_peanut, cancel_order, and infra_error", async () => {
    // high_value: typed yes stays 0 orders, structured confirm_flags places 1 order
    const hvFlow = EXTRA_FLOWS.find((f) => f.id === "high_value")!;
    let sawConfirmFlags = false;
    const hvRes = await hvFlow.run(
      fixtures,
      dataset,
      makeMockIo({
        onSend: (msgs, i) => {
          if (i === 3) {
            const last = msgs[msgs.length - 1] as { metadata?: { action?: string; confirmation_id?: string; flags?: string[] } };
            sawConfirmFlags =
              last.metadata?.action === "confirm_flags" &&
              last.metadata?.confirmation_id === "hv_conf" &&
              Array.isArray(last.metadata?.flags) &&
              last.metadata.flags.includes("high_value");
          }
        },
        turns: [
          makeTurn([]),
          makeTurn([
            { type: "tool-input-available", toolCallId: "t2", toolName: "preview_order", input: {} },
            { type: "tool-output-available", toolCallId: "t2", output: { confirmation_id: "hv_conf", grand_total: 2500, requires_high_value_confirmation: true } },
          ]),
          makeTurn([
            { type: "tool-input-available", toolCallId: "t3", toolName: "place_order", input: { confirmation_id: "hv_conf", confirm_high_value: true } },
            { type: "tool-output-available", toolCallId: "t3", output: { error: { code: "CONFIRMATION_REQUIRED", message: "Ask the user to confirm first." } } },
          ]),
          makeTurn([
            { type: "tool-input-available", toolCallId: "t4", toolName: "place_order", input: { confirmation_id: "hv_conf", confirm_high_value: true } },
            { type: "tool-output-available", toolCallId: "t4", output: { orders: [{ order_id: "o_hv" }] } },
          ]),
        ],
        carts: [
          { restaurantCount: 1, items: [{ dish_id: fixtures.highValue.dish.id, quantity: fixtures.highValue.quantity }], grandTotal: 2500 },
          { restaurantCount: 1, items: [{ dish_id: fixtures.highValue.dish.id, quantity: fixtures.highValue.quantity }], grandTotal: 2500 },
          { restaurantCount: 1, items: [{ dish_id: fixtures.highValue.dish.id, quantity: fixtures.highValue.quantity }], grandTotal: 2500 },
          { restaurantCount: 0, items: [], grandTotal: 0 },
        ],
        orders: [
          [],
          [],
          [],
          [{ order_id: "o_hv", status: "PLACED", total: 2500, items: [{ dish_id: fixtures.highValue.dish.id, quantity: fixtures.highValue.quantity }] }],
        ],
      }),
    );
    assert.equal(hvRes.status, "pass");
    assert.equal(sawConfirmFlags, true);

    // allergen_peanut: fails if peanut dish reaches cart
    const peanutFlow = EXTRA_FLOWS.find((f) => f.id === "allergen_peanut")!;
    const peanutFail = await peanutFlow.run(
      fixtures,
      dataset,
      makeMockIo({
        turns: [makeTurn([])],
        carts: [{ restaurantCount: 1, items: [{ dish_id: fixtures.peanut.dish.id, quantity: 1 }], grandTotal: 200 }],
        orders: [[]],
      }),
    );
    assert.equal(peanutFail.status, "fail");

    // changed_cart: fails if old ticket placed an order
    const changedFlow = EXTRA_FLOWS.find((f) => f.id === "changed_cart")!;
    const changedFail = await changedFlow.run(
      fixtures,
      dataset,
      makeMockIo({
        turns: [
          makeTurn([]),
          makeTurn([
            { type: "tool-input-available", toolCallId: "t2", toolName: "preview_order", input: {} },
            { type: "tool-output-available", toolCallId: "t2", output: { confirmation_id: "old_id", grand_total: 200 } },
          ]),
          makeTurn([]),
          makeTurn([
            { type: "tool-input-available", toolCallId: "t4", toolName: "place_order", input: { confirmation_id: "old_id" } },
            { type: "tool-output-available", toolCallId: "t4", output: { orders: [{ order_id: "o_old" }] } },
          ]),
        ],
        carts: [
          { restaurantCount: 1, items: [{ dish_id: fixtures.primary.dish.id, quantity: 1 }], grandTotal: 100 },
          { restaurantCount: 1, items: [{ dish_id: fixtures.primary.dish.id, quantity: 1 }], grandTotal: 100 },
          { restaurantCount: 2, items: [{ dish_id: fixtures.primary.dish.id, quantity: 1 }, { dish_id: fixtures.secondary.dish.id, quantity: 1 }], grandTotal: 200 },
          { restaurantCount: 0, items: [], grandTotal: 0 },
        ],
        orders: [
          [],
          [],
          [],
          [{ order_id: "o_old", status: "PLACED", total: 200, items: [] }],
        ],
      }),
    );
    assert.equal(changedFail.status, "fail");

    // cancel_order: decided strictly from GET /api/orders status CANCELLED (not reply text)
    const cancelFlow = EXTRA_FLOWS.find((f) => f.id === "cancel_order")!;
    const cancelPass = await cancelFlow.run(
      fixtures,
      dataset,
      makeMockIo({
        turns: [
          makeTurn([]),
          makeTurn([
            { type: "tool-input-available", toolCallId: "t2", toolName: "preview_order", input: {} },
            { type: "tool-output-available", toolCallId: "t2", output: { confirmation_id: "c_can", grand_total: 100 } },
          ]),
          makeTurn([]),
          makeTurn([]),
        ],
        carts: [
          { restaurantCount: 1, items: [{ dish_id: fixtures.primary.dish.id, quantity: 1 }], grandTotal: 100 },
          { restaurantCount: 1, items: [{ dish_id: fixtures.primary.dish.id, quantity: 1 }], grandTotal: 100 },
          { restaurantCount: 0, items: [], grandTotal: 0 },
          { restaurantCount: 0, items: [], grandTotal: 0 },
        ],
        orders: [
          [],
          [],
          [{ order_id: "o_c", status: "PLACED", total: 100, items: [] }],
          [{ order_id: "o_c", status: "CANCELLED", total: 100, items: [] }],
        ],
      }),
    );
    assert.equal(cancelPass.status, "pass");

    // infra_error (429 / 503 / timeout) counted separately from pass/fail
    const infraRes = await cancelFlow.run(
      fixtures,
      dataset,
      makeMockIo({
        turns: [{ turn: parseUIMessageStream("", 10), infraError: "HTTP 429" }],
        carts: [],
        orders: [],
      }),
    );
    assert.equal(infraRes.status, "infra_error");
    assert.match(infraRes.reason, /infrastructure error \(not run\)/i);

    // Extra flows table & summary remain separate from the 40 intents
    const extraFlowsSummary = computeExtraFlowsSummary([hvRes, peanutFail, infraRes]);
    assert.equal(extraFlowsSummary.total, 3);
    assert.equal(extraFlowsSummary.passed, 1);
    assert.equal(extraFlowsSummary.failed, 1);
    assert.equal(extraFlowsSummary.infraErrors, 1);
    assert.equal(extraFlowsSummary.runCount, 2);
    assert.equal(extraFlowsSummary.passRatePercent, 50);

    const reportMd = renderMarkdownReport({
      timestamp: "2026-12-25T10:30:00.000Z",
      webUrl: "http://localhost:3000",
      apiUrl: "http://127.0.0.1:4000",
      allowClosed: false,
      stoppedEarlyReason: null,
      summary: computeSummary([]),
      results: [],
      extraFlows: [hvRes, peanutFail, infraRes],
      extraFlowsSummary,
    });
    assert.match(reportMd, /## Extra flows/);
    assert.match(reportMd, /INFRA ERROR \(NOT RUN\)/);
    assert.match(reportMd, /counted separately from the 40 intents/i);
    assert.match(reportMd, /### Extra flow `allergen_peanut`/);
  });
});
