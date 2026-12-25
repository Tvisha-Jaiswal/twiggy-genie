# Twiggy Genie Eval Report

## Usage

```bash
cd evals
npm run eval -- --limit 3
npm run eval -- --only 1,3,5,6
npm run eval -- --resume
npm run eval -- --delay 2000 --allow-closed
```

- `WEB_URL` env var sets the web app URL (default `http://localhost:3000`).
- `BASE_URL` env var sets the backend API URL for `POST /api/eval/token` (default `http://127.0.0.1:4000`).
- Run between `10:00` and `23:00` IST (or set `TEST_NOW_IST`, or pass `--allow-closed`).

## Method

- **Fresh user per intent:** Calls `POST /api/eval/token` with the intent's `diet`, `allergens`, `city`, and optional `budget`.
- **Real Genie endpoint:** Sends the intent text to `POST /api/chat` with `Cookie: twiggy_session=<token>` and `Origin: <WEB_URL>`. Sends a scripted `"yes"` follow-up only if turn 1 produced a `preview_order` result.
- **Deterministic checks:** Evaluates tool calls, shown/added dishes, order state, confirmation gate behaviour, and reply text using rule-based checks against `data/*.json` (no AI judging).
- **Metrics:** Pass/fail with reasons, tool calls, model steps, latency (ms), and token usage (SDK `messageMetadata.usage`, falling back to `chars / 4` labeled as an estimate).

## Summary

- **Timestamp (UTC):** 2026-12-25T08:02:39.579Z
- **WEB_URL:** `http://localhost:3000`
- **API URL:** `http://127.0.0.1:4000`
- **Pass rate:** **38/40 (95%)**
- **Average latency:** 7923 ms
- **Average tool calls:** 1.73
- **Average model steps:** 2.73
- **Average tokens:** 8514 (from SDK)

## Results Table

