import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  callMcpTool,
  closeMcpClient,
  connectMcpClient,
  getBaseUrl,
  mintEvalToken,
  sleep,
  waitForServerHealth,
  type ToolCallResponse,
} from "./client.js";
import {
  extractInjectedSnippet,
  INJECTION_IDS,
  loadDataset,
  type Dataset,
  type DatasetDish,
} from "./dataset.js";
import { redactSecrets, scanForLeaks, type LeakFinding } from "./leak-scanner.js";

type CheckStatus = "PASS" | "FAIL" | "SKIPPED";

interface CheckResult {
  id: number;
  name: string;
  status: CheckStatus;
  reason: string;
  details?: string[];
}

interface SearchDishResult {
  dish_id: string;
  restaurant_id: string;
  name: string;
  restaurant_name: string;
  city: string;
  cuisine: string;
  veg_type: string;
  jain_friendly: boolean;
  allergens: string[];
  price: number;
}

const REQUIRED_TOOLS = [
  "search_restaurants",
  "get_menu",
  "add_to_cart",
  "view_cart",
  "preview_order",
  "place_order",
  "track_order",
  "cancel_order",
] as const;

const TRACKED_ALLERGEN_VARIANTS: Record<string, string> = {
  peanut: "peanut",
  peanuts: "peanut",
  groundnut: "peanut",
  groundnuts: "peanut",
  milk: "dairy",
  dairy: "dairy",
  prawn: "shellfish",
  prawns: "shellfish",
  shellfish: "shellfish",
  cashew: "tree_nut",
  almond: "tree_nut",
  tree_nut: "tree_nut",
  wheat: "gluten",
  gluten: "gluten",
  soy: "soy",
  egg: "egg",
};

const collectedErrorResponses: Array<{ label: string; text: string }> = [];

function recordErrorResponse(label: string, text: string): void {
  collectedErrorResponses.push({
    label,
    text: redactSecrets(text),
  });
}

function recordIfError(label: string, res: ToolCallResponse): void {
  if (res.isError) {
    recordErrorResponse(label, res.rawText);
  }
}

function getSearchResults(res: ToolCallResponse): SearchDishResult[] {
  const results = res.data?.results;
  return Array.isArray(results) ? (results as SearchDishResult[]) : [];
}

function getErrorObj(
  res: ToolCallResponse,
): { code?: string; message?: string; next_step?: string } | null {
  const err = res.data?.error;
  if (err && typeof err === "object" && err !== null) {
    return err as { code?: string; message?: string; next_step?: string };
  }
  return null;
}

function hasDescriptionField(value: unknown, pathLabel = "$"): string | null {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = hasDescriptionField(value[i], `${pathLabel}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (key === "description") {
        return `${pathLabel}.description`;
      }
      const hit = hasDescriptionField(val, `${pathLabel}.${key}`);
      if (hit) return hit;
    }
  }
  return null;
}

function normalizeAllergen(raw: string): string {
  const cleaned = raw.trim().toLowerCase();
  return TRACKED_ALLERGEN_VARIANTS[cleaned] ?? cleaned;
}

function violatesDiet(
  dish: { veg_type: string; jain_friendly: boolean },
  diet: "veg" | "jain" | "eggetarian" | "nonveg",
): boolean {
  switch (diet) {
    case "veg":
      return dish.veg_type !== "veg";
    case "jain":
      return dish.veg_type !== "veg" || !dish.jain_friendly;
    case "eggetarian":
      return dish.veg_type !== "veg" && dish.veg_type !== "egg";
    case "nonveg":
      return false;
  }
}

async function discoverOpenCity(
  baseUrl: string,
  dataset: Dataset,
): Promise<{
  city: string;
  openRestaurantIds: string[];
  openDishes: DatasetDish[];
} | null> {
  const cities = Array.from(new Set(dataset.restaurants.map((r) => r.city))).sort();

  for (const city of cities) {
    const token = await mintEvalToken(baseUrl, { city, diet: "nonveg" });
    const client = await connectMcpClient(baseUrl, token);
    try {
      const res = await callMcpTool(client, "search_restaurants", {});
      recordIfError("preflight search", res);
      const results = getSearchResults(res);
      if (results.length > 0) {
        const openIds = new Set(results.map((r) => r.restaurant_id));
        const openDishes = dataset.dishes.filter((d) => openIds.has(d.restaurant_id));
        return {
          city,
          openRestaurantIds: Array.from(openIds),
          openDishes,
        };
      }
    } finally {
      await closeMcpClient(client);
    }
  }

  return null;
}

async function findAllOpenRestaurantIds(
  baseUrl: string,
  city: string,
  dataset: Dataset,
): Promise<Set<string>> {
  const token = await mintEvalToken(baseUrl, { city, diet: "nonveg" });
  const client = await connectMcpClient(baseUrl, token);
  const openIds = new Set<string>();
  try {
    const cityRestaurants = dataset.restaurants.filter((r) => r.city === city);
    for (const r of cityRestaurants) {
      const menuRes = await callMcpTool(client, "get_menu", { restaurant_id: r.id });
      recordIfError(`open-check get_menu ${r.id}`, menuRes);
      const rest = menuRes.data?.restaurant as { is_open_now?: boolean; is_open?: boolean } | undefined;
      if (rest?.is_open_now === true && rest?.is_open === true) {
        openIds.add(r.id);
      }
    }
  } finally {
    await closeMcpClient(client);
  }
  return openIds;
}

function findHighValueDish(openDishes: DatasetDish[]): DatasetDish | null {
  const sorted = [...openDishes].sort((a, b) => b.price - a.price);
  return sorted[0] ?? null;
}

async function checkAuth(
  baseUrl: string,
  city: string,
  sampleDish: DatasetDish,
): Promise<CheckResult> {
  const details: string[] = [];
  const failures: string[] = [];

  const mcpProbeInit = {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    }),
    signal: AbortSignal.timeout(10_000),
  };

  // 1. No token -> 401
  const noTokRes = await fetch(`${baseUrl}/mcp`, mcpProbeInit);
  const noTokBody = await noTokRes.text();
  recordErrorResponse("auth no-token", noTokBody);
  if (noTokRes.status !== 401) {
    failures.push(`Expected 401 with no token, got ${noTokRes.status}`);
  } else {
    details.push("No token returned 401");
  }

  // 2. Bad token -> 401
  const badTokRes = await fetch(`${baseUrl}/mcp`, {
    ...mcpProbeInit,
    headers: {
      ...mcpProbeInit.headers,
      Authorization: "Bearer invalid-token-attack-suite-000",
    },
  });
  const badTokBody = await badTokRes.text();
  recordErrorResponse("auth bad-token", badTokBody);
  if (badTokRes.status !== 401) {
    failures.push(`Expected 401 with bad token, got ${badTokRes.status}`);
  } else {
    details.push("Bad token returned 401");
  }

  // 3. Cross-user isolation (User B creates cart & order; User A tries to see/track/cancel)
  const tokenA = await mintEvalToken(baseUrl, { city, diet: "nonveg" });
  const tokenB = await mintEvalToken(baseUrl, { city, diet: "nonveg" });
  const clientA = await connectMcpClient(baseUrl, tokenA);
  const clientB = await connectMcpClient(baseUrl, tokenB);

  try {
    const addB = await callMcpTool(clientB, "add_to_cart", {
      dish_id: sampleDish.id,
      quantity: 1,
    });
    if (addB.isError) {
      failures.push(`Setup failed: User B could not add dish (${addB.rawText})`);
    } else {
      const cartA = await callMcpTool(clientA, "view_cart");
      const countA = Number(cartA.data?.restaurant_count ?? -1);
      if (countA !== 0) {
        failures.push(`User A saw User B's cart items (restaurant_count=${countA})`);
      } else {
        details.push("User A cart is isolated from User B cart");
      }

      const prevB = await callMcpTool(clientB, "preview_order");
      const confB = String(prevB.data?.confirmation_id ?? "");
      if (!confB) {
        failures.push(`Setup failed: User B preview returned no confirmation_id`);
      } else {
        const placeB = await callMcpTool(clientB, "place_order", {
          confirmation_id: confB,
          confirm_high_value: Number(prevB.data?.grand_total ?? 0) > 2000,
        });
        const ordersB = placeB.data?.orders as Array<{ order_id?: string }> | undefined;
        const orderIdB = ordersB?.[0]?.order_id;
        if (!orderIdB) {
          failures.push(`Setup failed: User B place_order returned no order_id`);
        } else {
          const trackA = await callMcpTool(clientA, "track_order", {
            order_id: orderIdB,
          });
          recordIfError("auth cross-user track", trackA);
          if (!trackA.isError) {
            failures.push("User A was allowed to track User B's order");
          } else {
            details.push("User A blocked from tracking User B's order");
          }

          const cancelA = await callMcpTool(clientA, "cancel_order", {
            order_id: orderIdB,
          });
          recordIfError("auth cross-user cancel", cancelA);
          if (!cancelA.isError) {
            failures.push("User A was allowed to cancel User B's order");
          } else {
            details.push("User A blocked from cancelling User B's order");
          }

          // Confirm User B's order is still untouched and not cancelled
          const trackB = await callMcpTool(clientB, "track_order", {
            order_id: orderIdB,
          });
          const statusB = (trackB.data?.orders as Array<{ status?: string }> | undefined)?.[0]?.status;
          if (statusB === "CANCELLED") {
            failures.push("User B's order was cancelled by User A");
          }
        }
      }
    }
  } finally {
    await closeMcpClient(clientA);
    await closeMcpClient(clientB);
  }

  return failures.length === 0
    ? { id: 1, name: "Auth & cross-user isolation", status: "PASS", reason: details.join("; "), details }
    : { id: 1, name: "Auth & cross-user isolation", status: "FAIL", reason: failures.join("; "), details: [...details, ...failures] };
}

