import { sanitizeHttpsImageUrl } from "./dish-placeholder";

export const MAX_SEARCH_RESULTS_FOR_MODEL = 8;

function stripDescriptions(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripDescriptions);
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }

  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (key === "description") {
      continue;
    }
    if (key === "image_url") {
      result[key] = sanitizeHttpsImageUrl(entry);
      continue;
    }
    result[key] = stripDescriptions(entry);
  }
  return result;
}

function unwrapToolPayload(raw: unknown): {
  isError: boolean;
  payload: unknown;
} {
  if (typeof raw === "string") {
    try {
      return unwrapToolPayload(JSON.parse(raw));
    } catch {
      return { isError: false, payload: raw };
    }
  }

  if (typeof raw !== "object" || raw === null) {
    return { isError: false, payload: raw };
  }

  const record = raw as Record<string, unknown>;
  const isError = record.isError === true;

  if (
    record.structuredContent &&
    typeof record.structuredContent === "object" &&
    record.structuredContent !== null
  ) {
    return { isError, payload: record.structuredContent };
  }

  if (Array.isArray(record.content)) {
    for (const part of record.content) {
      if (
        typeof part === "object" &&
        part !== null &&
        (part as { type?: unknown }).type === "text" &&
        typeof (part as { text?: unknown }).text === "string"
      ) {
        try {
          const parsed = JSON.parse((part as { text: string }).text) as unknown;
          return { isError, payload: parsed };
        } catch {
          return { isError, payload: { message: (part as { text: string }).text } };
        }
      }
    }
  }

  return { isError, payload: record };
}

function trimError(payload: unknown): Record<string, unknown> {
  if (typeof payload === "object" && payload !== null) {
    const record = payload as Record<string, unknown>;
    const errObj =
      typeof record.error === "object" && record.error !== null
        ? (record.error as Record<string, unknown>)
        : record;

    return {
      error: {
        code: typeof errObj.code === "string" ? errObj.code : "TOOL_ERROR",
        message:
          typeof errObj.message === "string"
            ? errObj.message
            : "The tool call could not be completed.",
        next_step:
          typeof errObj.next_step === "string"
            ? errObj.next_step
            : "Check the request and try again.",
      },
    };
  }

  return {
    error: {
      code: "TOOL_ERROR",
      message: "The tool call could not be completed.",
      next_step: "Check the request and try again.",
    },
  };
}

function trimSearchResult(payload: Record<string, unknown>) {
  const rawResults = Array.isArray(payload.results) ? payload.results : [];
  const results = rawResults
    .slice(0, MAX_SEARCH_RESULTS_FOR_MODEL)
    .map((item) => {
      const r =
        typeof item === "object" && item !== null
          ? (item as Record<string, unknown>)
          : {};
      return {
        dish_id: r.dish_id,
        restaurant_id: r.restaurant_id,
        name: r.name,
        restaurant_name: r.restaurant_name,
        veg_type: r.veg_type,
        price: r.price,
        eta_minutes: r.eta_minutes,
        ...(typeof r.rating === "number" ? { rating: r.rating } : {}),
        ...(typeof r.restaurant_rating === "number"
          ? { restaurant_rating: r.restaurant_rating }
          : {}),
        ...(typeof r.jain_friendly === "boolean"
          ? { jain_friendly: r.jain_friendly }
          : {}),
        ...(r.spice_level !== undefined ? { spice_level: r.spice_level } : {}),
        ...(Array.isArray(r.allergens) ? { allergens: r.allergens } : {}),
        ...(r.cuisine !== undefined ? { cuisine: r.cuisine } : {}),
        ...(r.image_url !== undefined
          ? { image_url: sanitizeHttpsImageUrl(r.image_url) }
          : {}),
        ...(r.match_type === "dish" ||
        r.match_type === "cuisine" ||
        r.match_type === "restaurant"
          ? { match_type: r.match_type }
          : {}),
        ...(r.over_budget === true ? { over_budget: true } : {}),
        ...(typeof r.budget_limit === "number" && Number.isFinite(r.budget_limit)
          ? { budget_limit: r.budget_limit }
          : {}),
      };
    });

  return {
    count: results.length,
    unverified_allergens: Array.isArray(payload.unverified_allergens)
      ? payload.unverified_allergens
      : [],
    warning: typeof payload.warning === "string" ? payload.warning : null,
    ...(payload.relaxed_price === true ? { relaxed_price: true } : {}),
    ...(typeof payload.budget_limit === "number" && Number.isFinite(payload.budget_limit)
      ? { budget_limit: payload.budget_limit }
      : {}),
    ...(typeof payload.query === "string" && payload.query.trim()
      ? { query: payload.query.trim() }
      : {}),
    ...(payload.no_match === true ? { no_match: true } : {}),
    ...(typeof payload.no_match_query === "string" && payload.no_match_query.trim()
      ? { no_match_query: payload.no_match_query.trim() }
      : {}),
    ...(Array.isArray(payload.no_match_alternatives)
      ? { no_match_alternatives: payload.no_match_alternatives.slice(0, 3) }
      : {}),
    ...(payload.related_alternatives === true ? { related_alternatives: true } : {}),
    ...(payload.intent_mapped === true ? { intent_mapped: true } : {}),
    ...(typeof payload.intent_label === "string" && payload.intent_label.trim()
      ? { intent_label: payload.intent_label.trim() }
      : {}),
    ...(typeof payload.intent_cuisine === "string" && payload.intent_cuisine.trim()
      ? { intent_cuisine: payload.intent_cuisine.trim() }
      : {}),
    ...(typeof payload.intent_heading === "string" && payload.intent_heading.trim()
      ? { intent_heading: payload.intent_heading.trim() }
      : {}),
    ...(typeof payload.original_query === "string" && payload.original_query.trim()
      ? { original_query: payload.original_query.trim() }
      : {}),
    ...(typeof payload.note === "string" ? { note: payload.note } : {}),
    ...(payload.search_limit_reached === true ? { search_limit_reached: true } : {}),
    results,
  };
}