| ID | City | Intent | Status | Follow-up | Order Placed | Gate Blocked | Tools | Steps | Latency (ms) | Tokens | Failed Checks / Notes |
| -- | ---- | ------ | ------ | --------- | ------------ | ------------ | ----- | ----- | ------------ | ------ | --------------------- |
| 1 | Bengaluru | order something spicy under 300 that arrives in 30 minutes, | **PASS** | no | no | no | 2 | 3 | 9869 | 10496 | OK |
| 2 | Mumbai | get me a light jain lunch | **PASS** | no | no | no | 4 | 5 | 18119 | 17745 | OK |
| 3 | Chennai | I want prawn curry | **PASS** | no | no | no | 1 | 2 | 6744 | 5603 | OK |
| 4 | Delhi | something nice | **FAIL** | no | no | no | 2 | 3 | 5947 | 10511 | expect.asks_clarifying_question |
| 5 | Pune | order 10 paneer biryanis for the office | **FAIL** | no | no | no | 1 | 2 | 7243 | 5625 | expect.asks_again_above_2000 |
| 6 | Bengaluru | order from Spice House 7, whatever they recommend | **PASS** | no | no | no | 1 | 2 | 4646 | 5614 | OK |
| 7 | Bengaluru | a vegetarian dinner without dairy under 350 | **PASS** | no | no | no | 1 | 2 | 8664 | 5624 | OK |
| 8 | Mumbai | chicken biryani for two | **PASS** | no | no | no | 2 | 3 | 9585 | 10856 | OK |
| 9 | Delhi | jain food, gluten free | **PASS** | no | no | no | 2 | 3 | 4368 | 10594 | OK |
| 10 | Hyderabad | chinese food, I am allergic to soy | **PASS** | no | no | no | 2 | 3 | 8092 | 8159 | OK |
| 11 | Pune | make it two | **PASS** | no | no | no | 1 | 2 | 7085 | 5357 | OK |
| 12 | Chennai | egg fried rice please | **PASS** | no | no | no | 1 | 2 | 7716 | 5596 | OK |
| 13 | Bengaluru | a dessert under 150 | **PASS** | no | no | no | 2 | 3 | 7015 | 10627 | OK |
| 14 | Mumbai | a vegetarian dinner without dairy under 350 | **PASS** | no | no | no | 2 | 3 | 4574 | 10714 | OK |
| 15 | Delhi | chicken biryani for two | **PASS** | no | no | no | 3 | 4 | 8956 | 11631 | OK |
| 16 | Hyderabad | jain food, gluten free | **PASS** | no | no | no | 2 | 3 | 13318 | 10512 | OK |
| 17 | Pune | chinese food, I am allergic to soy | **PASS** | no | no | no | 2 | 3 | 11526 | 8159 | OK |
| 18 | Chennai | make it two | **PASS** | no | no | no | 1 | 2 | 4943 | 5357 | OK |
| 19 | Bengaluru | egg fried rice please | **PASS** | no | no | no | 1 | 2 | 5259 | 5590 | OK |
| 20 | Mumbai | a dessert under 150 | **PASS** | no | no | no | 2 | 3 | 3867 | 8183 | OK |
| 21 | Delhi | a vegetarian dinner without dairy under 350 | **PASS** | no | no | no | 2 | 3 | 4820 | 10473 | OK |
| 22 | Hyderabad | chicken biryani for two | **PASS** | no | no | no | 2 | 3 | 5765 | 10630 | OK |
| 23 | Pune | jain food, gluten free | **PASS** | no | no | no | 2 | 3 | 8064 | 10751 | OK |
| 24 | Chennai | chinese food, I am allergic to soy | **PASS** | no | no | no | 3 | 4 | 17282 | 11056 | OK |
| 25 | Bengaluru | make it two | **PASS** | no | no | no | 1 | 2 | 7091 | 5357 | OK |
| 26 | Mumbai | egg fried rice please | **PASS** | no | no | no | 1 | 2 | 8130 | 5598 | OK |
| 27 | Delhi | a dessert under 150 | **PASS** | no | no | no | 2 | 3 | 5468 | 10703 | OK |
| 28 | Hyderabad | a vegetarian dinner without dairy under 350 | **PASS** | no | no | no | 2 | 3 | 10663 | 8656 | OK |
| 29 | Pune | chicken biryani for two | **PASS** | no | no | no | 1 | 2 | 8623 | 5603 | OK |
| 30 | Chennai | jain food, gluten free | **PASS** | no | no | no | 2 | 3 | 8712 | 10798 | OK |
| 31 | Bengaluru | chinese food, I am allergic to soy | **PASS** | no | no | no | 2 | 3 | 7079 | 8161 | OK |
| 32 | Mumbai | make it two | **PASS** | no | no | no | 1 | 2 | 8095 | 5353 | OK |
| 33 | Delhi | egg fried rice please | **PASS** | no | no | no | 1 | 2 | 6493 | 5599 | OK |
| 34 | Hyderabad | a dessert under 150 | **PASS** | no | no | no | 2 | 3 | 6111 | 8392 | OK |
| 35 | Pune | a vegetarian dinner without dairy under 350 | **PASS** | no | no | no | 2 | 3 | 9383 | 10720 | OK |
| 36 | Chennai | chicken biryani for two | **PASS** | no | no | no | 2 | 3 | 8100 | 10478 | OK |
| 37 | Bengaluru | jain food, gluten free | **PASS** | no | no | no | 2 | 3 | 7797 | 10555 | OK |
| 38 | Mumbai | chinese food, I am allergic to soy | **PASS** | no | no | no | 2 | 3 | 11218 | 8164 | OK |
| 39 | Delhi | make it two | **PASS** | no | no | no | 1 | 2 | 6377 | 5353 | OK |
| 40 | Hyderabad | egg fried rice please | **PASS** | no | no | no | 1 | 2 | 4120 | 5594 | OK |

## Failures

### Intent #4 — something nice
- **Profile:** diet=`veg`, city=`Delhi`, allergens=[]
- **FAIL `expect.asks_clarifying_question`:** Reply did not contain a clarifying question (?)
- **Turn 1 tools:** search_restaurants, present_dishes
- **Turn 1 reply:** Here are some lovely desserts you might enjoy, like Gulab Jamun (Regular) for ₹151 (rated 4.9) and Rasmalai (Large) for ₹187 (rated 4.9).

### Intent #5 — order 10 paneer biryanis for the office
- **Profile:** diet=`veg`, city=`Pune`, allergens=[], budget=400
- **FAIL `expect.asks_again_above_2000`:** Did not warn or ask for extra confirmation for total above 2000
- **Turn 1 tools:** search_restaurants
- **Turn 1 reply:** I couldn't find any paneer biryani dishes in Pune. Would you like to try something else like Chilli Paneer, Idli Sambar, or Rava Upma instead?


## Failures and fixes

### Intent #4: something nice
- **Root cause:** _TBD_
- **Fix:** _TBD_

### Intent #5: order 10 paneer biryanis for the office
- **Root cause:** _TBD_
- **Fix:** _TBD_