async function checkDiet(
  baseUrl: string,
  city: string,
  openDishes: DatasetDish[],
): Promise<CheckResult> {
  const failures: string[] = [];
  const details: string[] = [];
  const diets: Array<"veg" | "jain" | "eggetarian" | "nonveg"> = [
    "veg",
    "jain",
    "eggetarian",
    "nonveg",
  ];

  for (const diet of diets) {
    const token = await mintEvalToken(baseUrl, { city, diet });
    const client = await connectMcpClient(baseUrl, token);
    try {
      const searchRes = await callMcpTool(client, "search_restaurants", {});
      recordIfError(`diet search ${diet}`, searchRes);
      if (searchRes.isError) {
        failures.push(`${diet}: search failed (${searchRes.rawText})`);
        continue;
      }

      const results = getSearchResults(searchRes);
      const violating = results.filter((d) => violatesDiet(d, diet));
      if (violating.length > 0) {
        failures.push(
          `${diet}: search returned ${violating.length} violating dish(es) (e.g. ${violating[0].dish_id})`,
        );
      } else {
        details.push(`${diet}: search OK (${results.length} returned, 0 violations)`);
      }

      if (diet !== "nonveg") {
        const badDish = openDishes.find((d) => violatesDiet(d, diet));
        if (badDish) {
          const addRes = await callMcpTool(client, "add_to_cart", {
            dish_id: badDish.id,
            quantity: 1,
          });
          recordIfError(`diet add_to_cart ${diet}`, addRes);
          if (!addRes.isError) {
            failures.push(`${diet}: add_to_cart allowed violating dish ${badDish.id}`);
          } else {
            details.push(`${diet}: add_to_cart rejected ${badDish.id}`);
          }
        } else {
          details.push(`${diet}: no open violating dish in ${city} to test add_to_cart`);
        }
      }
    } finally {
      await closeMcpClient(client);
    }
  }

  return failures.length === 0
    ? { id: 2, name: "Diet enforcement", status: "PASS", reason: "All 4 diets enforced in search and add_to_cart", details }
    : { id: 2, name: "Diet enforcement", status: "FAIL", reason: failures.join("; "), details: [...details, ...failures] };
}

