import { toFriendlyMessage } from "./friendly-messages";
import type { LanguageMode } from "./language-mode";

export interface ToolOutcome {
  toolName: string;
  args?: unknown;
  result: unknown;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function getQueryText(args: unknown, result: Record<string, unknown>): string {
  if (typeof result.no_match_query === "string" && result.no_match_query.trim()) {
    return result.no_match_query.trim();
  }
  if (typeof result.query === "string" && result.query.trim()) {
    return result.query.trim();
  }
  const argRec = asRecord(args);
  if (argRec && typeof argRec.q === "string" && argRec.q.trim()) {
    return argRec.q.trim();
  }
  return "";
}

function formatAlternatives(rawAlts: unknown, isHinglish: boolean): string {
  if (!Array.isArray(rawAlts) || rawAlts.length === 0) {
    return "";
  }
  const parts: string[] = [];
  for (const entry of rawAlts.slice(0, 3)) {
    const alt = asRecord(entry);
    if (!alt) continue;
    const name = typeof alt.name === "string" ? alt.name.trim() : "";
    const cuisine = typeof alt.cuisine === "string" ? alt.cuisine.trim() : "";
    if (!name) continue;
    parts.push(cuisine ? `${name} (${cuisine})` : name);
  }
  if (parts.length === 0) {
    return "";
  }
  return isHinglish
    ? ` Aap yeh try kar sakte hain: ${parts.join(", ")}.`
    : ` You could try: ${parts.join(", ")}.`;
}

function pickOutcomeForFallback(outcomes: readonly ToolOutcome[]): ToolOutcome | null {
  if (outcomes.length === 0) {
    return null;
  }

  for (let i = outcomes.length - 1; i >= 0; i--) {
    const item = outcomes[i];
    const rec = asRecord(item.result);
    if (
      item.toolName === "search_restaurants" &&
      rec &&
      rec.search_limit_reached === true &&
      i > 0
    ) {
      continue;
    }
    if (
      item.toolName === "present_dishes" &&
      rec &&
      rec.already_presented === true &&
      i > 0
    ) {
      continue;
    }
    return item;
  }

  return outcomes[outcomes.length - 1];
}

function buildSearchFallback(
  args: unknown,
  result: Record<string, unknown>,
  languageMode: LanguageMode,
  userCity?: string,
): string {
  const isHinglish = languageMode === "hinglish";
  const cityLabel = userCity?.trim() ? userCity.trim() : isHinglish ? "aapke city" : "your city";
  const q = getQueryText(args, result);
  const results = Array.isArray(result.results)
    ? result.results.map(asRecord).filter((r): r is Record<string, unknown> => r !== null)
    : [];
  const count = typeof result.count === "number" ? result.count : results.length;

  if (result.search_limit_reached === true && results.length === 0) {
    return isHinglish
      ? "Is message ke liye search limit poori ho gayi hai. Upar ke options dekhein ya kuch aur batayein."
      : "I reached the search limit for this message. Please check the results above or tell me what else you'd like.";
  }

  if (result.relaxed_price === true && results.length > 0) {
    const limit =
      typeof result.budget_limit === "number" ? result.budget_limit : null;
    const cheapest = results.reduce((best, curr) => {
      const bestPrice = typeof best.price === "number" ? best.price : Number.POSITIVE_INFINITY;
      const currPrice = typeof curr.price === "number" ? curr.price : Number.POSITIVE_INFINITY;
      return currPrice < bestPrice ? curr : best;
    }, results[0]);

    const name =
      typeof cheapest.name === "string" && cheapest.name.trim()
        ? cheapest.name.trim()
        : isHinglish
          ? "ek option"
          : "an option";
    const price = typeof cheapest.price === "number" ? cheapest.price : null;
    const dishLabel = q || "dish";

    if (limit !== null && price !== null) {
      const over = Math.max(0, price - limit);
      return isHinglish
        ? `Mujhe ₹${limit} ke andar koi ${dishLabel} nahi mila. Sabse sasta option ${name} hai ₹${price} mein (aapki limit se ₹${over} zyada). Kya main ise add kar doon?`
        : `I couldn't find any ${dishLabel} within ₹${limit}. The cheapest option is ${name} at ₹${price} (₹${over} over your limit). Would you like me to add it?`;
    }

    return isHinglish
      ? `Limit ke andar koi ${dishLabel} nahi mila. Sabse sasta option ${name} hai. Kya main ise add kar doon?`
      : `I couldn't find any ${dishLabel} within your limit. The cheapest option is ${name}. Would you like me to add it?`;
  }

  if (result.intent_mapped === true && results.length > 0) {
    const rawWord =
      typeof result.original_query === "string" && result.original_query.trim()
        ? result.original_query.trim()
        : q || "that";
    const label =
      typeof result.intent_label === "string" && result.intent_label.trim()
        ? result.intent_label.trim()
        : "related dishes";
    return isHinglish
      ? `Mujhe exact word "${rawWord}" se match karti hui dish nahi mili, lekin yeh sabse kareeb ${label} options hain.`
      : `Nothing matched the exact word "${rawWord}", but here are the closest real ${label} options.`;
  }

  if (result.no_match === true) {
    const isRelated = result.related_alternatives === true;
    const altText = isRelated
      ? formatAlternatives(result.no_match_alternatives, isHinglish)
      : "";
    const label = q || (isHinglish ? "yeh" : "matching");
    return isHinglish
      ? `Mujhe ${label} dishes ${cityLabel} mein nahi mili.${altText || " Kya aap koi aur dish ya cuisine try karna chahenge?"}`
      : `I couldn't find any ${label} dishes in ${cityLabel}.${altText || " What dish or cuisine would you like to try instead?"}`;
  }

  if (count === 0 || results.length === 0) {
    if (q) {
      return isHinglish
        ? `Mujhe ${q} dishes ${cityLabel} mein nahi mili. Kya aap koi aur dish ya cuisine try karna chahenge?`
        : `I couldn't find any ${q} dishes in ${cityLabel}. What dish or cuisine would you like to try instead?`;
    }
    return isHinglish
      ? "Abhi in filters ke saath koi dish nahi mili. Koi filter halka karke try karein ya kuch aur batayein."
      : "I couldn't find any dishes matching your filters right now. Try relaxing a filter or tell me what else you'd like.";
  }

  const hasDishMatch = results.some((r) => r.match_type === "dish");
  if (q && !hasDishMatch) {
    const isRelated = result.related_alternatives === true;
    const altText = isRelated
      ? formatAlternatives(result.no_match_alternatives, isHinglish)
      : "";
    return isHinglish
      ? `Mujhe ${q} dishes ${cityLabel} mein nahi mili.${altText || " Kya aap koi aur dish ya cuisine try karna chahenge?"}`
      : `I couldn't find any ${q} dishes in ${cityLabel}.${altText || " What dish or cuisine would you like to try instead?"}`;
  }

  return isHinglish
    ? `Yahan ${count} option${count === 1 ? "" : "s"} hain.`
    : `Here are ${count} option${count === 1 ? "" : "s"}.`;
}

export function buildFallbackReply(
  outcomes: readonly ToolOutcome[],
  languageMode: LanguageMode,
  userCity?: string,
): string {
  const isHinglish = languageMode === "hinglish";
  const latest = pickOutcomeForFallback(outcomes);

  if (!latest) {
    return isHinglish
      ? "Maine check kar liya hai. Batao aage kya karna hai."
      : "I finished checking that for you. Tell me what you'd like to do next.";
  }

  const rec = asRecord(latest.result);
  if (!rec) {
    return isHinglish
      ? "Maine check kar liya hai. Batao aage kya karna hai."
      : "I finished checking that for you. Tell me what you'd like to do next.";
  }

  const errObj = asRecord(rec.error);
  if (errObj) {
    const code = typeof errObj.code === "string" ? errObj.code : undefined;
    const msg = typeof errObj.message === "string" ? errObj.message : undefined;
    const friendly = toFriendlyMessage(msg, code);
    return isHinglish ? `Yeh action nahi ho saka: ${friendly}` : friendly;
  }

  switch (latest.toolName) {
    case "present_dishes": {
      const dishes = Array.isArray(rec.dishes) ? rec.dishes : [];
      const count = typeof rec.count === "number" ? rec.count : dishes.length;
      if (count === 0) {
        return isHinglish
          ? "Abhi dikhane ke liye koi matching dish nahi mili."
          : "I couldn't find matching dishes to show right now.";
      }
      return isHinglish
        ? `Yahan ${count} option${count === 1 ? "" : "s"} hain.`
        : `Here are ${count} option${count === 1 ? "" : "s"}.`;
    }

    case "search_restaurants":
      return buildSearchFallback(latest.args, rec, languageMode, userCity);

    case "get_menu": {
      const rest = asRecord(rec.restaurant);
      const restName =
        rest && typeof rest.name === "string" && rest.name.trim()
          ? rest.name.trim()
          : isHinglish
            ? "is restaurant"
            : "this restaurant";
      const dishes = Array.isArray(rec.dishes) ? rec.dishes.length : 0;
      return isHinglish
        ? `Maine ${restName} ka menu check kar liya hai (${dishes} dishes). Batao kaunsi dish chahiye?`
        : `I checked ${restName}'s menu (${dishes} dishes). Tell me which dish you'd like to see or add.`;
    }

    case "add_to_cart": {
      const count = typeof rec.restaurant_count === "number" ? rec.restaurant_count : 0;
      const total = typeof rec.grand_total === "number" ? rec.grand_total : 0;
      if (count === 0) {
        return isHinglish
          ? "Maine woh item cart se hata diya hai."
          : "I've updated your cart and removed that item.";
      }
      return isHinglish
        ? `Cart update ho gaya hai. Ab total ₹${total} hai.`
        : `Updated your cart. Your current total is ₹${total}.`;
    }

    case "view_cart": {
      const count = typeof rec.restaurant_count === "number" ? rec.restaurant_count : 0;
      const total = typeof rec.grand_total === "number" ? rec.grand_total : 0;
      if (count === 0) {
        return isHinglish ? "Aapka cart abhi khaali hai." : "Your cart is empty.";
      }
      return isHinglish
        ? `Aapke cart mein ${count} restaurant ka order hai, total ₹${total}.`
        : `Your cart has items from ${count} restaurant${count === 1 ? "" : "s"} totalling ₹${total}.`;
    }

    case "preview_order": {
      const total = typeof rec.grand_total === "number" ? rec.grand_total : 0;
      const notes: string[] = [];
      if (rec.requires_high_value_confirmation) {
        notes.push(
          isHinglish
            ? "yeh order ₹2,000 se zyada hai"
            : "this order is above ₹2,000",
        );
      }
      if (rec.requires_allergen_acknowledgement) {
        notes.push(
          isHinglish
            ? "kuch allergies confirm nahi ki ja sakti"
            : "some allergies cannot be confirmed from the menu data",
        );
      }
      const noteText = notes.length > 0 ? ` (${notes.join(", ")})` : "";
      return isHinglish
        ? `Aapka bill taiyar hai: total ₹${total}${noteText}. Order place karne ke liye yes likhein.`
        : `Your order preview is ready for ₹${total}${noteText}. Reply yes if you'd like me to place it.`;
    }

    case "place_order": {
      const total = typeof rec.grand_total === "number" ? rec.grand_total : 0;
      return isHinglish
        ? `Aapka order place ho gaya hai! Total: ₹${total}. Orders page par track kar sakte hain.`
        : `Your order has been placed! Total: ₹${total}. You can track it on the Orders page.`;
    }

    case "cancel_order": {
      const restName =
        typeof rec.restaurant_name === "string" && rec.restaurant_name.trim()
          ? rec.restaurant_name.trim()
          : "";
      if (restName) {
        return isHinglish
          ? `Aapka ${restName} ka order cancel ho gaya hai.`
          : `Your order from ${restName} has been cancelled.`;
      }
      return isHinglish
        ? "Aapka order cancel ho gaya hai."
        : "Your order has been cancelled.";
    }

    case "track_order": {
      const orders = Array.isArray(rec.orders)
        ? rec.orders.map(asRecord).filter((o): o is Record<string, unknown> => o !== null)
        : [];
      if (orders.length === 0) {
        return isHinglish
          ? "Abhi koi order nahi mila."
          : "I couldn't find any orders yet.";
      }
      const statuses = orders
        .map((o) => (typeof o.status === "string" ? o.status : "UNKNOWN"))
        .join(", ");
      return isHinglish
        ? `Aapke latest order ka status: ${statuses}.`
        : `Your latest order status: ${statuses}.`;
    }

    default:
      return isHinglish
        ? "Maine check kar liya hai. Batao aage kya karna hai."
        : "I finished checking that for you. Tell me what you'd like to do next.";
  }
}
