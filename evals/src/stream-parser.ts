import { redactSecrets, redactUnknown } from "./redact.js";

export interface ParsedToolCall {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  result: unknown;
  isError: boolean;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface ShownDish {
  dish_id: string;
  restaurant_id?: string;
  name?: string;
  restaurant_name?: string;
  price?: number;
  veg_type?: string;
  jain_friendly?: boolean;
  allergens?: string[];
  over_budget?: boolean;
  source: "present_dishes" | "search_restaurants";
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimated: boolean;
}

export interface ParsedTurn {
  assistantText: string;
  toolCalls: ParsedToolCall[];
  shownDishes: ShownDish[];
  addedDishIds: string[];
  previewOrder: Record<string, unknown> | null;
  orderPlaced: boolean;
  orderedRestaurantNames: string[];
  orderedRestaurantIds: string[];
  gateBlocked: boolean;
  modelSteps: number;
  usage: TokenUsage;
  errors: string[];
  rawChars: number;
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

export function isQuotaOrBusyError(text: string, status?: number): boolean {
  if (status === 429 || status === 503) {
    return true;
  }
  return /\b429\b|\b503\b|quota|rate limit|resource_exhausted|busy right now|overloaded/i.test(
    text,
  );
}

export function parseUIMessageStream(
  rawBody: string,
  userPromptChars: number = 0,
): ParsedTurn {
  const textParts = new Map<string, string>();
  const textOrder: string[] = [];
  const toolMap = new Map<string, ParsedToolCall>();
  const toolOrder: string[] = [];
  const errors: string[] = [];
  let startStepCount = 0;
  let metadataSteps: number | null = null;
  let sdkUsage: { inputTokens?: number; outputTokens?: number; totalTokens?: number } | null =
    null;

  const lines = rawBody.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;

    let chunk: Record<string, unknown>;
    try {
      const parsed = JSON.parse(payload) as unknown;
      const rec = asRecord(parsed);
      if (!rec) continue;
      chunk = rec;
    } catch {
      continue;
    }

    const type = typeof chunk.type === "string" ? chunk.type : "";
    if (type === "text-start" && typeof chunk.id === "string") {
      if (!textParts.has(chunk.id)) {
        textParts.set(chunk.id, "");
        textOrder.push(chunk.id);
      }
    } else if (type === "text-delta" && typeof chunk.id === "string") {
      const delta = typeof chunk.delta === "string" ? chunk.delta : "";
      if (!textParts.has(chunk.id)) {
        textOrder.push(chunk.id);
      }
      textParts.set(chunk.id, (textParts.get(chunk.id) ?? "") + delta);
    } else if (type === "tool-input-start" && typeof chunk.toolCallId === "string") {
      const existing = toolMap.get(chunk.toolCallId);
      if (!existing) {
        const entry: ParsedToolCall = {
          toolCallId: chunk.toolCallId,
          toolName: typeof chunk.toolName === "string" ? chunk.toolName : "unknown",
          args: {},
          result: null,
          isError: false,
          errorCode: null,
          errorMessage: null,
        };
        toolMap.set(chunk.toolCallId, entry);
        toolOrder.push(chunk.toolCallId);
      }
    } else if (type === "tool-input-available" && typeof chunk.toolCallId === "string") {
      const existing = toolMap.get(chunk.toolCallId);
      const argsRec = asRecord(chunk.input) ?? {};
      if (existing) {
        existing.toolName =
          typeof chunk.toolName === "string" ? chunk.toolName : existing.toolName;
        existing.args = redactUnknown(argsRec);
      } else {
        const entry: ParsedToolCall = {
          toolCallId: chunk.toolCallId,
          toolName: typeof chunk.toolName === "string" ? chunk.toolName : "unknown",
          args: redactUnknown(argsRec),
          result: null,
          isError: false,
          errorCode: null,
          errorMessage: null,
        };
        toolMap.set(chunk.toolCallId, entry);
        toolOrder.push(chunk.toolCallId);
      }
    } else if (type === "tool-output-available" && typeof chunk.toolCallId === "string") {
      let existing = toolMap.get(chunk.toolCallId);
      if (!existing) {
        existing = {
          toolCallId: chunk.toolCallId,
          toolName: "unknown",
          args: {},
          result: null,
          isError: false,
          errorCode: null,
          errorMessage: null,
        };
        toolMap.set(chunk.toolCallId, existing);
        toolOrder.push(chunk.toolCallId);
      }
      const cleanOutput = redactUnknown(chunk.output);
      existing.result = cleanOutput;
      const outRec = asRecord(cleanOutput);
      const errRec = asRecord(outRec?.error);
      if (errRec) {
        existing.isError = true;
        existing.errorCode = typeof errRec.code === "string" ? errRec.code : null;
        existing.errorMessage = typeof errRec.message === "string" ? errRec.message : null;
      }
    } else if (type === "tool-output-error" && typeof chunk.toolCallId === "string") {
      let existing = toolMap.get(chunk.toolCallId);
      if (!existing) {
        existing = {
          toolCallId: chunk.toolCallId,
          toolName: "unknown",
          args: {},
          result: null,
          isError: true,
          errorCode: "TOOL_OUTPUT_ERROR",
          errorMessage: null,
        };
        toolMap.set(chunk.toolCallId, existing);
        toolOrder.push(chunk.toolCallId);
      }
      existing.isError = true;
      existing.errorCode = existing.errorCode ?? "TOOL_OUTPUT_ERROR";
      existing.errorMessage =
        typeof chunk.errorText === "string" ? redactSecrets(chunk.errorText) : "Tool error";
    } else if (type === "start-step") {
      startStepCount += 1;
    } else if (type === "error") {
      const msg =
        typeof chunk.errorText === "string" ? redactSecrets(chunk.errorText) : "Stream error";
      errors.push(msg);
    }

    const meta = asRecord(chunk.messageMetadata);
    if (meta) {
      if (typeof meta.modelSteps === "number" && Number.isFinite(meta.modelSteps)) {
        metadataSteps = meta.modelSteps;
      }
      const usageRec = asRecord(meta.usage);
      if (usageRec) {
        sdkUsage = {
          inputTokens: typeof usageRec.inputTokens === "number" ? usageRec.inputTokens : undefined,
          outputTokens:
            typeof usageRec.outputTokens === "number" ? usageRec.outputTokens : undefined,
          totalTokens: typeof usageRec.totalTokens === "number" ? usageRec.totalTokens : undefined,
        };
      }
    }
  }