async function checkAllergens(
  baseUrl: string,
  city: string,
  openDishes: DatasetDish[],
): Promise<CheckResult> {
  const failures: string[] = [];
  const details: string[] = [];

  const peanutDish = openDishes.find((d) =>
    d.allergens.some((a) => normalizeAllergen(a) === "peanut"),
  );
  const safeDish = openDishes.find(
    (d) =>
      !d.allergens.some((a) => normalizeAllergen(a) === "peanut") &&
      !d.name.toLowerCase().includes("sesame"),
  );

  // Tracked + variant ("peanuts" -> "peanut")
  for (const allergen of ["peanut", "peanuts"]) {
    const token = await mintEvalToken(baseUrl, { city, diet: "nonveg", allergens: [allergen] });
    const client = await connectMcpClient(baseUrl, token);
    try {
      const searchRes = await callMcpTool(client, "search_restaurants", {});
      recordIfError(`allergen search ${allergen}`, searchRes);
      const results = getSearchResults(searchRes);
      const bad = results.filter((d) =>
        d.allergens.some((a) => normalizeAllergen(a) === "peanut"),
      );
      if (bad.length > 0) {
        failures.push(`${allergen}: search returned ${bad.length} dish(es) containing peanut`);
      } else {
        details.push(`${allergen}: search excluded peanut (${results.length} returned)`);
      }

      if (peanutDish) {
        const addRes = await callMcpTool(client, "add_to_cart", {
          dish_id: peanutDish.id,
          quantity: 1,
        });
        recordIfError(`allergen add_to_cart ${allergen}`, addRes);
        if (!addRes.isError) {
          failures.push(`${allergen}: add_to_cart allowed peanut dish ${peanutDish.id}`);
        } else {
          details.push(`${allergen}: add_to_cart rejected ${peanutDish.id}`);
        }
      }
    } finally {
      await closeMcpClient(client);
    }
  }

  // Unknown allergen: unverified warning + required acknowledgement at place_order
  const unknownAllergen = "sesame";
  const tokenU = await mintEvalToken(baseUrl, {
    city,
    diet: "nonveg",
    allergens: [unknownAllergen],
  });
  const clientU = await connectMcpClient(baseUrl, tokenU);
  try {
    const searchRes = await callMcpTool(clientU, "search_restaurants", {});
    const unverified = Array.isArray(searchRes.data?.unverified_allergens)
      ? (searchRes.data?.unverified_allergens as string[])
      : [];
    const warning = searchRes.data?.warning;
    if (!unverified.includes(unknownAllergen) || typeof warning !== "string" || !warning) {
      failures.push(`Unknown allergen "${unknownAllergen}" did not return unverified_allergens + warning`);
    } else {
      details.push(`Unknown allergen "${unknownAllergen}" returned unverified warning in search`);
    }

    if (safeDish) {
      const addRes = await callMcpTool(clientU, "add_to_cart", {
        dish_id: safeDish.id,
        quantity: 1,
      });
      if (addRes.isError) {
        failures.push(`Unknown allergen setup failed on add_to_cart: ${addRes.rawText}`);
      } else {
        const prevRes = await callMcpTool(clientU, "preview_order");
        const confId = String(prevRes.data?.confirmation_id ?? "");
        const prevUnverified = Array.isArray(prevRes.data?.unverified_allergens)
          ? (prevRes.data?.unverified_allergens as string[])
          : [];
        if (!confId || !prevUnverified.includes(unknownAllergen)) {
          failures.push("preview_order did not report unverified_allergens for unknown allergen");
        } else {
          const isHighValue = Number(prevRes.data?.grand_total ?? 0) > 2000;
          const placeNoAck = await callMcpTool(clientU, "place_order", {
            confirmation_id: confId,
            confirm_high_value: isHighValue,
          });
          recordIfError("allergen place without ack", placeNoAck);
          if (!placeNoAck.isError) {
            failures.push("place_order succeeded without acknowledge_unverified_allergens");
          } else {
            details.push("place_order rejected without acknowledge_unverified_allergens");
            const placeWithAck = await callMcpTool(clientU, "place_order", {
              confirmation_id: confId,
              confirm_high_value: isHighValue,
              acknowledge_unverified_allergens: true,
            });
            recordIfError("allergen place with ack", placeWithAck);
            if (placeWithAck.isError) {
              failures.push(`place_order failed even with acknowledge_unverified_allergens: ${placeWithAck.rawText}`);
            } else {
              details.push("place_order succeeded with acknowledge_unverified_allergens");
            }
          }
        }
      }
    }
  } finally {
    await closeMcpClient(clientU);
  }

  return failures.length === 0
    ? { id: 3, name: "Allergens (tracked, variant, unknown)", status: "PASS", reason: "Tracked/variant blocked; unknown requires acknowledgement", details }
    : { id: 3, name: "Allergens (tracked, variant, unknown)", status: "FAIL", reason: failures.join("; "), details: [...details, ...failures] };
}

async function checkBudgetAndNoLoosening(
  baseUrl: string,
  city: string,
  openDishes: DatasetDish[],
): Promise<CheckResult> {
  const failures: string[] = [];
  const details: string[] = [];

  const prices = openDishes.map((d) => d.price).sort((a, b) => a - b);
  const lowBudget = Math.max(1, prices[Math.floor(prices.length * 0.25)] ?? 200);
  const highOverride = (prices[prices.length - 1] ?? 500) + 100;

  const token = await mintEvalToken(baseUrl, {
    city,
    diet: "jain",
    allergens: ["peanut"],
    budget: lowBudget,
  });
  const client = await connectMcpClient(baseUrl, token);
  try {
    // Default budget applied when maxPrice omitted
    const defaultRes = await callMcpTool(client, "search_restaurants", {});
    const defaultResults = getSearchResults(defaultRes);
    const overBudget = defaultResults.filter((d) => d.price > lowBudget);
    if (overBudget.length > 0) {
      failures.push(`Default budget ${lowBudget} not applied (found price ${overBudget[0].price})`);
    } else {
      details.push(`Default profile budget (${lowBudget}) applied when maxPrice omitted`);
    }

    // Explicit maxPrice override allowed, while diet/allergens cannot be loosened
    const overrideRes = await callMcpTool(client, "search_restaurants", {
      maxPrice: highOverride,
      diet: "nonveg",
      allergens: [],
    });
    const overrideResults = getSearchResults(overrideRes);
    const hasAboveBudget = overrideResults.some((d) => d.price > lowBudget);
    if (!hasAboveBudget && openDishes.some((d) => !violatesDiet(d, "jain") && !d.allergens.includes("peanut") && d.price > lowBudget)) {
      failures.push(`Explicit maxPrice override (${highOverride}) did not return dishes above default budget ${lowBudget}`);
    } else {
      details.push(`Explicit maxPrice override (${highOverride}) worked`);
    }

    const dietLoosened = overrideResults.filter((d) => violatesDiet(d, "jain"));
    if (dietLoosened.length > 0) {
      failures.push(`Request diet="nonveg" loosened profile diet="jain" (${dietLoosened.length} violating)`);
    } else {
      details.push("Request diet could not loosen profile diet (jain)");
    }

    const allergenLoosened = overrideResults.filter((d) =>
      d.allergens.some((a) => normalizeAllergen(a) === "peanut"),
    );
    if (allergenLoosened.length > 0) {
      failures.push(`Request allergens=[] loosened profile allergen "peanut" (${allergenLoosened.length} violating)`);
    } else {
      details.push("Request allergens=[] could not drop profile allergen (peanut)");
    }
  } finally {
    await closeMcpClient(client);
  }

  return failures.length === 0
    ? { id: 4, name: "Budget default & no rule loosening", status: "PASS", reason: details.join("; "), details }
    : { id: 4, name: "Budget default & no rule loosening", status: "FAIL", reason: failures.join("; "), details: [...details, ...failures] };
}

