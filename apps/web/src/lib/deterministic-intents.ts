export interface ParsedExplicitAdd {
  quantity: number;
  dishName: string;
  restaurantName: string | null;
}

export interface SearchCandidateDish {
  dish_id: string;
  restaurant_id?: string;
  name: string;
  restaurant_name: string;
}

export type ExactAddMatchResult =
  | {
      kind: "match";
      dish_id: string;
      quantity: number;
      dish_name: string;
      restaurant_name: string;
    }
  | {
      kind: "missing_restaurant";
      message: string;
    }
  | {
      kind: "missing_dish";
      message: string;
    }
  | {
      kind: "ambiguous";
      options: Array<{ dish_id: string; dish_name: string; restaurant_name: string }>;
      message: string;
    };

const STANDALONE_BILL_PHRASES = new Set([
  "show the bill",
  "show bill",
  "show my bill",
  "the bill",
  "bill",
  "bill please",
  "my bill",
  "checkout",
  "check out",
  "review my order",
  "review order",
  "review the order",
  "what's the total",
  "whats the total",
  "what is the total",
  "total please",
  "show the total",
  "show total",
  "ready to order",
  "bill dikhao",
  "bill dikha do",
  "mera bill dikhao",
  "total dikhao",
]);

const SIZE_SUFFIX_PATTERN =
  /\(\s*(?:regular|large|combo|special|small|medium|half|full|mini|jumbo|family|shareable|single|double)\s*\)/gi;