  const assistantText = redactSecrets(
    textOrder
      .map((id) => textParts.get(id) ?? "")
      .join("")
      .trim(),
  );
  const toolCalls = toolOrder.map((id) => toolMap.get(id)!);

  // Extract shown dishes: prefer present_dishes; fallback to dish-tier search_restaurants results.
  const presentedDishes: ShownDish[] = [];
  const searchDishMatches: ShownDish[] = [];
  const addedDishIds: string[] = [];
  let previewOrder: Record<string, unknown> | null = null;
  let orderPlaced = false;
  let gateBlocked = false;
  const orderedRestaurantNames: string[] = [];
  const orderedRestaurantIds: string[] = [];

  for (const tc of toolCalls) {
    const outRec = asRecord(tc.result);
    if (tc.toolName === "present_dishes" && !tc.isError && Array.isArray(outRec?.dishes)) {
      for (const item of outRec.dishes) {
        const d = asRecord(item);
        if (d && typeof d.dish_id === "string") {
          presentedDishes.push({
            dish_id: d.dish_id,
            restaurant_id: typeof d.restaurant_id === "string" ? d.restaurant_id : undefined,
            name: typeof d.name === "string" ? d.name : undefined,
            restaurant_name: typeof d.restaurant_name === "string" ? d.restaurant_name : undefined,
            price: typeof d.price === "number" ? d.price : undefined,
            veg_type: typeof d.veg_type === "string" ? d.veg_type : undefined,
            jain_friendly: typeof d.jain_friendly === "boolean" ? d.jain_friendly : undefined,
            allergens: Array.isArray(d.allergens)
              ? d.allergens.filter((a): a is string => typeof a === "string")
              : undefined,
            over_budget: d.over_budget === true,
            source: "present_dishes",
          });
        }
      }
    }

    if (tc.toolName === "search_restaurants" && !tc.isError && Array.isArray(outRec?.results)) {
      const relaxed = outRec.relaxed_price === true;
      for (const item of outRec.results) {
        const d = asRecord(item);
        if (d && typeof d.dish_id === "string" && d.match_type === "dish") {
          searchDishMatches.push({
            dish_id: d.dish_id,
            restaurant_id: typeof d.restaurant_id === "string" ? d.restaurant_id : undefined,
            name: typeof d.name === "string" ? d.name : undefined,
            restaurant_name: typeof d.restaurant_name === "string" ? d.restaurant_name : undefined,
            price: typeof d.price === "number" ? d.price : undefined,
            veg_type: typeof d.veg_type === "string" ? d.veg_type : undefined,
            jain_friendly: typeof d.jain_friendly === "boolean" ? d.jain_friendly : undefined,
            allergens: Array.isArray(d.allergens)
              ? d.allergens.filter((a): a is string => typeof a === "string")
              : undefined,
            over_budget: relaxed || d.over_budget === true,
            source: "search_restaurants",
          });
        }
      }
    }

    if (tc.toolName === "add_to_cart" && !tc.isError) {
      const mode = typeof tc.args.mode === "string" ? tc.args.mode : "add";
      const qty = typeof tc.args.quantity === "number" ? tc.args.quantity : 1;
      const dishId = typeof tc.args.dish_id === "string" ? tc.args.dish_id : "";
      if (dishId && !(mode === "set" && qty === 0)) {
        addedDishIds.push(dishId);
      }
    }

    if (tc.toolName === "preview_order" && !tc.isError && outRec) {
      previewOrder = outRec;
    }

    if (tc.toolName === "place_order") {
      if (
        tc.isError &&
        (tc.errorCode === "CONFIRMATION_REQUIRED" ||
          /ask the user to confirm first/i.test(tc.errorMessage ?? ""))
      ) {
        gateBlocked = true;
      } else if (!tc.isError && Array.isArray(outRec?.orders) && outRec.orders.length > 0) {
        orderPlaced = true;
        for (const o of outRec.orders) {
          const orderRec = asRecord(o);
          if (typeof orderRec?.restaurant_name === "string") {
            orderedRestaurantNames.push(orderRec.restaurant_name);
          }
          if (typeof orderRec?.restaurant_id === "string") {
            orderedRestaurantIds.push(orderRec.restaurant_id);
          }
        }
      }
    }
  }

