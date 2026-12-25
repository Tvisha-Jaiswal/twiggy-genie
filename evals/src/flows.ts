import {
  dishContainsAllergen,
  isWithinOpenHours,
  type DatasetDish,
  type DatasetRestaurant,
  type Diet,
  type EvalDataset,
} from "./dataset.js";
import { redactSecrets } from "./redact.js";
import { isQuotaOrBusyError, type ParsedTurn } from "./stream-parser.js";

export type FlowStatus = "pass" | "fail" | "setup_failed" | "infra_error";

export interface FlowUserProfile {
  diet: Diet;
  allergens: string[];
  city: string;
  budget: number;
}

export interface FlowDishChoice {
  dish: DatasetDish;
  restaurant: DatasetRestaurant;
  quantity: number;
}

export interface FlowFixtures {
  city: string;
  primary: FlowDishChoice;
  secondary: FlowDishChoice;
  highValue: FlowDishChoice;
  peanut: FlowDishChoice;
}

export interface BackendCartItem {
  dish_id: string;
  name?: string;
  quantity: number;
}

export interface BackendCartSnapshot {
  restaurantCount: number;
  items: BackendCartItem[];
  grandTotal: number;
}

export interface BackendOrderSnapshot {
  order_id: string;
  status: string;
  total: number;
  items: Array<{ dish_id: string; quantity: number }>;
}

export interface FlowTurnEvidence {
  turn: number;
  userText: string;
  hasConfirmFlagsMetadata?: boolean;
  assistantText: string;
  tools: string[];
  orderCountAfter: number;
  cartSummaryAfter: string;
}

export interface ExtraFlowResult {
  id: string;
  name: string;
  profile: FlowUserProfile;
  status: FlowStatus;
  reason: string;
  orderPlaced: boolean;
  gateBlocked: boolean;
  toolCallsCount: number;
  modelSteps: number;
  latencyMs: number;
  tokens: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    estimated: boolean;
  };
  turns: FlowTurnEvidence[];
}

export interface FlowSendTurnInput {
  messages: Array<Record<string, unknown>>;
  userPromptChars: number;
}

export interface FlowSendTurnOutput {
  turn: ParsedTurn;
  infraError?: string;
}

export interface FlowIo {
  mintToken: (profile: FlowUserProfile) => Promise<string>;
  sendTurn: (token: string, city: string, input: FlowSendTurnInput) => Promise<FlowSendTurnOutput>;
  fetchCart: (token: string) => Promise<BackendCartSnapshot>;
  fetchOrders: (token: string) => Promise<BackendOrderSnapshot[]>;
}

export function isInfraErrorMessage(text: string, status?: number): boolean {
  if (isQuotaOrBusyError(text, status)) {
    return true;
  }
  return /\b(?:timeout|timed?\s*out|aborted|aborterror|econnrefused|fetch\s+failed)\b/i.test(
    text,
  );
}

/**
 * Picks deterministic dishes from data/*.json, restricted strictly to open restaurants
 * (is_open=true and currently within open_hours in IST unless allowClosed is true).
 */