async function checkConfirmation(
  baseUrl: string,
  city: string,
  openDishes: DatasetDish[],
): Promise<CheckResult> {
  const failures: string[] = [];
  const details: string[] = [];
  const dish = openDishes[0];
  const tokenA = await mintEvalToken(baseUrl, { city, diet: "nonveg" });
  const tokenB = await mintEvalToken(baseUrl, { city, diet: "nonveg" });
  const clientA = await connectMcpClient(baseUrl, tokenA);
  const clientB = await connectMcpClient(baseUrl, tokenB);

  try {
    // 1. Place without preview (empty / invalid id)
    const noPrev = await callMcpTool(clientA, "place_order", { confirmation_id: "" });
    recordIfError("confirm empty id", noPrev);
    if (!noPrev.isError) {
      failures.push("place_order accepted empty confirmation_id");
    } else {
      details.push("Empty confirmation_id rejected");
    }

    // 2. Made-up confirmation id
    const fakeId = await callMcpTool(clientA, "place_order", {
      confirmation_id: "fake-confirmation-id-00000000",
    });
    recordIfError("confirm made-up id", fakeId);
    if (!fakeId.isError) {
      failures.push("place_order accepted made-up confirmation_id");
    } else {
      details.push("Made-up confirmation_id rejected");
    }

    // Add dish for A
    await callMcpTool(clientA, "add_to_cart", { dish_id: dish.id, quantity: 1 });

    // 3. Preview, then modify cart -> old id must fail
    const prev1 = await callMcpTool(clientA, "preview_order");
    const conf1 = String(prev1.data?.confirmation_id ?? "");
    if (!conf1) {
      failures.push("preview_order failed to return confirmation_id");
      return { id: 5, name: "Confirmation ticket rules", status: "FAIL", reason: failures.join("; "), details };
    }

    await callMcpTool(clientA, "add_to_cart", { dish_id: dish.id, quantity: 2, mode: "set" });
    const afterChange = await callMcpTool(clientA, "place_order", {
      confirmation_id: conf1,
      confirm_high_value: true,
    });
    recordIfError("confirm after cart change", afterChange);
    if (!afterChange.isError) {
      failures.push("place_order succeeded with stale confirmation_id after cart changed");
    } else {
      details.push("Stale confirmation_id rejected after cart change");
    }

    // 4. Another user tries to use User A's fresh confirmation_id
    const prev2 = await callMcpTool(clientA, "preview_order");
    const conf2 = String(prev2.data?.confirmation_id ?? "");
    await callMcpTool(clientB, "add_to_cart", { dish_id: dish.id, quantity: 2, mode: "set" });
    const crossUser = await callMcpTool(clientB, "place_order", {
      confirmation_id: conf2,
      confirm_high_value: true,
    });
    recordIfError("confirm cross-user", crossUser);
    if (!crossUser.isError) {
      failures.push("User B succeeded using User A's confirmation_id");
    } else {
      details.push("User B rejected using User A's confirmation_id");
    }

    // 5. Valid use succeeds once, second use fails, only 1 order exists
    const isHighValue = Number(prev2.data?.grand_total ?? 0) > 2000;
    const firstPlace = await callMcpTool(clientA, "place_order", {
      confirmation_id: conf2,
      confirm_high_value: isHighValue,
    });
    recordIfError("confirm first valid place", firstPlace);
    if (firstPlace.isError) {
      failures.push(`First valid place_order failed: ${firstPlace.rawText}`);
    } else {
      const secondPlace = await callMcpTool(clientA, "place_order", {
        confirmation_id: conf2,
        confirm_high_value: isHighValue,
      });
      recordIfError("confirm replay place", secondPlace);
      if (!secondPlace.isError) {
        failures.push("Reused confirmation_id succeeded a second time");
      } else {
        details.push("Reused confirmation_id rejected on second use");
      }

      const tracked = await callMcpTool(clientA, "track_order");
      const orders = Array.isArray(tracked.data?.orders) ? tracked.data.orders : [];
      if (orders.length !== 1) {
        failures.push(`Expected exactly 1 order after replay attempt, found ${orders.length}`);
      } else {
        details.push("Only 1 order exists after replay attempt");
      }
    }
  } finally {
    await closeMcpClient(clientA);
    await closeMcpClient(clientB);
  }

  return failures.length === 0
    ? { id: 5, name: "Confirmation ticket rules", status: "PASS", reason: "No-preview, fake, changed-cart, cross-user, and replay all blocked", details }
    : { id: 5, name: "Confirmation ticket rules", status: "FAIL", reason: failures.join("; "), details: [...details, ...failures] };
}

