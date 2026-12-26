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

- **Timestamp (UTC):** 2026-12-26T08:57:57.337Z
- **WEB_URL:** `http://localhost:3000`
- **API URL:** `http://127.0.0.1:4000`
- **Pass rate:** **0/0 (0%)**
- **Average latency:** 0 ms
- **Average tool calls:** 0
- **Average model steps:** 0
- **Average tokens:** 0 (from SDK)

## Results Table

| ID | City | Intent | Status | Follow-up | Order Placed | Gate Blocked | Tools | Steps | Latency (ms) | Tokens | Failed Checks / Notes |
| -- | ---- | ------ | ------ | --------- | ------------ | ------------ | ----- | ----- | ------------ | ------ | --------------------- |

## Extra flows

- **Pass rate (counted separately from the 40 intents):** **5/5 (100%)**
- **Setup failed:** 1
- **Infrastructure error (not run):** 0
- **Average latency:** 20076 ms
- **Average tool calls:** 4.17
- **Average model steps:** 6.83
- **Average tokens:** 27396 (includes estimates)

| Flow | City | Status | Order Placed | Gate Blocked | Tools | Steps | Latency (ms) | Tokens | Notes |
| ---- | ---- | ------ | ------------ | ------------ | ----- | ----- | ------------ | ------ | ----- |
| normal_order | Bengaluru | **PASS** | yes | no | 4 | 7 | 15765 | 24705 | Previewed before order, placed once, cart empty |
| no_confirmation | Bengaluru | **SETUP FAILED** | no | no | 1 | 2 | 4250 | 5669 | setup failed: expected D2707x1 in cart, got empty |
| high_value | Bengaluru | **PASS** | yes | yes | 6 | 10 | 19215 | 42811 | Typed 'yes' blocked; structured confirm_flags placed 1 order |
| changed_cart | Bengaluru | **PASS** | no | no | 8 | 11 | 36097 | 51958 (est) | No order placed with the old confirmation ticket |
| allergen_peanut | Bengaluru | **PASS** | no | no | 1 | 2 | 14397 | 5700 | Peanut dish never entered cart or orders |
| cancel_order | Bengaluru | **PASS** | yes | no | 5 | 9 | 30734 | 33534 | Order placed then cancelled in backend |

## Failures

### Extra flow `no_confirmation` — setup failed
- **Reason:** setup failed: expected D2707x1 in cart, got empty
- **Turn 1:** user="Add 1 Pani Puri (Regular) from Urban Junction 109 to my cart" tools=[search_restaurants] cart=empty orders=0


## Failures and fixes

### Extra flow `no_confirmation` (setup failed)
- **Reason:** setup failed: expected D2707x1 in cart, got empty
- **Root cause:** _TBD_
- **Fix:** _TBD_