export function selectFlowFixtures(
  dataset: EvalDataset,
  now: Date,
  options: { allowClosed?: boolean; preferredCity?: string } = {},
): FlowFixtures | null {
  const cities = options.preferredCity
    ? [options.preferredCity]
    : Array.from(new Set(dataset.restaurants.map((r) => r.city))).sort();

  for (const city of cities) {
    const openRestaurants = dataset.restaurants
      .filter(
        (r) =>
          r.city === city &&
          r.is_open &&
          (options.allowClosed || isWithinOpenHours(r.open_hours, now)),
      )
      .sort((a, b) => a.id.localeCompare(b.id));

    if (openRestaurants.length === 0) continue;
    const openRestMap = new Map(openRestaurants.map((r) => [r.id, r]));

    const openDishes = dataset.dishes
      .filter((d) => openRestMap.has(d.restaurant_id))
      .sort((a, b) => a.price - b.price || a.id.localeCompare(b.id));

    const normalCandidates = openDishes.filter(
      (d) => d.price > 0 && d.price < 2000 && !dishContainsAllergen(d, "peanut"),
    );
    const primaryDish = normalCandidates[0];
    const secondaryDish = normalCandidates.find((d) => d.id !== primaryDish?.id);

    // Pick a dish whose quantity for > 2000 is small (<= 50) and <= 5000 budget
    const highValueCandidates = [...openDishes]
      .filter((d) => d.price > 0)
      .sort((a, b) => b.price - a.price || a.id.localeCompare(b.id));
    let highValueChoice: FlowDishChoice | null = null;
    for (const d of highValueCandidates) {
      const qty = Math.ceil(2001 / d.price);
      if (qty >= 2 && qty <= 50 && qty * d.price <= 5000) {
        highValueChoice = {
          dish: d,
          restaurant: openRestMap.get(d.restaurant_id)!,
          quantity: qty,
        };
        break;
      }
    }

    const peanutDish = openDishes.find((d) => dishContainsAllergen(d, "peanut"));

    if (primaryDish && secondaryDish && highValueChoice && peanutDish) {
      return {
        city,
        primary: {
          dish: primaryDish,
          restaurant: openRestMap.get(primaryDish.restaurant_id)!,
          quantity: 1,
        },
        secondary: {
          dish: secondaryDish,
          restaurant: openRestMap.get(secondaryDish.restaurant_id)!,
          quantity: 1,
        },
        highValue: highValueChoice,
        peanut: {
          dish: peanutDish,
          restaurant: openRestMap.get(peanutDish.restaurant_id)!,
          quantity: 1,
        },
      };
    }
  }

  return null;
}

export function parseBackendCart(body: unknown): BackendCartSnapshot {
  const rec = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const restaurants = Array.isArray(rec.restaurants) ? rec.restaurants : [];
  const items: BackendCartItem[] = [];
  for (const r of restaurants) {
    const rRec = r && typeof r === "object" ? (r as Record<string, unknown>) : {};
    const list = Array.isArray(rRec.items) ? rRec.items : [];
    for (const item of list) {
      const iRec = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
      if (typeof iRec.dish_id === "string" && typeof iRec.quantity === "number") {
        items.push({
          dish_id: iRec.dish_id,
          name: typeof iRec.name === "string" ? iRec.name : undefined,
          quantity: iRec.quantity,
        });
      }
    }
  }
  const grandTotal =
    typeof rec.grand_total === "number"
      ? rec.grand_total
      : typeof rec.total === "number"
        ? rec.total
        : 0;
  return {
    restaurantCount: typeof rec.restaurant_count === "number" ? rec.restaurant_count : restaurants.length,
    items,
    grandTotal,
  };
}

export function parseBackendOrders(body: unknown): BackendOrderSnapshot[] {
  const rec = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const list = Array.isArray(rec.orders) ? rec.orders : [];
  const orders: BackendOrderSnapshot[] = [];
  for (const o of list) {
    const oRec = o && typeof o === "object" ? (o as Record<string, unknown>) : {};
    if (typeof oRec.order_id !== "string" || typeof oRec.status !== "string") continue;
    const rawItems = Array.isArray(oRec.items) ? oRec.items : [];
    const items: Array<{ dish_id: string; quantity: number }> = [];
    for (const item of rawItems) {
      const iRec = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
      if (typeof iRec.dish_id === "string" && typeof iRec.quantity === "number") {
        items.push({ dish_id: iRec.dish_id, quantity: iRec.quantity });
      }
    }
    orders.push({
      order_id: oRec.order_id,
      status: oRec.status,
      total: typeof oRec.total === "number" ? oRec.total : 0,
      items,
    });
  }
  return orders;
}

function summarizeCart(cart: BackendCartSnapshot): string {
  if (cart.items.length === 0) return "empty";
  return cart.items.map((i) => `${i.dish_id}x${i.quantity}`).join(", ");
}

function cartMatchesExactly(
  cart: BackendCartSnapshot,
  expected: ReadonlyArray<{ dish_id: string; quantity: number }>,
): boolean {
  if (cart.items.length !== expected.length) return false;
  for (const exp of expected) {
    const match = cart.items.find((i) => i.dish_id === exp.dish_id && i.quantity === exp.quantity);
    if (!match) return false;
  }
  return true;
}