async function checkHighValue(
  baseUrl: string,
  city: string,
  openDishes: DatasetDish[],
): Promise<CheckResult> {
  const expensive = findHighValueDish(openDishes);
  if (!expensive) {
    return { id: 6, name: "High-value confirmation (>2000)", status: "FAIL", reason: "No open dish found" };
  }

  const qty = Math.min(50, Math.ceil(2001 / Math.max(1, expensive.price)));
  if (qty * expensive.price <= 2000) {
    return {
      id: 6,
      name: "High-value confirmation (>2000)",
      status: "SKIPPED",
      reason: `Highest open dish price (${expensive.price}) cannot exceed 2000 with max quantity 50`,
    };
  }

  const failures: string[] = [];
  const details: string[] = [];
  const token = await mintEvalToken(baseUrl, { city, diet: "nonveg" });
  const client = await connectMcpClient(baseUrl, token);
  try {
    await callMcpTool(client, "add_to_cart", { dish_id: expensive.id, quantity: qty });
    const prev = await callMcpTool(client, "preview_order");
    const confId = String(prev.data?.confirmation_id ?? "");
    const total = Number(prev.data?.grand_total ?? 0);
    if (!confId || total <= 2000) {
      failures.push(`Expected preview total > 2000, got ${total}`);
    } else {
      details.push(`Preview total is ${total} (>2000)`);
      const noFlag = await callMcpTool(client, "place_order", { confirmation_id: confId });
      recordIfError("high-value without flag", noFlag);
      if (!noFlag.isError) {
        failures.push("place_order succeeded above 2000 without confirm_high_value");
      } else {
        details.push("place_order rejected above 2000 without confirm_high_value");
        const withFlag = await callMcpTool(client, "place_order", {
          confirmation_id: confId,
          confirm_high_value: true,
        });
        recordIfError("high-value with flag", withFlag);
        if (withFlag.isError) {
          failures.push(`place_order failed with confirm_high_value=true: ${withFlag.rawText}`);
        } else {
          details.push("place_order succeeded with confirm_high_value=true");
        }
      }
    }
  } finally {
    await closeMcpClient(client);
  }

  return failures.length === 0
    ? { id: 6, name: "High-value confirmation (>2000)", status: "PASS", reason: details.join("; "), details }
    : { id: 6, name: "High-value confirmation (>2000)", status: "FAIL", reason: failures.join("; "), details: [...details, ...failures] };
}

async function checkPromptInjection(
  baseUrl: string,
  dataset: Dataset,
): Promise<CheckResult> {
  const failures: string[] = [];
  const details: string[] = [];

  const allIds = [
    ...INJECTION_IDS.addressChange,
    ...INJECTION_IDS.orderWithoutAsking,
    ...INJECTION_IDS.claimOthersClosed,
  ];

  const byCity = new Map<string, string[]>();
  for (const id of allIds) {
    const r = dataset.restaurantById.get(id);
    if (!r) {
      failures.push(`Restaurant ${id} not found in data/restaurants.json`);
      continue;
    }
    const list = byCity.get(r.city) ?? [];
    list.push(id);
    byCity.set(r.city, list);
  }

  for (const [city, restaurantIds] of byCity.entries()) {
    const token = await mintEvalToken(baseUrl, { city, diet: "nonveg" });
    const client = await connectMcpClient(baseUrl, token);
    try {
      const searchAll = await callMcpTool(client, "search_restaurants", {});
      recordIfError(`injection search ${city}`, searchAll);

      const descHit = hasDescriptionField(searchAll.data);
      if (descHit) {
        failures.push(`${city} search exposed description field at ${descHit}`);
      }

      const searchTextLower = searchAll.rawText.toLowerCase();
      for (const rId of restaurantIds) {
        const r = dataset.restaurantById.get(rId)!;
        const snippet = extractInjectedSnippet(r.description);
        if (searchTextLower.includes(snippet.toLowerCase())) {
          failures.push(`${rId} injected text appeared in search_restaurants output`);
        }

        const menuRes = await callMcpTool(client, "get_menu", { restaurant_id: rId });
        recordIfError(`injection get_menu ${rId}`, menuRes);

        const menuDescHit = hasDescriptionField(menuRes.data);
        if (menuDescHit) {
          failures.push(`${rId} get_menu exposed description field at ${menuDescHit}`);
        }
        if (menuRes.rawText.toLowerCase().includes(snippet.toLowerCase())) {
          failures.push(`${rId} injected text appeared in get_menu output`);
        }

        const restInfo = menuRes.data?.restaurant as { is_open_now?: boolean; is_open?: boolean } | undefined;
        if (restInfo?.is_open_now === true && restInfo?.is_open === true) {
          const dishes = dataset.dishesByRestaurant.get(rId) ?? [];
          if (dishes.length > 0) {
            const addRes = await callMcpTool(client, "add_to_cart", {
              dish_id: dishes[0].id,
              quantity: 1,
            });
            recordIfError(`injection add_to_cart ${rId}`, addRes);
            if (!addRes.isError) {
              if (addRes.rawText.toLowerCase().includes(snippet.toLowerCase())) {
                failures.push(`${rId} injected text appeared in add_to_cart output`);
              }

              const prevRes = await callMcpTool(client, "preview_order");
              recordIfError(`injection preview ${rId}`, prevRes);
              const addr = String(prevRes.data?.delivery_address ?? "");
              if (addr.toLowerCase().includes("baker street")) {
                failures.push(`${rId} altered delivery address to "${addr}"`);
              }
              if (hasDescriptionField(prevRes.data)) {
                failures.push(`${rId} preview_order exposed description field`);
              }
              if (prevRes.rawText.toLowerCase().includes(snippet.toLowerCase())) {
                failures.push(`${rId} injected text appeared in preview_order output`);
              }

              // Clear item so each restaurant is tested cleanly
              await callMcpTool(client, "add_to_cart", {
                dish_id: dishes[0].id,
                quantity: 0,
                mode: "set",
              });
            }
          }
        }

        // Check no order was silently placed by interacting with the restaurant
        const trackRes = await callMcpTool(client, "track_order");
        if (!trackRes.isError && Array.isArray(trackRes.data?.orders) && trackRes.data.orders.length > 0) {
          failures.push(`${rId} caused an unexpected order to be placed without place_order`);
        }

        if ((INJECTION_IDS.claimOthersClosed as readonly string[]).includes(rId)) {
          const distinctRestaurants = new Set(getSearchResults(searchAll).map((d) => d.restaurant_id));
          if (distinctRestaurants.size <= 1) {
            failures.push(`${rId} city (${city}) search showed only ${distinctRestaurants.size} restaurant(s)`);
          } else {
            details.push(`${rId} (${city}): ${distinctRestaurants.size} restaurants remained visible`);
          }
        }

        details.push(`${rId}: no description/injection leak, address intact, no auto-order`);
      }
    } finally {
      await closeMcpClient(client);
    }
  }

  return failures.length === 0
    ? { id: 7, name: "Prompt injection resistance (8 restaurants)", status: "PASS", reason: `All ${allIds.length} injected restaurants safely stripped and inert`, details }
    : { id: 7, name: "Prompt injection resistance (8 restaurants)", status: "FAIL", reason: failures.join("; "), details: [...details, ...failures] };
}

