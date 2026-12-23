import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { wrapToolsWithGateAndTrimmer } from "./chat-handler";
import { buildGenieSystemPrompt } from "./chat-prompt";
import { selectDishGridsForTurn } from "./dish-card-filter";
import { buildFallbackReply } from "./fallback-reply";
import { resolveVagueIntent } from "./intent-map";
import { DUPLICATE_CALL_NOTE } from "./tool-dedup";

describe("vague intent map (exact whole-phrase matching from real dataset)", () => {
  it("maps 'something sweet', 'mithai', 'snack', and 'healthy' to real dataset cuisines", () => {
    const sweet = resolveVagueIntent("something sweet");
    assert.ok(sweet);
    assert.equal(sweet.cuisine, "Desserts");
    assert.equal(sweet.heading, "Desserts you might like");
    assert.ok(sweet.keywords.includes("Rasmalai"));
    assert.ok(sweet.keywords.includes("Gulab Jamun"));

    assert.equal(resolveVagueIntent("MITHAI")?.cuisine, "Desserts");
    assert.equal(resolveVagueIntent("snack")?.cuisine, "Street Food");
    assert.equal(resolveVagueIntent("healthy")?.cuisine, "Healthy");
  });

  it("does NOT map 'sweet corn soup', 'chaat hub', 'chaat', 'light', or 'drink'", () => {
    assert.equal(resolveVagueIntent("sweet corn soup"), null);
    assert.equal(resolveVagueIntent("chaat hub"), null);
    assert.equal(resolveVagueIntent("chaat"), null);
    assert.equal(resolveVagueIntent("light"), null);
    assert.equal(resolveVagueIntent("drink"), null);
  });

  it("takes exactly 2 backend searches for 'something sweet' with no price limit and keeps safety filters", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const { tools, getSearchCount } = wrapToolsWithGateAndTrimmer({
      rawTools: {
        search_restaurants: {
          execute: async (args: unknown) => {
            const rec = args as Record<string, unknown>;
            calls.push(rec);
            if (rec.cuisine === "Desserts") {
              return {
                results: [
                  {
                    dish_id: "D100",
                    restaurant_id: "R10",
                    name: "Gulab Jamun",
                    restaurant_name: "Sweet Treats",
                    cuisine: "Desserts",
                    veg_type: "veg",
                    price: 120,
                    eta_minutes: 25,
                    rating: 4.5,
                    restaurant_rating: 4.4,
                    match_type: "cuisine",
                  },
                  {
                    dish_id: "D101",
                    restaurant_id: "R10",
                    name: "Rasmalai",
                    restaurant_name: "Sweet Treats",
                    cuisine: "Desserts",
                    veg_type: "veg",
                    price: 150,
                    eta_minutes: 25,
                    rating: 4.9,
                    restaurant_rating: 4.4,
                    match_type: "cuisine",
                  },
                ],
              };
            }
            return { results: [] };
          },
        },
      },
      messages: [{ role: "user", parts: [{ type: "text", text: "best something sweet" }] }],
      logger: { log: () => undefined, warn: () => undefined },
    });

    const searchFn = (tools.search_restaurants as { execute: (a: unknown, o: unknown) => Promise<Record<string, unknown>> }).execute;
    const output = await searchFn(
      { q: "something sweet", diet: "veg", allergens: ["peanut"] },
      {},
    );

    assert.equal(calls.length, 2, "must take exactly 2 backend searches");
    assert.equal(getSearchCount(), 2);
    assert.equal(calls[0].q, "something sweet");
    assert.equal("q" in calls[1], false);
    assert.equal(calls[1].cuisine, "Desserts");
    assert.equal(calls[1].diet, "veg");
    assert.deepEqual(calls[1].allergens, ["peanut"]);

    assert.equal(output.intent_mapped, true);
    assert.equal(output.intent_label, "Desserts");
    assert.equal(output.intent_heading, "Desserts you might like");
    assert.equal(output.original_query, "something sweet");

    // Separate dedup key: repeating { cuisine: "Desserts", diet: "veg", allergens: ["peanut"] } hits cache
    const directCuisine = await searchFn(
      { cuisine: "Desserts", diet: "veg", allergens: ["peanut"] },
      {},
    );
    assert.equal(calls.length, 2);
    assert.equal(directCuisine.note, DUPLICATE_CALL_NOTE);

    // Repeating original { q: "something sweet", ... } returns STRICT cached result, not intent-mapped
    const repeatStrict = await searchFn(
      { q: "something sweet", diet: "veg", allergens: ["peanut"] },
      {},
    );
    assert.equal(calls.length, 2);
    assert.equal(repeatStrict.intent_mapped, undefined);

    // UI shows heading "Desserts you might like" and sorts by rating desc for "best"
    const grids = selectDishGridsForTurn(
      [{ toolName: "search_restaurants", input: { q: "something sweet" }, output }],
      "veg",
      "m1",
      "best something sweet",
    );
    assert.equal(grids.length, 1);
    assert.equal(grids[0].heading, "Desserts you might like");
    assert.deepEqual(
      grids[0].dishes.map((d) => d.name),
      ["Rasmalai", "Gulab Jamun"],
    );

    // Fallback reply does not claim mapped dishes match the exact word
    const fallback = buildFallbackReply(
      [{ toolName: "search_restaurants", args: { q: "something sweet" }, result: output }],
      "english",
      "Mumbai",
    );
    assert.match(fallback, /Nothing matched the exact word "something sweet"/i);
    assert.match(fallback, /closest real Desserts options/i);
  });

  it("prompt instructs Genie to use cuisine/concrete dishes and ask one clarifying question if still vague", () => {
    const prompt = buildGenieSystemPrompt("english", new Date(), "Mumbai");
    assert.match(prompt, /Desserts/);
    assert.match(prompt, /clarifying question/i);
    assert.match(prompt, /intent_mapped/i);
    assert.match(prompt, /without claiming they match the exact word/i);
  });
});