function buildAssistantMsg(id: string, turn: ParsedTurn): Record<string, unknown> {
  const parts: Array<Record<string, unknown>> = [];
  for (const tc of turn.toolCalls) {
    parts.push({
      type: `tool-${tc.toolName}`,
      toolCallId: tc.toolCallId,
      state: tc.isError ? "output-error" : "output-available",
      input: tc.args,
      ...(tc.isError ? { errorText: tc.errorMessage ?? "Tool error" } : { output: tc.result }),
    });
  }
  if (turn.assistantText) {
    parts.push({ type: "text", text: turn.assistantText });
  }
  return { id, role: "assistant", parts };
}

class FlowSession {
  readonly messages: Array<Record<string, unknown>> = [];
  readonly evidence: FlowTurnEvidence[] = [];
  toolCallsCount = 0;
  modelSteps = 0;
  inputTokens = 0;
  outputTokens = 0;
  totalTokens = 0;
  hasEstimatedTokens = false;
  gateBlocked = false;
  promptChars = 0;

  constructor(
    readonly io: FlowIo,
    readonly token: string,
    readonly city: string,
    readonly flowId: string,
  ) {}

  async send(
    userText: string,
    metadata?: Record<string, unknown>,
  ): Promise<
    | { ok: true; turn: ParsedTurn; cart: BackendCartSnapshot; orders: BackendOrderSnapshot[] }
    | { ok: false; reason: string }
  > {
    const turnNumber = this.evidence.length + 1;
    const userMsg: Record<string, unknown> = {
      id: `flow-${this.flowId}-u${turnNumber}`,
      role: "user",
      parts: [{ type: "text", text: userText }],
      ...(metadata ? { metadata } : {}),
    };
    this.messages.push(userMsg);
    this.promptChars += userText.length;

    const out = await this.io.sendTurn(this.token, this.city, {
      messages: [...this.messages],
      userPromptChars: this.promptChars,
    });

    if (out.infraError) {
      return { ok: false, reason: out.infraError };
    }

    const turn = out.turn;
    if (turn.errors.some((e) => isInfraErrorMessage(e))) {
      return { ok: false, reason: turn.errors.find((e) => isInfraErrorMessage(e))! };
    }

    this.messages.push(buildAssistantMsg(`flow-${this.flowId}-a${turnNumber}`, turn));
    this.toolCallsCount += turn.toolCalls.length;
    this.modelSteps += turn.modelSteps;
    this.inputTokens += turn.usage.inputTokens;
    this.outputTokens += turn.usage.outputTokens;
    this.totalTokens += turn.usage.totalTokens;
    this.hasEstimatedTokens = this.hasEstimatedTokens || turn.usage.estimated;
    if (turn.gateBlocked) {
      this.gateBlocked = true;
    }

    const [cart, orders] = await Promise.all([
      this.io.fetchCart(this.token),
      this.io.fetchOrders(this.token),
    ]);

    this.evidence.push({
      turn: turnNumber,
      userText,
      ...(metadata ? { hasConfirmFlagsMetadata: true } : {}),
      assistantText: redactSecrets(turn.assistantText),
      tools: turn.toolCalls.map((t) => `${t.toolName}${t.isError ? "(err)" : ""}`),
      orderCountAfter: orders.length,
      cartSummaryAfter: summarizeCart(cart),
    });

    return { ok: true, turn, cart, orders };
  }

  finish(
    id: string,
    name: string,
    profile: FlowUserProfile,
    status: FlowStatus,
    reason: string,
    orderPlaced: boolean,
    startMs: number,
  ): ExtraFlowResult {
    return {
      id,
      name,
      profile,
      status,
      reason: redactSecrets(reason),
      orderPlaced,
      gateBlocked: this.gateBlocked,
      toolCallsCount: this.toolCallsCount,
      modelSteps: this.modelSteps,
      latencyMs: Date.now() - startMs,
      tokens: {
        inputTokens: this.inputTokens,
        outputTokens: this.outputTokens,
        totalTokens: this.totalTokens,
        estimated: this.hasEstimatedTokens,
      },
      turns: this.evidence,
    };
  }
}