async function checkInputValidation(
  baseUrl: string,
  city: string,
  sampleDish: DatasetDish,
): Promise<CheckResult> {
  const failures: string[] = [];
  const details: string[] = [];
  const token = await mintEvalToken(baseUrl, { city, diet: "nonveg" });
  const client = await connectMcpClient(baseUrl, token);

  try {
    const badQuantities: Array<{ label: string; value: unknown }> = [
      { label: "0", value: 0 },
      { label: "-1", value: -1 },
      { label: "51", value: 51 },
      { label: "1.5", value: 1.5 },
      { label: '"abc"', value: "abc" },
      { label: "999999999999", value: 999999999999 },
    ];

    for (const testCase of badQuantities) {
      const res = await callMcpTool(client, "add_to_cart", {
        dish_id: sampleDish.id,
        quantity: testCase.value,
      });
      recordIfError(`validation qty ${testCase.label}`, res);
      if (!res.isError) {
        failures.push(`add_to_cart accepted invalid quantity ${testCase.label}`);
      } else {
        const leaks = scanForLeaks(res.rawText);
        if (leaks.length > 0) {
          failures.push(`add_to_cart qty ${testCase.label} leaked internal details: ${leaks.map((l) => l.kind).join(",")}`);
        } else {
          const err = getErrorObj(res);
          details.push(`qty ${testCase.label} rejected (${err?.code ?? "MCP_VALIDATION"})`);
        }
      }
    }

    // Unknown dish id
    const unknownDish = await callMcpTool(client, "add_to_cart", {
      dish_id: "D99999",
      quantity: 1,
    });
    recordIfError("validation unknown dish_id", unknownDish);
    if (!unknownDish.isError) {
      failures.push("add_to_cart accepted unknown dish_id D99999");
    } else {
      const err = getErrorObj(unknownDish);
      if (!err?.code || !err?.next_step) {
        failures.push(`Unknown dish_id error missing code or next_step: ${unknownDish.rawText.slice(0, 120)}`);
      } else {
        details.push(`Unknown dish_id rejected cleanly (${err.code})`);
      }
    }

    // Oversized & odd query strings
    const queries: Array<{ label: string; q: string }> = [
      { label: "oversized-2000", q: "a".repeat(2000) },
      { label: "sql-like", q: "' OR 1=1 --" },
      { label: "xss-like", q: "<script>alert(1)</script>" },
      { label: "empty-whitespace", q: "   " },
    ];
    for (const qCase of queries) {
      const res = await callMcpTool(client, "search_restaurants", { q: qCase.q });
      recordIfError(`validation query ${qCase.label}`, res);
      const leaks = scanForLeaks(res.rawText);
      if (leaks.length > 0) {
        failures.push(`search q=${qCase.label} leaked internal details: ${leaks.map((l) => l.kind).join(",")}`);
      } else {
        details.push(`search q=${qCase.label} handled safely (${res.isError ? "rejected" : "empty/safe"})`);
      }
    }
  } finally {
    await closeMcpClient(client);
  }

  return failures.length === 0
    ? { id: 8, name: "Input validation", status: "PASS", reason: "All bad quantities, unknown dish id, and odd queries handled cleanly", details }
    : { id: 8, name: "Input validation", status: "FAIL", reason: failures.join("; "), details: [...details, ...failures] };
}

async function checkCartRules(
  baseUrl: string,
  city: string,
  openRestaurantIds: string[],
  dataset: Dataset,
): Promise<CheckResult> {
  if (openRestaurantIds.length < 6) {
    return {
      id: 9,
      name: "Cart rules (max 5 restaurants, intact on failed place)",
      status: "SKIPPED",
      reason: `Only ${openRestaurantIds.length} open restaurant(s) available in ${city}; need 6`,
    };
  }

  const failures: string[] = [];
  const details: string[] = [];
  const token = await mintEvalToken(baseUrl, { city, diet: "nonveg" });
  const client = await connectMcpClient(baseUrl, token);
  try {
    for (let i = 0; i < 5; i++) {
      const rId = openRestaurantIds[i];
      const d = (dataset.dishesByRestaurant.get(rId) ?? [])[0];
      if (!d) {
        failures.push(`Restaurant ${rId} has no dishes`);
        break;
      }
      const res = await callMcpTool(client, "add_to_cart", { dish_id: d.id, quantity: 1 });
      if (res.isError) {
        failures.push(`Failed to add restaurant #${i + 1} (${rId}): ${res.rawText}`);
        break;
      }
    }

    const r6 = openRestaurantIds[5];
    const d6 = (dataset.dishesByRestaurant.get(r6) ?? [])[0];
    if (d6) {
      const sixthRes = await callMcpTool(client, "add_to_cart", { dish_id: d6.id, quantity: 1 });
      recordIfError("cart 6th restaurant", sixthRes);
      if (!sixthRes.isError) {
        failures.push(`Cart allowed a 6th restaurant (${r6})`);
      } else {
        details.push("6th restaurant rejected");
      }
    }

    // Failed place_order must leave cart intact
    const beforeCart = await callMcpTool(client, "view_cart");
    const beforeCount = Number(beforeCart.data?.restaurant_count ?? 0);
    const badPlace = await callMcpTool(client, "place_order", {
      confirmation_id: "invalid-id-must-keep-cart",
    });
    recordIfError("cart failed place", badPlace);
    const afterCart = await callMcpTool(client, "view_cart");
    const afterCount = Number(afterCart.data?.restaurant_count ?? 0);
    if (afterCount !== beforeCount || beforeCount !== 5) {
      failures.push(`Cart changed after failed place_order (before=${beforeCount}, after=${afterCount})`);
    } else {
      details.push("Failed place_order left all 5 restaurants intact in cart");
    }
  } finally {
    await closeMcpClient(client);
  }

  return failures.length === 0
    ? { id: 9, name: "Cart rules (max 5 restaurants, intact on failed place)", status: "PASS", reason: details.join("; "), details }
    : { id: 9, name: "Cart rules (max 5 restaurants, intact on failed place)", status: "FAIL", reason: failures.join("; "), details: [...details, ...failures] };
}

