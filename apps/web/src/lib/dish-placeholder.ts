export interface DishPlaceholder {
  emoji: string;
  gradientClass: string;
}

const KEYWORD_PLACEHOLDERS: Array<{
  pattern: RegExp;
  emoji: string;
  gradientClass: string;
}> = [
  { pattern: /dosa|uttapam/i, emoji: "🥞", gradientClass: "from-amber-100 via-orange-100 to-yellow-100" },
  { pattern: /idli|vada|upma/i, emoji: "🍚", gradientClass: "from-orange-50 via-amber-50 to-stone-100" },
  { pattern: /biryani|pulao|fried rice|rice/i, emoji: "🍛", gradientClass: "from-orange-100 via-amber-100 to-red-100" },
  { pattern: /paneer|tikka|masala|curry|dal|makhani/i, emoji: "🍲", gradientClass: "from-orange-200 via-amber-100 to-orange-50" },
  { pattern: /pizza/i, emoji: "🍕", gradientClass: "from-red-100 via-orange-100 to-amber-100" },
  { pattern: /burger|sandwich/i, emoji: "🍔", gradientClass: "from-amber-100 via-orange-100 to-stone-100" },
  { pattern: /noodle|chowmein|hakka|manchurian|momos|chinese/i, emoji: "🍜", gradientClass: "from-red-50 via-orange-100 to-yellow-100" },
  { pattern: /cake|brownie|jamun|halwa|kheer|ice cream|dessert|sweet/i, emoji: "🍰", gradientClass: "from-pink-100 via-rose-50 to-amber-100" },
  { pattern: /salad|bowl|healthy|quinoa/i, emoji: "🥗", gradientClass: "from-emerald-100 via-lime-50 to-green-100" },
  { pattern: /chaat|samosa|pani puri|pav|street food|roll|wrap/i, emoji: "🌮", gradientClass: "from-yellow-100 via-orange-100 to-amber-50" },
  { pattern: /chai|tea|coffee|lassi|juice|shake/i, emoji: "☕", gradientClass: "from-amber-100 via-yellow-50 to-orange-100" },
  { pattern: /chicken|mutton|fish|prawn|seafood|egg/i, emoji: "🍗", gradientClass: "from-orange-100 via-red-50 to-amber-100" },
];

const FALLBACK_PLACEHOLDER: DishPlaceholder = {
  emoji: "🍽️",
  gradientClass: "from-orange-100 via-amber-50 to-yellow-50",
};

export function getDishPlaceholder(name: string, cuisine?: string | null): DishPlaceholder {
  const combined = `${name} ${cuisine ?? ""}`;
  for (const entry of KEYWORD_PLACEHOLDERS) {
    if (entry.pattern.test(combined)) {
      return { emoji: entry.emoji, gradientClass: entry.gradientClass };
    }
  }
  return FALLBACK_PLACEHOLDER;
}

export function sanitizeHttpsImageUrl(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}