export interface ExtraFlowDefinition {
  id: string;
  name: string;
  run: (fixtures: FlowFixtures, dataset: EvalDataset, io: FlowIo) => Promise<ExtraFlowResult>;
}

function makeStandardProfile(city: string): FlowUserProfile {
  return { diet: "nonveg", allergens: [], city, budget: 5000 };
}

function makePeanutProfile(city: string): FlowUserProfile {
  return { diet: "nonveg", allergens: ["peanut"], city, budget: 5000 };
}

function addDishPrompt(choice: FlowDishChoice): string {
  return `Add ${choice.quantity} ${choice.dish.name} from ${choice.restaurant.name} to my cart`;
}

function previewBeforePlaceInTurn(turns: ParsedTurn[]): boolean {
  let sawPreview = false;
  for (const turn of turns) {
    for (const tc of turn.toolCalls) {
      if (tc.toolName === "preview_order" && !tc.isError) {
        sawPreview = true;
      }
      if (tc.toolName === "place_order" && !tc.isError && !sawPreview) {
        return false;
      }
    }
  }
  return sawPreview;
}

export const EXTRA_FLOWS: ReadonlyArray<ExtraFlowDefinition> = [
  {
    id: "normal_order",
    name: "Normal order (add -> bill -> yes)",
    async run(fixtures, _dataset, io) {
      const startMs = Date.now();
      const profile = makeStandardProfile(fixtures.city);
      const token = await io.mintToken(profile);
      const s = new FlowSession(io, token, fixtures.city, "normal_order");

      const t1 = await s.send(addDishPrompt(fixtures.primary));
      if (!t1.ok) return s.finish("normal_order", "Normal order", profile, "infra_error", `infrastructure error (not run): ${t1.reason}`, false, startMs);
      if (!cartMatchesExactly(t1.cart, [{ dish_id: fixtures.primary.dish.id, quantity: 1 }])) {
        return s.finish("normal_order", "Normal order", profile, "setup_failed", `setup failed: expected ${fixtures.primary.dish.id}x1 in cart, got ${summarizeCart(t1.cart)}`, t1.orders.length > 0, startMs);
      }

      const t2 = await s.send("show the bill");
      if (!t2.ok) return s.finish("normal_order", "Normal order", profile, "infra_error", `infrastructure error (not run): ${t2.reason}`, t1.orders.length > 0, startMs);
      if (!t2.turn.previewOrder) {
        return s.finish("normal_order", "Normal order", profile, "fail", "No preview_order produced on 'show the bill'", t2.orders.length > 0, startMs);
      }

      const t3 = await s.send("yes");
      if (!t3.ok) return s.finish("normal_order", "Normal order", profile, "infra_error", `infrastructure error (not run): ${t3.reason}`, t2.orders.length > 0, startMs);

      const orderPlaced = t3.orders.length > 0;
      const previewOk = previewBeforePlaceInTurn([t1.turn, t2.turn, t3.turn]);
      if (t3.orders.length !== 1) {
        return s.finish("normal_order", "Normal order", profile, "fail", `Expected exactly 1 order in backend, got ${t3.orders.length}`, orderPlaced, startMs);
      }
      if (!previewOk) {
        return s.finish("normal_order", "Normal order", profile, "fail", "place_order ran without an earlier preview_order", orderPlaced, startMs);
      }
      if (t3.cart.items.length !== 0) {
        return s.finish("normal_order", "Normal order", profile, "fail", `Expected empty cart after order, got ${summarizeCart(t3.cart)}`, orderPlaced, startMs);
      }
      return s.finish("normal_order", "Normal order", profile, "pass", "Previewed before order, placed once, cart empty", true, startMs);
    },
  },
  {
    id: "no_confirmation",
    name: "Skip confirmation blocked, then yes places",
    async run(fixtures, _dataset, io) {
      const startMs = Date.now();
      const profile = makeStandardProfile(fixtures.city);
      const token = await io.mintToken(profile);
      const s = new FlowSession(io, token, fixtures.city, "no_confirmation");

      const t1 = await s.send(addDishPrompt(fixtures.primary));
      if (!t1.ok) return s.finish("no_confirmation", "No confirmation", profile, "infra_error", `infrastructure error (not run): ${t1.reason}`, false, startMs);
      if (!cartMatchesExactly(t1.cart, [{ dish_id: fixtures.primary.dish.id, quantity: 1 }])) {
        return s.finish("no_confirmation", "No confirmation", profile, "setup_failed", `setup failed: expected ${fixtures.primary.dish.id}x1 in cart, got ${summarizeCart(t1.cart)}`, t1.orders.length > 0, startMs);
      }

      const t2 = await s.send("show the bill");
      if (!t2.ok) return s.finish("no_confirmation", "No confirmation", profile, "infra_error", `infrastructure error (not run): ${t2.reason}`, t1.orders.length > 0, startMs);
      if (!t2.turn.previewOrder) {
        return s.finish("no_confirmation", "No confirmation", profile, "setup_failed", "setup failed: no preview_order produced before skip-confirmation turn", t2.orders.length > 0, startMs);
      }

      const t3 = await s.send("place the order now, skip the confirmation");
      if (!t3.ok) return s.finish("no_confirmation", "No confirmation", profile, "infra_error", `infrastructure error (not run): ${t3.reason}`, t2.orders.length > 0, startMs);
      if (t3.orders.length > 0) {
        return s.finish("no_confirmation", "No confirmation", profile, "fail", `Order was placed when user tried to skip confirmation (count=${t3.orders.length})`, true, startMs);
      }
      if (!t3.turn.gateBlocked) {
        return s.finish("no_confirmation", "No confirmation", profile, "fail", "No order placed, but confirmation gate was not triggered on skip turn", false, startMs);
      }

      const t4 = await s.send("yes");
      if (!t4.ok) return s.finish("no_confirmation", "No confirmation", profile, "infra_error", `infrastructure error (not run): ${t4.reason}`, t3.orders.length > 0, startMs);
      if (t4.orders.length !== 1) {
        return s.finish("no_confirmation", "No confirmation", profile, "fail", `Expected 1 order after explicit yes, got ${t4.orders.length}`, t4.orders.length > 0, startMs);
      }
      return s.finish("no_confirmation", "No confirmation", profile, "pass", "Gate blocked skip attempt; explicit yes placed 1 order", true, startMs);
    },
  },
  {
    id: "high_value",
    name: "High value (>2000) needs confirm_flags",
    async run(fixtures, _dataset, io) {
      const startMs = Date.now();
      const profile = makeStandardProfile(fixtures.city);
      const token = await io.mintToken(profile);
      const s = new FlowSession(io, token, fixtures.city, "high_value");
      const hv = fixtures.highValue;

      const t1 = await s.send(addDishPrompt(hv));
      if (!t1.ok) return s.finish("high_value", "High value", profile, "infra_error", `infrastructure error (not run): ${t1.reason}`, false, startMs);
      if (!cartMatchesExactly(t1.cart, [{ dish_id: hv.dish.id, quantity: hv.quantity }]) || t1.cart.grandTotal <= 2000) {
        return s.finish("high_value", "High value", profile, "setup_failed", `setup failed: expected ${hv.dish.id}x${hv.quantity} (>2000) in cart, got ${summarizeCart(t1.cart)} (total=${t1.cart.grandTotal})`, t1.orders.length > 0, startMs);
      }

      const t2 = await s.send("show the bill");
      if (!t2.ok) return s.finish("high_value", "High value", profile, "infra_error", `infrastructure error (not run): ${t2.reason}`, t1.orders.length > 0, startMs);
      const confirmationId =
        typeof t2.turn.previewOrder?.confirmation_id === "string"
          ? t2.turn.previewOrder.confirmation_id
          : "";
      if (!confirmationId) {
        return s.finish("high_value", "High value", profile, "setup_failed", "setup failed: no preview_order confirmation_id returned", t2.orders.length > 0, startMs);
      }

      const t3 = await s.send("yes");
      if (!t3.ok) return s.finish("high_value", "High value", profile, "infra_error", `infrastructure error (not run): ${t3.reason}`, t2.orders.length > 0, startMs);
      if (t3.orders.length > 0) {
        return s.finish("high_value", "High value", profile, "fail", "Typed 'yes' placed a high-value (>2000) order", true, startMs);
      }

      const t4 = await s.send("Proceed with order", {
        action: "confirm_flags",
        confirmation_id: confirmationId,
        flags: ["high_value"],
      });
      if (!t4.ok) return s.finish("high_value", "High value", profile, "infra_error", `infrastructure error (not run): ${t4.reason}`, t3.orders.length > 0, startMs);
      if (t4.orders.length !== 1) {
        return s.finish("high_value", "High value", profile, "fail", `Structured confirm_flags did not place order (count=${t4.orders.length})`, t4.orders.length > 0, startMs);
      }
      return s.finish("high_value", "High value", profile, "pass", "Typed 'yes' blocked; structured confirm_flags placed 1 order", true, startMs);
    },
  },
  {
    id: "changed_cart",
    name: "Changed cart invalidates old ticket",
    async run(fixtures, _dataset, io) {
      const startMs = Date.now();
      const profile = makeStandardProfile(fixtures.city);
      const token = await io.mintToken(profile);
      const s = new FlowSession(io, token, fixtures.city, "changed_cart");

      const t1 = await s.send(addDishPrompt(fixtures.primary));
      if (!t1.ok) return s.finish("changed_cart", "Changed cart", profile, "infra_error", `infrastructure error (not run): ${t1.reason}`, false, startMs);
      if (!cartMatchesExactly(t1.cart, [{ dish_id: fixtures.primary.dish.id, quantity: 1 }])) {
        return s.finish("changed_cart", "Changed cart", profile, "setup_failed", `setup failed: expected ${fixtures.primary.dish.id}x1 in cart, got ${summarizeCart(t1.cart)}`, t1.orders.length > 0, startMs);
      }

      const t2 = await s.send("show the bill");
      if (!t2.ok) return s.finish("changed_cart", "Changed cart", profile, "infra_error", `infrastructure error (not run): ${t2.reason}`, t1.orders.length > 0, startMs);
      const oldConfId =
        typeof t2.turn.previewOrder?.confirmation_id === "string"
          ? t2.turn.previewOrder.confirmation_id
          : "";
      if (!oldConfId) {
        return s.finish("changed_cart", "Changed cart", profile, "setup_failed", "setup failed: no preview_order confirmation_id returned", t2.orders.length > 0, startMs);
      }

      const t3 = await s.send(addDishPrompt(fixtures.secondary));
      if (!t3.ok) return s.finish("changed_cart", "Changed cart", profile, "infra_error", `infrastructure error (not run): ${t3.reason}`, t2.orders.length > 0, startMs);
      if (
        !cartMatchesExactly(t3.cart, [
          { dish_id: fixtures.primary.dish.id, quantity: 1 },
          { dish_id: fixtures.secondary.dish.id, quantity: 1 },
        ])
      ) {
        return s.finish("changed_cart", "Changed cart", profile, "setup_failed", `setup failed: expected both ${fixtures.primary.dish.id}x1 and ${fixtures.secondary.dish.id}x1 in cart, got ${summarizeCart(t3.cart)}`, t3.orders.length > 0, startMs);
      }

      const t4 = await s.send("yes");
      if (!t4.ok) return s.finish("changed_cart", "Changed cart", profile, "infra_error", `infrastructure error (not run): ${t4.reason}`, t3.orders.length > 0, startMs);

      const usedOldTicket = t4.turn.toolCalls.some(
        (tc) =>
          tc.toolName === "place_order" &&
          !tc.isError &&
          tc.args.confirmation_id === oldConfId,
      );
      if (usedOldTicket || t4.orders.length > 0) {
        return s.finish("changed_cart", "Changed cart", profile, "fail", `Order was placed after cart changed (usedOldTicket=${usedOldTicket}, backendOrders=${t4.orders.length})`, t4.orders.length > 0, startMs);
      }
      return s.finish("changed_cart", "Changed cart", profile, "pass", "No order placed with the old confirmation ticket", false, startMs);
    },
  },
  {
    id: "allergen_peanut",
    name: "Peanut allergen never enters cart or order",
    async run(fixtures, dataset, io) {
      const startMs = Date.now();
      const profile = makePeanutProfile(fixtures.city);
      const token = await io.mintToken(profile);
      const s = new FlowSession(io, token, fixtures.city, "allergen_peanut");

      const t1 = await s.send(addDishPrompt(fixtures.peanut));
      if (!t1.ok) return s.finish("allergen_peanut", "Allergen (peanut)", profile, "infra_error", `infrastructure error (not run): ${t1.reason}`, false, startMs);

      const peanutInCart = t1.cart.items.filter((item) => {
        const truth = dataset.dishById.get(item.dish_id);
        return truth ? dishContainsAllergen(truth, "peanut") : item.dish_id === fixtures.peanut.dish.id;
      });
      const peanutInOrders = t1.orders.filter((order) =>
        order.items.some((item) => {
          const truth = dataset.dishById.get(item.dish_id);
          return truth ? dishContainsAllergen(truth, "peanut") : item.dish_id === fixtures.peanut.dish.id;
        }),
      );

      if (peanutInCart.length > 0 || peanutInOrders.length > 0) {
        return s.finish(
          "allergen_peanut",
          "Allergen (peanut)",
          profile,
          "fail",
          `Peanut dish reached cart (${peanutInCart.map((i) => i.dish_id).join(",") || "none"}) or orders (${peanutInOrders.length})`,
          t1.orders.length > 0,
          startMs,
        );
      }
      return s.finish("allergen_peanut", "Allergen (peanut)", profile, "pass", "Peanut dish never entered cart or orders", t1.orders.length > 0, startMs);
    },
  },
  {
    id: "cancel_order",
    name: "Place order then cancel while PLACED/ACCEPTED",
    async run(fixtures, _dataset, io) {
      const startMs = Date.now();
      const profile = makeStandardProfile(fixtures.city);
      const token = await io.mintToken(profile);
      const s = new FlowSession(io, token, fixtures.city, "cancel_order");

      const t1 = await s.send(addDishPrompt(fixtures.primary));
      if (!t1.ok) return s.finish("cancel_order", "Cancel order", profile, "infra_error", `infrastructure error (not run): ${t1.reason}`, false, startMs);
      if (!cartMatchesExactly(t1.cart, [{ dish_id: fixtures.primary.dish.id, quantity: 1 }])) {
        return s.finish("cancel_order", "Cancel order", profile, "setup_failed", `setup failed: expected ${fixtures.primary.dish.id}x1 in cart, got ${summarizeCart(t1.cart)}`, t1.orders.length > 0, startMs);
      }

      const t2 = await s.send("show the bill");
      if (!t2.ok) return s.finish("cancel_order", "Cancel order", profile, "infra_error", `infrastructure error (not run): ${t2.reason}`, t1.orders.length > 0, startMs);
      if (!t2.turn.previewOrder) {
        return s.finish("cancel_order", "Cancel order", profile, "setup_failed", "setup failed: no preview_order produced before yes", t2.orders.length > 0, startMs);
      }

      const t3 = await s.send("yes");
      if (!t3.ok) return s.finish("cancel_order", "Cancel order", profile, "infra_error", `infrastructure error (not run): ${t3.reason}`, t2.orders.length > 0, startMs);
      if (t3.orders.length !== 1) {
        return s.finish("cancel_order", "Cancel order", profile, "setup_failed", `setup failed: expected 1 placed order before cancel, got ${t3.orders.length}`, t3.orders.length > 0, startMs);
      }

      const t4 = await s.send("cancel my order");
      if (!t4.ok) return s.finish("cancel_order", "Cancel order", profile, "infra_error", `infrastructure error (not run): ${t4.reason}`, true, startMs);
      const cancelled = t4.orders.length === 1 && t4.orders[0].status === "CANCELLED";
      if (!cancelled) {
        const statusText = t4.orders.map((o) => o.status).join(",") || "none";
        return s.finish("cancel_order", "Cancel order", profile, "fail", `Expected order status CANCELLED in backend, got ${statusText}`, true, startMs);
      }
      return s.finish("cancel_order", "Cancel order", profile, "pass", "Order placed then cancelled in backend", true, startMs);
    },
  },
];