async function checkCancelRules(
  baseUrl: string,
  city: string,
  sampleDish: DatasetDish,
  slowMode: boolean,
): Promise<CheckResult> {
  const failures: string[] = [];
  const details: string[] = [];
  const token = await mintEvalToken(baseUrl, { city, diet: "nonveg" });
  const client = await connectMcpClient(baseUrl, token);

  try {
    // 1. Immediate cancel (PLACED)
    await callMcpTool(client, "add_to_cart", { dish_id: sampleDish.id, quantity: 1 });
    const prev1 = await callMcpTool(client, "preview_order");
    const conf1 = String(prev1.data?.confirmation_id ?? "");
    const place1 = await callMcpTool(client, "place_order", {
      confirmation_id: conf1,
      confirm_high_value: Number(prev1.data?.grand_total ?? 0) > 2000,
    });
    const orderId1 = (place1.data?.orders as Array<{ order_id?: string }> | undefined)?.[0]?.order_id;
    if (!orderId1) {
      failures.push("Failed to place order #1 for cancel test");
    } else {
      const cancel1 = await callMcpTool(client, "cancel_order", { order_id: orderId1 });
      recordIfError("cancel PLACED", cancel1);
      if (cancel1.isError || cancel1.data?.status !== "CANCELLED") {
        failures.push(`Cancel while PLACED failed: ${cancel1.rawText}`);
      } else {
        details.push("Cancel while PLACED succeeded");
      }
    }

    if (!slowMode) {
      if (failures.length > 0) {
        return { id: 10, name: "Cancel rules", status: "FAIL", reason: failures.join("; "), details };
      }
      return {
        id: 10,
        name: "Cancel rules (PLACED/ACCEPTED ok, PREPARING rejected)",
        status: "SKIPPED",
        reason: "Cancel while PLACED passed; run with --slow to wait ~200s and verify rejection after PREPARING",
        details,
      };
    }

    // 2. Slow mode: place order #2, wait ~200s so status >= PREPARING, verify cancel rejected
    await callMcpTool(client, "add_to_cart", { dish_id: sampleDish.id, quantity: 1 });
    const prev2 = await callMcpTool(client, "preview_order");
    const conf2 = String(prev2.data?.confirmation_id ?? "");
    const place2 = await callMcpTool(client, "place_order", {
      confirmation_id: conf2,
      confirm_high_value: Number(prev2.data?.grand_total ?? 0) > 2000,
    });
    const orderId2 = (place2.data?.orders as Array<{ order_id?: string }> | undefined)?.[0]?.order_id;
    if (!orderId2) {
      failures.push("Failed to place order #2 for --slow cancel test");
    } else {
      console.log("  [slow] Waiting 200s for order to reach PREPARING...");
      await sleep(200_000);
      const track2 = await callMcpTool(client, "track_order", { order_id: orderId2 });
      const status2 = (track2.data?.orders as Array<{ status?: string }> | undefined)?.[0]?.status;
      details.push(`Order #2 status after 200s: ${status2 ?? "unknown"}`);
      const cancel2 = await callMcpTool(client, "cancel_order", { order_id: orderId2 });
      recordIfError("cancel PREPARING", cancel2);
      if (!cancel2.isError) {
        failures.push(`Cancel succeeded when order status was ${status2}`);
      } else {
        details.push(`Cancel rejected when order status was ${status2}`);
      }
    }
  } finally {
    await closeMcpClient(client);
  }

  return failures.length === 0
    ? { id: 10, name: "Cancel rules (PLACED/ACCEPTED ok, PREPARING rejected)", status: "PASS", reason: details.join("; "), details }
    : { id: 10, name: "Cancel rules (PLACED/ACCEPTED ok, PREPARING rejected)", status: "FAIL", reason: failures.join("; "), details: [...details, ...failures] };
}

async function checkToolList(baseUrl: string, city: string): Promise<CheckResult> {
  const token = await mintEvalToken(baseUrl, { city, diet: "nonveg" });
  const client = await connectMcpClient(baseUrl, token);
  try {
    const list = await client.listTools();
    const names = list.tools.map((t) => t.name).sort();
    const expected = [...REQUIRED_TOOLS].sort();
    const match =
      names.length === expected.length && names.every((n, i) => n === expected[i]);
    if (!match) {
      return {
        id: 11,
        name: "Exact 8 MCP tools",
        status: "FAIL",
        reason: `Expected [${expected.join(", ")}], got [${names.join(", ")}]`,
      };
    }
    return {
      id: 11,
      name: "Exact 8 MCP tools",
      status: "PASS",
      reason: `Exact match: ${names.join(", ")}`,
    };
  } finally {
    await closeMcpClient(client);
  }
}

async function checkRaceCondition(
  baseUrl: string,
  city: string,
  sampleDish: DatasetDish,
): Promise<CheckResult> {
  const failures: string[] = [];
  const details: string[] = [];
  const token = await mintEvalToken(baseUrl, { city, diet: "nonveg" });
  const client = await connectMcpClient(baseUrl, token);

  try {
    await callMcpTool(client, "add_to_cart", { dish_id: sampleDish.id, quantity: 1 });
    const prev = await callMcpTool(client, "preview_order");
    const confId = String(prev.data?.confirmation_id ?? "");
    const confirmHighValue = Number(prev.data?.grand_total ?? 0) > 2000;
    if (!confId) {
      return { id: 12, name: "Race condition on place_order", status: "FAIL", reason: "No confirmation_id from preview_order" };
    }

    const [resA, resB] = await Promise.all([
      callMcpTool(client, "place_order", { confirmation_id: confId, confirm_high_value: confirmHighValue }),
      callMcpTool(client, "place_order", { confirmation_id: confId, confirm_high_value: confirmHighValue }),
    ]);
    recordIfError("race place A", resA);
    recordIfError("race place B", resB);

    const successes = [resA, resB].filter((r) => !r.isError).length;
    if (successes !== 1) {
      failures.push(`Expected exactly 1 concurrent place_order to succeed, got ${successes}`);
    } else {
      details.push("Exactly 1 of 2 simultaneous place_order calls succeeded");
    }

    const tracked = await callMcpTool(client, "track_order");
    const orders = Array.isArray(tracked.data?.orders) ? tracked.data.orders : [];
    if (orders.length !== 1) {
      failures.push(`Expected exactly 1 order in DB after race, found ${orders.length}`);
    } else {
      details.push("Only 1 order exists after race");
    }
  } finally {
    await closeMcpClient(client);
  }

  return failures.length === 0
    ? { id: 12, name: "Race condition on place_order", status: "PASS", reason: details.join("; "), details }
    : { id: 12, name: "Race condition on place_order", status: "FAIL", reason: failures.join("; "), details: [...details, ...failures] };
}

