import type { GateMessageLike } from "./confirmation-gate";
import type { LanguageMode } from "./language-mode";

export const AMBIGUOUS_REPLY_ENGLISH =
  "What are you in the mood for: a cuisine such as South Indian, North Indian or Chinese, a dish, or something spicy, sweet or light, and do you have a budget or delivery-time limit?";

export const AMBIGUOUS_REPLY_HINGLISH =
  "Aapka aaj kya khane ka mood hai: koi cuisine jaise South Indian, North Indian ya Chinese, koi dish, ya kuch spicy, sweet ya light, aur koi budget ya delivery-time limit hai?";

const AMBIGUOUS_PREFIXES = [
  "what are you in the mood for:",
  "aapka aaj kya khane ka mood hai:",
];

// Vague request patterns (case-insensitive).
// "hungry" is intentionally matched ONLY inside explicit phrases.
const VAGUE_PATTERNS: readonly RegExp[] = [
  /\bsomething\s+(?:nice|good|tasty|yummy)\b/i,
  /\banything\b/i,
  /\bsurprise\s+me\b/i,
  /\bwhatever\b/i,
  /\bi['’]m\s+hungry\b/i,
  /\bi\s+am\s+hungry\b/i,
  /\bim\s+hungry\b/i,
  /\bbhook\s+lagi\b/i,
  /\bjust\s+food\b/i,
  /\brecommend\s+something\b/i,
  /\bkuch\s+(?:acha|accha|bhi)\b/i,
];

// Any concrete signal rules out ambiguity.
// Intentionally excludes "from" and "that" so phrases like "something nice from anywhere" stay ambiguous.
const CONCRETE_SIGNAL_PATTERNS: readonly RegExp[] = [
  // Price / numeric / time signals
  /\d/,
  /₹/,
  /\b(?:rs|rupee|rupees|under|below|budget|cheap|cheapest|price|min|mins|minute|minutes|fast|quick|near\s+me)\b/i,

  // Diet / taste / allergen signals
  /\b(?:veg|vegetarian|jain|egg|eggs|eggetarian|non[- ]?veg|spicy|mild|light|peanut|peanuts|groundnut|groundnuts|dairy|milk|gluten|wheat|soy|soya|shellfish|prawn|prawns|tree\s*nut|tree\s*nuts|cashew|almond|allergy|allergic|allergen|allergens)\b/i,

  // Dataset cuisines & intent-map keywords
  /\b(?:south\s+indian|north\s+indian|chinese|seafood|street\s+food|desserts?|healthy(?:\s+food)?|biryani|sweet|mithai|meetha|snacks?|evening\s+snack|salad|diet\s+food)\b/i,

  // Common dishes & food ingredients
  /\b(?:dosa|idli|vada|uttapam|pongal|upma|paneer|chicken|mutton|fish|rice|noodles?|curry|dal|roti|naan|paratha|chole|rajma|samosa|chaat|pav\s+bhaji|vada\s+pav|pani\s+puri|bhel|dabeli|burger|pizza|pasta|sandwich|wrap|roll|soup|brownie|cake|gulab\s+jamun|rasmalai|custard|chikki|khichdi|tikka|kebab|masala|fried|momos?|thali|combo|pulao|manchurian|chilli)\b/i,

  // Cart, order, menu, confirmation & references to earlier results (no "from", no "that")
  /\b(?:cart|order|menu|yes|cancel|track|make\s+it|preview|confirm|place|remove|add|first\s+one|second\s+one|third\s+one|last\s+one|this\s+one|those|these|above|earlier|previous|another|again|same|highest\s+rated|best)\b/i,
];

function getMessageText(message: GateMessageLike): string {
  if (Array.isArray(message.parts)) {
    return message.parts
      .filter((p) => p.type === "text" && typeof p.text === "string")
      .map((p) => p.text as string)
      .join(" ")
      .trim();
  }
  if (typeof message.content === "string") {
    return message.content.trim();
  }
  return "";
}

/**
 * Returns true if the most recent assistant message in `history` is already
 * the deterministic ambiguity clarification question.
 */
export function isAlreadyAskedAmbiguity(
  history: readonly GateMessageLike[] = [],
): boolean {
  for (let i = history.length - 1; i >= 0; i--) {
    const msg = history[i];
    if (msg.role !== "assistant") continue;
    const text = getMessageText(msg).toLowerCase();
    if (!text) continue;
    if (
      text === AMBIGUOUS_REPLY_ENGLISH.toLowerCase() ||
      text === AMBIGUOUS_REPLY_HINGLISH.toLowerCase() ||
      AMBIGUOUS_PREFIXES.some((prefix) => text.startsWith(prefix))
    ) {
      return true;
    }
    return false;
  }
  return false;
}

export function buildAmbiguousReply(languageMode: LanguageMode): string {
  return languageMode === "hinglish"
    ? AMBIGUOUS_REPLY_HINGLISH
    : AMBIGUOUS_REPLY_ENGLISH;
}

/**
 * Returns true only when the message matches a vague food pattern AND has no
 * concrete signal (dish, cuisine, intent keyword, price, time, diet, or
 * cart/order/earlier-result reference), AND we did not already ask the
 * ambiguity question on the previous assistant turn.
 */
export function isAmbiguousRequest(
  latestUserText: string,
  history: readonly GateMessageLike[] = [],
): boolean {
  const cleaned = latestUserText.trim();
  if (!cleaned) {
    return false;
  }
  if (isAlreadyAskedAmbiguity(history)) {
    return false;
  }
  const matchesVague = VAGUE_PATTERNS.some((pattern) => pattern.test(cleaned));
  if (!matchesVague) {
    return false;
  }
  const hasConcrete = CONCRETE_SIGNAL_PATTERNS.some((pattern) =>
    pattern.test(cleaned),
  );
  return !hasConcrete;
}