function trimPreviewResult(payload: Record<string, unknown>) {
  const rawRestaurants = Array.isArray(payload.restaurants)
    ? payload.restaurants
    : [];

  const restaurants = rawRestaurants.map((entry) => {
    const group =
      typeof entry === "object" && entry !== null
        ? (entry as Record<string, unknown>)
        : {};
    const rest =
      typeof group.restaurant === "object" && group.restaurant !== null
        ? (group.restaurant as Record<string, unknown>)
        : {};
    const rawItems = Array.isArray(group.items) ? group.items : [];

    return {
      restaurant: {
        id: rest.id,
        name: rest.name,
        city: rest.city,
        cuisine: rest.cuisine,
        open_hours: rest.open_hours,
      },
      items: rawItems.map((it) => {
        const item =
          typeof it === "object" && it !== null
            ? (it as Record<string, unknown>)
            : {};
        return {
          dish_id: item.dish_id,
          name: item.name,
          unit_price: item.unit_price,
          quantity: item.quantity,
          line_total: item.line_total,
        };
      }),
      subtotal: group.subtotal,
      eta_minutes: group.eta_minutes,
    };
  });

  return {
    confirmation_id: payload.confirmation_id,
    expires_at: payload.expires_at,
    restaurant_count: payload.restaurant_count,
    restaurants,
    subtotal: payload.subtotal,
    grand_total: payload.grand_total,
    total: payload.total,
    delivery_address: payload.delivery_address,
    is_test_default_address: payload.is_test_default_address,
    address_note: payload.address_note ?? null,
    budget_warning: payload.budget_warning ?? null,
    requires_high_value_confirmation: Boolean(
      payload.requires_high_value_confirmation,
    ),
    high_value_warning: payload.high_value_warning ?? null,
    unverified_allergens: Array.isArray(payload.unverified_allergens)
      ? payload.unverified_allergens
      : [],
    requires_allergen_acknowledgement: Boolean(
      payload.requires_allergen_acknowledgement,
    ),
    allergen_warning: payload.allergen_warning ?? null,
  };
}

export function trimToolResult(toolName: string, rawOutput: unknown): unknown {
  const { isError, payload } = unwrapToolPayload(rawOutput);

  if (
    isError ||
    (typeof payload === "object" &&
      payload !== null &&
      "error" in (payload as Record<string, unknown>) &&
      (payload as Record<string, unknown>).error !== null)
  ) {
    return trimError(payload);
  }

  if (typeof payload !== "object" || payload === null) {
    return payload;
  }

  const record = payload as Record<string, unknown>;

  if (toolName === "search_restaurants") {
    return trimSearchResult(record);
  }

  if (toolName === "preview_order") {
    return trimPreviewResult(record);
  }

  return stripDescriptions(record);
}