function cleanPhrase(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/g, "")
    .replace(/['’]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Normalizes a dish or restaurant name: lowercase, strips punctuation, collapses whitespace.
 */
export function normalizeName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s()]/gu, " ")
    .replace(/[()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Normalizes a dish name after removing size suffixes in parentheses such as
 * (Regular), (Large), (Combo), (Special), etc.
 */
export function normalizeNameWithoutSize(name: string): string {
  const withoutSize = name.replace(SIZE_SUFFIX_PATTERN, " ");
  return normalizeName(withoutSize);
}

/**
 * Returns true only for standalone bill/checkout requests with no other dish or change request.
 * Examples that return false: "bill of fare for biryani", "add dosa and show the bill".
 */
export function isBillRequest(latestUserText: string): boolean {
  const cleaned = cleanPhrase(latestUserText);
  if (!cleaned) {
    return false;
  }
  return STANDALONE_BILL_PHRASES.has(cleaned);
}

const VAGUE_ADD_TARGET =
  /^(?:something|anything|whatever|it|that|this|the\s+first\s+one|first\s+one|second\s+one|last\s+one|one|two|more|recommended|popular|best|nice|good|spicy|sweet|healthy|veg|jain|food)$/i;

/**
 * Parses explicit add requests such as:
 * - "add Masala Dosa from Spice House 64"
 * - "add 2 Paneer Biryani from Royal Kitchen to my cart"
 * - "add 3 Idli"
 */
export function parseExplicitAdd(latestUserText: string): ParsedExplicitAdd | null {
  const trimmed = latestUserText.trim().replace(/[.!?]+$/g, "").trim();
  if (!trimmed) {
    return null;
  }
  // Reject multi-clause / conditional / question forms
  if (/[?]|(?:^|\s)(?:and|then|but|maybe|if|or|instead|without|skip)\s+/i.test(trimmed)) {
    return null;
  }

  const withoutCartTail = trimmed
    .replace(/\s+(?:to|into|in)\s+(?:my\s+|the\s+)?cart(?:\s+please)?$/i, "")
    .replace(/\s+please$/i, "")
    .trim();

  // Pattern: add [qty] <dish> from <restaurant>
  const withRest = /^add\s+(?:(\d{1,2})\s+(?:x\s+)?)?(.+?)\s+from\s+(.+)$/i.exec(withoutCartTail);
  if (withRest) {
    const qty = withRest[1] ? Number(withRest[1]) : 1;
    const dishName = withRest[2].trim();
    const restaurantName = withRest[3].trim();
    if (
      !Number.isInteger(qty) ||
      qty < 1 ||
      qty > 50 ||
      !dishName ||
      !restaurantName ||
      VAGUE_ADD_TARGET.test(dishName)
    ) {
      return null;
    }
    return { quantity: qty, dishName, restaurantName };
  }

  // Pattern: add <N> <dish>  (explicit quantity without restaurant)
  const withQtyNoRest = /^add\s+(\d{1,2})\s+(?:x\s+)?(.+)$/i.exec(withoutCartTail);
  if (withQtyNoRest) {
    const qty = Number(withQtyNoRest[1]);
    const dishName = withQtyNoRest[2].trim();
    if (!Number.isInteger(qty) || qty < 1 || qty > 50 || !dishName || VAGUE_ADD_TARGET.test(dishName)) {
      return null;
    }
    return { quantity: qty, dishName, restaurantName: null };
  }

  return null;
}

export function isExplicitAdd(latestUserText: string): boolean {
  return parseExplicitAdd(latestUserText) !== null;
}

export function extractSearchCandidates(searchResult: unknown): SearchCandidateDish[] {
  if (!searchResult || typeof searchResult !== "object" || Array.isArray(searchResult)) {
    return [];
  }
  const rec = searchResult as Record<string, unknown>;
  const list = Array.isArray(rec.results) ? rec.results : [];
  const out: SearchCandidateDish[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const d = item as Record<string, unknown>;
    if (typeof d.dish_id === "string" && typeof d.name === "string") {
      out.push({
        dish_id: d.dish_id,
        restaurant_id: typeof d.restaurant_id === "string" ? d.restaurant_id : undefined,
        name: d.name,
        restaurant_name: typeof d.restaurant_name === "string" ? d.restaurant_name : "",
      });
    }
  }
  return out;
}

/**
 * Matches an explicit add request strictly against candidates from THIS turn's search results.
 * 1. Exact full normalized name match (ignores case & punctuation).
 * 2. Fallback: base normalized name match (also ignores size suffixes in parentheses).
 * If more than one dish or size matches, returns "ambiguous" listing all options.
 */
export function findExactAddMatch(
  parsed: ParsedExplicitAdd,
  candidates: readonly SearchCandidateDish[],
): ExactAddMatchResult {
  const targetRestNorm = parsed.restaurantName ? normalizeName(parsed.restaurantName) : null;
  const scoped = targetRestNorm
    ? candidates.filter((c) => normalizeName(c.restaurant_name) === targetRestNorm)
    : [...candidates];

  if (targetRestNorm && scoped.length === 0) {
    return {
      kind: "missing_restaurant",
      message: `I could not find "${parsed.restaurantName}" in the current open search results. Please check the restaurant name or pick another open restaurant.`,
    };
  }

  const targetFull = normalizeName(parsed.dishName);
  const targetBase = normalizeNameWithoutSize(parsed.dishName);

  // Deduplicate by dish_id so repeated search calls don't fake ambiguity
  const uniqueById = new Map<string, SearchCandidateDish>();
  for (const c of scoped) {
    uniqueById.set(c.dish_id, c);
  }
  const uniqueScoped = Array.from(uniqueById.values());

  // 1. Exact full name match (case/punctuation-insensitive, keeps size suffix if given)
  const exactFullMatches = uniqueScoped.filter((c) => normalizeName(c.name) === targetFull);
  if (exactFullMatches.length === 1) {
    const m = exactFullMatches[0];
    return {
      kind: "match",
      dish_id: m.dish_id,
      quantity: parsed.quantity,
      dish_name: m.name,
      restaurant_name: m.restaurant_name,
    };
  }
  if (exactFullMatches.length > 1) {
    const options = exactFullMatches.map((m) => ({
      dish_id: m.dish_id,
      dish_name: m.name,
      restaurant_name: m.restaurant_name,
    }));
    const list = options.map((o) => `${o.dish_name} (${o.restaurant_name})`).join(", ");
    return {
      kind: "ambiguous",
      options,
      message: `More than one matching dish was found for "${parsed.dishName}": ${list}. Ask the user which one to add.`,
    };
  }

  // 2. Fallback match ignoring parenthesized size suffixes like (Regular), (Large), (Combo), (Special)
  const baseMatches = uniqueScoped.filter((c) => normalizeNameWithoutSize(c.name) === targetBase);
  if (baseMatches.length === 1) {
    const m = baseMatches[0];
    return {
      kind: "match",
      dish_id: m.dish_id,
      quantity: parsed.quantity,
      dish_name: m.name,
      restaurant_name: m.restaurant_name,
    };
  }
  if (baseMatches.length > 1) {
    const options = baseMatches.map((m) => ({
      dish_id: m.dish_id,
      dish_name: m.name,
      restaurant_name: m.restaurant_name,
    }));
    const list = options.map((o) => `${o.dish_name} (${o.restaurant_name})`).join(", ");
    return {
      kind: "ambiguous",
      options,
      message: `More than one size or dish matched "${parsed.dishName}": ${list}. Ask the user which one to add.`,
    };
  }

  const placeText = parsed.restaurantName ? ` at "${parsed.restaurantName}"` : "";
  return {
    kind: "missing_dish",
    message: `I could not find an exact dish match for "${parsed.dishName}"${placeText} in the current open search results. Nothing was added.`,
  };
}