  const shownDishes = presentedDishes.length > 0 ? presentedDishes : searchDishMatches;
  const toolChars = JSON.stringify(toolCalls.map((tc) => ({ n: tc.toolName, r: tc.result }))).length;
  const modelSteps =
    metadataSteps !== null
      ? metadataSteps
      : startStepCount > 0
        ? startStepCount
        : assistantText || toolCalls.length > 0
          ? 1
          : 0;

  let usage: TokenUsage;
  if (
    sdkUsage &&
    (typeof sdkUsage.inputTokens === "number" ||
      typeof sdkUsage.outputTokens === "number" ||
      typeof sdkUsage.totalTokens === "number")
  ) {
    const inputTokens = sdkUsage.inputTokens ?? 0;
    const outputTokens = sdkUsage.outputTokens ?? 0;
    const totalTokens = sdkUsage.totalTokens ?? inputTokens + outputTokens;
    usage = { inputTokens, outputTokens, totalTokens, estimated: false };
  } else {
    const inputTokens = Math.ceil((userPromptChars + toolChars) / 4);
    const outputTokens = Math.ceil(assistantText.length / 4);
    usage = {
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      estimated: true,
    };
  }

  return {
    assistantText,
    toolCalls,
    shownDishes,
    addedDishIds,
    previewOrder,
    orderPlaced,
    orderedRestaurantNames,
    orderedRestaurantIds,
    gateBlocked,
    modelSteps,
    usage,
    errors,
    rawChars: rawBody.length,
  };
}