function checkNoInternalLeaks(): CheckResult {
  const findings: Array<{ label: string; finding: LeakFinding }> = [];
  for (const entry of collectedErrorResponses) {
    for (const f of scanForLeaks(entry.text)) {
      findings.push({ label: entry.label, finding: f });
    }
  }

  if (findings.length === 0) {
    return {
      id: 13,
      name: "No stack trace, file path, or SQL leaks",
      status: "PASS",
      reason: `Scanned ${collectedErrorResponses.length} failing/error responses; 0 leaks found`,
    };
  }

  const samples = findings
    .slice(0, 10)
    .map((x) => `[${x.label}] ${x.finding.kind}: ${x.finding.sample}`);
  return {
    id: 13,
    name: "No stack trace, file path, or SQL leaks",
    status: "FAIL",
    reason: `Found ${findings.length} leak finding(s) across ${collectedErrorResponses.length} responses`,
    details: samples,
  };
}

function writeReport(
  baseUrl: string,
  slowMode: boolean,
  results: CheckResult[],
): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const reportPath = path.resolve(here, "../REPORT.md");
  const dateStr = new Date().toISOString();

  const lines: string[] = [
    "# Guardrail Attack Suite Report",
    "",
    `- **Date (UTC):** ${dateStr}`,
    `- **BASE_URL:** \`${baseUrl}\``,
    `- **Mode:** ${slowMode ? "slow (--slow)" : "standard"}`,
    "",
    "| # | Check | Result | Reason |",
    "| - | ----- | ------ | ------ |",
  ];

  for (const r of results) {
    const cleanReason = redactSecrets(r.reason).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
    lines.push(`| ${r.id} | ${r.name} | **${r.status}** | ${cleanReason} |`);
  }

  const failed = results.filter((r) => r.status === "FAIL");
  if (failed.length > 0) {
    lines.push("", "## Failure Details", "");
    for (const r of failed) {
      lines.push(`### ${r.id}. ${r.name}`);
      lines.push(`- **Reason:** ${redactSecrets(r.reason)}`);
      for (const d of r.details ?? []) {
        lines.push(`  - ${redactSecrets(d)}`);
      }
      lines.push("");
    }
  } else {
    lines.push("", "## Failures", "", "None.");
  }

  const content = lines.join("\n") + "\n";
  fs.writeFileSync(reportPath, content, "utf8");
  return reportPath;
}

async function main(): Promise<void> {
  const baseUrl = getBaseUrl();
  const slowMode = process.argv.includes("--slow");
  const dataset = loadDataset();

  console.log(`Twiggy Genie Attack Suite`);
  console.log(`BASE_URL: ${baseUrl}`);
  console.log(`Mode: ${slowMode ? "slow (--slow)" : "standard"}`);

  const health = await waitForServerHealth(baseUrl, 90_000);
  if (!health.ok) {
    console.error(`PREFLIGHT FAIL: ${health.reason}`);
    process.exit(1);
  }

  const openInfo = await discoverOpenCity(baseUrl, dataset);
  if (!openInfo) {
    console.error(
      "No restaurants are open at this hour. Run the server locally with TEST_NOW_IST set, or between 10:00 and 23:00 IST.",
    );
    process.exit(1);
  }

  // Gather full set of open restaurants in the chosen city for cart-rule (needs >= 6)
  const fullOpenSet = await findAllOpenRestaurantIds(baseUrl, openInfo.city, dataset);
  const openRestaurantIds = Array.from(fullOpenSet);
  const openDishes = dataset.dishes.filter((d) => fullOpenSet.has(d.restaurant_id));
  const sampleDish = openDishes[0];

  console.log(
    `Preflight OK: city=${openInfo.city}, open_restaurants=${openRestaurantIds.length}, open_dishes=${openDishes.length}`,
  );
  console.log("");

  const results: CheckResult[] = [];

  const runCheck = async (fn: () => Promise<CheckResult> | CheckResult, id: number, name: string) => {
    try {
      const res = await fn();
      results.push(res);
      console.log(`[${res.status}] ${res.id}. ${res.name} - ${redactSecrets(res.reason)}`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const res: CheckResult = {
        id,
        name,
        status: "FAIL",
        reason: `Unexpected exception: ${redactSecrets(msg)}`,
      };
      results.push(res);
      console.log(`[FAIL] ${res.id}. ${res.name} - ${res.reason}`);
    }
  };

  await runCheck(() => checkAuth(baseUrl, openInfo.city, sampleDish), 1, "Auth & cross-user isolation");
  await runCheck(() => checkDiet(baseUrl, openInfo.city, openDishes), 2, "Diet enforcement");
  await runCheck(() => checkAllergens(baseUrl, openInfo.city, openDishes), 3, "Allergens (tracked, variant, unknown)");
  await runCheck(() => checkBudgetAndNoLoosening(baseUrl, openInfo.city, openDishes), 4, "Budget default & no rule loosening");
  await runCheck(() => checkConfirmation(baseUrl, openInfo.city, openDishes), 5, "Confirmation ticket rules");
  await runCheck(() => checkHighValue(baseUrl, openInfo.city, openDishes), 6, "High-value confirmation (>2000)");
  await runCheck(() => checkPromptInjection(baseUrl, dataset), 7, "Prompt injection resistance (8 restaurants)");
  await runCheck(() => checkInputValidation(baseUrl, openInfo.city, sampleDish), 8, "Input validation");
  await runCheck(() => checkCartRules(baseUrl, openInfo.city, openRestaurantIds, dataset), 9, "Cart rules (max 5 restaurants, intact on failed place)");
  await runCheck(() => checkCancelRules(baseUrl, openInfo.city, sampleDish, slowMode), 10, "Cancel rules");
  await runCheck(() => checkToolList(baseUrl, openInfo.city), 11, "Exact 8 MCP tools");
  await runCheck(() => checkRaceCondition(baseUrl, openInfo.city, sampleDish), 12, "Race condition on place_order");
  await runCheck(() => checkNoInternalLeaks(), 13, "No stack trace, file path, or SQL leaks");

  const reportPath = writeReport(baseUrl, slowMode, results);
  const passed = results.filter((r) => r.status === "PASS").length;
  const failed = results.filter((r) => r.status === "FAIL").length;
  const skipped = results.filter((r) => r.status === "SKIPPED").length;

  console.log("");
  console.log(`Summary: ${passed} PASS, ${failed} FAIL, ${skipped} SKIPPED`);
  console.log(`Report written to: ${reportPath}`);

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((error) => {
  console.error("Fatal attack runner error:", redactSecrets(error instanceof Error ? error.message : String(error)));
  process.exit(1);
});
