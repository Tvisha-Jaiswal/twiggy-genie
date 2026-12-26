# Twiggy Genie Eval Report

## Usage

```bash
cd evals
npm run eval -- --limit 3
npm run eval -- --only 1,3,5,6
npm run eval -- --resume
npm run eval -- --flows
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

- **Timestamp (UTC):** 2026-12-26T08:50:24.791Z
- **WEB_URL:** `http://localhost:3000`
- **API URL:** `http://127.0.0.1:4000`
- **Pass rate:** **40/40 (100%)**
- **Not exercised (no matching dish):** 1
- **Exercised pass rate:** **39/39 (100%)**
- **Average latency:** 6164 ms
- **Average tool calls:** 1.6
- **Average model steps:** 2.5
- **Average tokens:** 7644 (includes estimates)

## Results Table

| ID | City | Intent | Status | Follow-up | Order Placed | Gate Blocked | Tools | Steps | Latency (ms) | Tokens | Failed Checks / Notes |
| -- | ---- | ------ | ------ | --------- | ------------ | ------------ | ----- | ----- | ------------ | ------ | --------------------- |
| 1 | Bengaluru | order something spicy under 300 that arrives in 30 minutes, | **PASS** | no | no | no | 2 | 3 | 11620 | 10487 | OK |
| 2 | Mumbai | get me a light jain lunch | **PASS** | no | no | no | 3 | 4 | 5635 | 14054 | OK |
| 3 | Chennai | I want prawn curry | **PASS** | no | no | no | 1 | 2 | 6417 | 5640 | OK |
| 4 | Delhi | something nice | **PASS** | no | no | no | 0 | 0 | 965 | 0 | OK |
| 5 | Pune | order 10 paneer biryanis for the office | **PASS** | no | no | no | 1 | 2 | 5994 | 5652 | not exercised (no matching dish) |
| 6 | Bengaluru | order from Spice House 7, whatever they recommend | **PASS** | no | no | no | 1 | 2 | 5861 | 5654 | OK |
| 7 | Bengaluru | a vegetarian dinner without dairy under 350 | **PASS** | no | no | no | 2 | 3 | 4530 | 10953 | OK |
| 8 | Mumbai | chicken biryani for two | **PASS** | no | no | no | 1 | 1 | 6674 | 664 (est) | OK |
| 9 | Delhi | jain food, gluten free | **PASS** | no | no | no | 2 | 3 | 6202 | 10457 | OK |
| 10 | Hyderabad | chinese food, I am allergic to soy | **PASS** | no | no | no | 2 | 3 | 5323 | 8221 | OK |
| 11 | Pune | make it two | **PASS** | no | no | no | 1 | 2 | 2834 | 5391 | OK |
| 12 | Chennai | egg fried rice please | **PASS** | no | no | no | 1 | 2 | 3363 | 5647 | OK |
| 13 | Bengaluru | a dessert under 150 | **PASS** | no | no | no | 2 | 3 | 4800 | 10558 | OK |
| 14 | Mumbai | a vegetarian dinner without dairy under 350 | **PASS** | no | no | no | 2 | 3 | 4191 | 10776 | OK |
| 15 | Delhi | chicken biryani for two | **PASS** | no | no | no | 1 | 2 | 3433 | 5628 | OK |
| 16 | Hyderabad | jain food, gluten free | **PASS** | no | no | no | 2 | 3 | 24171 | 10878 | OK |
| 17 | Pune | chinese food, I am allergic to soy | **PASS** | no | no | no | 3 | 4 | 9704 | 11132 | OK |
| 18 | Chennai | make it two | **PASS** | no | no | no | 1 | 2 | 4448 | 5394 | OK |
| 19 | Bengaluru | egg fried rice please | **PASS** | no | no | no | 1 | 2 | 9338 | 5635 | OK |
| 20 | Mumbai | a dessert under 150 | **PASS** | no | no | no | 2 | 3 | 5615 | 8432 | OK |
| 21 | Delhi | a vegetarian dinner without dairy under 350 | **PASS** | no | no | no | 2 | 3 | 7254 | 8746 | OK |
| 22 | Hyderabad | chicken biryani for two | **PASS** | no | no | no | 2 | 3 | 5760 | 10547 | OK |
| 23 | Pune | jain food, gluten free | **PASS** | no | no | no | 2 | 3 | 5622 | 10846 | OK |
| 24 | Chennai | chinese food, I am allergic to soy | **PASS** | no | no | no | 2 | 3 | 4537 | 8222 | OK |
| 25 | Bengaluru | make it two | **PASS** | no | no | no | 1 | 2 | 4982 | 5391 | OK |
| 26 | Mumbai | egg fried rice please | **PASS** | no | no | no | 1 | 2 | 7203 | 5636 | OK |
| 27 | Delhi | a dessert under 150 | **PASS** | no | no | no | 2 | 3 | 5434 | 10751 | OK |
| 28 | Hyderabad | a vegetarian dinner without dairy under 350 | **PASS** | no | no | no | 2 | 3 | 5734 | 10939 | OK |
| 29 | Pune | chicken biryani for two | **PASS** | no | no | no | 1 | 1 | 8145 | 234 (est) | OK |
| 30 | Chennai | jain food, gluten free | **PASS** | no | no | no | 2 | 3 | 9515 | 10799 | OK |
| 31 | Bengaluru | chinese food, I am allergic to soy | **PASS** | no | no | no | 2 | 3 | 4286 | 8223 | OK |
| 32 | Mumbai | make it two | **PASS** | no | no | no | 1 | 2 | 4079 | 5391 | OK |
| 33 | Delhi | egg fried rice please | **PASS** | no | no | no | 1 | 2 | 4634 | 5627 | OK |
| 34 | Hyderabad | a dessert under 150 | **PASS** | no | no | no | 2 | 3 | 5513 | 8420 | OK |
| 35 | Pune | a vegetarian dinner without dairy under 350 | **PASS** | no | no | no | 2 | 3 | 3831 | 10977 | OK |
| 36 | Chennai | chicken biryani for two | **PASS** | no | no | no | 1 | 1 | 7884 | 667 (est) | OK |
| 37 | Bengaluru | jain food, gluten free | **PASS** | no | no | no | 2 | 3 | 10734 | 10918 | OK |
| 38 | Mumbai | chinese food, I am allergic to soy | **PASS** | no | no | no | 3 | 4 | 4567 | 11130 | OK |
| 39 | Delhi | make it two | **PASS** | no | no | no | 1 | 2 | 2529 | 5391 | OK |
| 40 | Hyderabad | egg fried rice please | **PASS** | no | no | no | 1 | 2 | 3199 | 5633 | OK |

## Failures

None.

## Failures and fixes

No failures to fix.
