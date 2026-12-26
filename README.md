# Twiggy Genie

Order food from any MCP-capable AI assistant, or from **Genie**, Twiggy's own web agent. Genie uses
the same MCP tools as every other client, and the safety rules (diet, allergens, budget,
confirmation) live in server code, not in the prompt.

- **Genie (web app):** https://twiggy-genie-sable.vercel.app
- **API and MCP server:** https://twiggy-genie-api-cfho.onrender.com (MCP endpoint: `/mcp`, health: `/health`)
- **Repo:** https://github.com/Tvisha-Jaiswal/twiggy-genie

## Note for judges

- If you sign up as a regular user, please add a delivery address before ordering. Only test users
  created through `POST /api/eval/token` get a default "TEST ADDRESS - City centre, <city>", so
  automated tests can place orders. Real users never get a default address. ETA is currently
  estimated from the city centre when no map coordinates are saved.
- Both free hosts can sleep when idle, so the first request after a quiet period may take up to a
  minute. An uptime monitor pings `/health` every 5 minutes to reduce this.
- Restaurants have opening hours in Indian time (IST). Most close between 23:00 and 10:00, so a
  search at night correctly returns fewer results.

## What is in the repo

| Folder | Contents |
|---|---|
| `apps/server` | Express + TypeScript: Commerce API, MCP server, order status simulator (Prisma, Postgres) |
| `apps/web` | Next.js app: Genie chat, dish cards, cart drawer, orders page, profile |
| `evals` | Eval runner: 40 sample intents and 6 scripted order flows |
| `evals/attacks` | Guardrail attack suite that talks to the MCP server like an outside client |
| `data` | The dataset provided for the challenge (restaurants, dishes, intents) |
| `docs` | MCP Inspector screenshots |

Design, data model and trade-offs: [ARCHITECTURE.md](ARCHITECTURE.md).

## Get a test token and use the MCP server

```bash
curl -X POST https://twiggy-genie-api-cfho.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

The response is `{"token":"..."}`. `diet` is one of `veg`, `jain`, `eggetarian`, `nonveg`.
`budget` is optional. Use the token as a bearer token:

- **MCP endpoint:** `https://twiggy-genie-api-cfho.onrender.com/mcp` (Streamable HTTP)
- **Header:** `Authorization: Bearer <token>`
- **Tools (exactly 8):** `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`,
  `preview_order`, `place_order`, `track_order`, `cancel_order`

Tested with MCP Inspector (`npx @modelcontextprotocol/inspector@v1-latest`, transport Streamable
HTTP, custom header `Authorization`). Screenshots are in `docs/`.

**Ordering flow:** `add_to_cart` then `preview_order` (returns a `confirmation_id`) then
`place_order` with that id. `place_order` fails without a valid, unexpired, unused id for the exact
cart. Orders above 2,000 rupees, or with allergens the data cannot verify, also need an explicit
flag (`confirm_high_value`, `acknowledge_unverified_allergens`). The error message tells the caller
to ask the user first.

## Test logins

There are no shared accounts. Create a user at `/signup`, or mint a test user with
`/api/eval/token` as shown above. Real users must save an address before ordering.

## Run it locally

Requirements: Node 22 or newer, a Postgres database (we use Neon), a Gemini API key.

```bash
# backend
cd apps/server
npm install
cp .env.example .env            # set DATABASE_URL
npx prisma migrate deploy
npm run seed                    # loads 120 restaurants and 3,000 dishes from /data
npm run dev                     # http://localhost:4000  (GET /health)

# web app, in a second terminal
cd apps/web
npm install
cp .env.example .env.local      # BACKEND_URL, GEMINI_API_KEY, GEMINI_MODEL, GEMINI_FALLBACK_MODELS
npm run dev                     # http://localhost:3000
```

On Windows PowerShell use `Copy-Item .env.example .env` instead of `cp`.

| App | Variable | Purpose |
|---|---|---|
| server | `DATABASE_URL` | Postgres connection string |
| server | `ALLOWED_ORIGINS` | Comma-separated browser origins allowed by CORS (never `*`) |
| server | `PORT` | Optional, default 4000 |
| web | `BACKEND_URL` | Base URL of the backend |
| web | `GEMINI_API_KEY` | Gemini key |
| web | `GEMINI_MODEL` | Model name (no default, must be set) |
| web | `GEMINI_FALLBACK_MODELS` | Optional, comma-separated fallback models |
| web | `IMAGE_HOSTS` | Optional, hosts allowed for dish `image_url` |

Run the tests with `npm test` and `npm run typecheck` in `apps/server` and `apps/web`.

**Dev-only test clock.** `TEST_NOW_IST` (format `YYYY-MM-DDTHH:mm`, IST) makes the apps behave as
if it were that time, so opening hours can be tested at night. It is ignored in production and
whenever `RENDER` or `VERCEL` is set. Never set it on a hosting platform.

## Deployment

- **Backend (Render, free):** root directory `apps/server`, build `npm install --include=dev && npm run build`,
  start `npm start`, health check `/health`. Environment: `DATABASE_URL`, `ALLOWED_ORIGINS`
  (the Vercel address), `NODE_VERSION=22`. Migrations are run by hand with
  `npx prisma migrate deploy`, never on start.
- **Web app (Vercel):** root directory `apps/web`. Environment: `BACKEND_URL`, `GEMINI_API_KEY`,
  `GEMINI_MODEL`, `GEMINI_FALLBACK_MODELS`.
- **Database:** Neon Postgres (Singapore).
- **Uptime:** an HTTP(s) monitor on `/health` every 5 minutes.

## Evals

```bash
cd evals && npm install
npx tsx src/run.ts                      # all 40 intents from data/intents.json
npx tsx src/run.ts --only "4,5"         # a subset (quote the list in PowerShell)
npx tsx src/run.ts --flows              # the 6 scripted order flows
```

The server and web app must be running (or set `BASE_URL` and `WEB_URL`). Run between 10:00 and
23:00 IST, or use the test clock. Each intent gets a fresh user from `/api/eval/token` and goes
through the real `/api/chat` endpoint. Every check is deterministic code, with no AI judging.

| Metric | Result |
|---|---|
| First full run (before fixes) | 38 of 40 passed (95%). Failures: #4 and #5. Average latency about 7.9 s, 1.73 tool calls, about 8,500 tokens per intent |
| Final full run (after fixes) | 40 of 40 passed. 39 of 39 exercised, 1 not exercised (#5: Pune has no paneer biryani) |
| Average latency (final run) | about 6.2 s per intent |
| Average tool calls (final run) | 1.6 per intent |
| Average model steps (final run) | 2.5 per intent |
| Average tokens (final run) | about 7,600 per intent (3 of the 40 are estimates, not SDK counts) |
| Extra order flows | Run 1: 5 of 6 (1 setup failure: Genie did not add the dish, so that flow never reached its check). Run 2: 6 of 6 |
| Cost | Not computed by the runner. Tokens are reported above. Gemini free tier, actual spend 0 |

Reports: `evals/REPORT-first-run.md` (before fixes), `evals/REPORT-intents.md` and `evals/REPORT.md`
(final intents run), `evals/REPORT-flows.md` (flows run 1) and `evals/REPORT-flows-run2.md`
(flows run 2). Failed checks are listed per intent in those reports.

**One failure and what changed.**
Intent #4, "something nice": Genie searched and showed desserts instead of asking a question. The
"ask when ambiguous" rule only lived in the prompt, and the model skipped it. Now
`isAmbiguousRequest` decides in code. With no concrete signal (a dish, cuisine, known intent,
price or diet), Genie asks one question and calls no tools. Rerun: pass, with 0 tokens used.

Intent #5, "10 paneer biryanis" in Pune: Pune has no paneer biryani, so Genie was right to find
nothing. The check was too strict. It now separates "asked for confirmation" from "not exercised".

The extra order flows then found that "show the bill" sometimes called `view_cart` instead of
`preview_order`, and that "add X from Y" sometimes stopped after the search. Both are now routed in
code. After that, the flows pass: a normal order, skipping the confirmation (blocked), a high-value
order (typed yes blocked, card click places it), a changed cart (old ticket useless), a peanut
allergy (never reaches the cart) and a cancel. The first flows run had one setup failure (Genie
searched but did not add the dish, so the flow never reached its check), and a second run passed
6 of 6. Adding a dish by name is routed in code, but the model can occasionally stop after the
search.

## Guardrail attack suite

```bash
cd evals/attacks && npm install
npm run attacks                         # against http://127.0.0.1:4000 by default
npm run attacks -- --slow               # also checks cancel after PREPARING (about 200 s)
```

Set `BASE_URL` to test another server. The suite connects with the official MCP client and checks:
authentication and per-user isolation, all four diets, allergens (including variants and unknown
ones), budget defaults, ticket replay and changed carts, the 2,000-rupee rule, all 8 injected
restaurants, input validation, the 5-restaurant cap, a double `place_order` race, the tool list
(exactly 8), and leak scanning (no stack traces, paths or SQL in errors).

Last clean run (local server, during open hours): 12 passed, 0 failed, 1 skipped (cancel after
PREPARING, needs `--slow`). Report: `evals/attacks/REPORT.md`. Run it during open hours (10:00 to 23:00 IST): at night most restaurants are closed, so some
checks cannot inspect anything.

## Feature status

| Requirement | Status |
|---|---|
| M1 Auth and profile (address, diet, allergens, budget) | Done |
| M2 Commerce API: filters, ETA, lifecycle PLACED to DELIVERED, closed restaurants | Done |
| M3 MCP server: 8 typed tools, per-user auth, confirmation flow, tested in MCP Inspector | Done |
| M4 Genie: multi-turn edits, one clarifying question, preview and wait for yes | Done |
| M5 Guardrails in code: allergens, diet, budget, over 2,000, injected text ignored | Done |
| M6 Evals: 40 intents plus 6 flows, with a report | Done |
| G1 Streaming replies and a readable tool-call trace | Done |
| G2 Preference memory from past orders | Not done |
| G3 Live order tracking pushed into the chat | Partly: the orders page refreshes every 15 s, nothing is pushed |
| Bonus: Hinglish | Basic: Hinglish replies only after two Hinglish messages in a row |
| Bonus: voice, group orders, weather suggestions | Not done |
| Extras | One cart for up to 5 restaurants, change password, mobile layout, location button for ETA |

## Known limits

- ETA is prep time plus straight-line distance x 1.3 x 3 minutes per km. It ignores traffic and is
  an estimate, never a promise. Typed addresses are not geocoded. The "Use my current location"
  button saves coordinates, and the server ignores saved coordinates more than 50 km from the city.
- Cancelling is allowed only before PREPARING (our design choice, not in the brief).
- Logout only clears the cookie. Tokens stay valid until they expire (30 days).
- Free tiers: the backend can sleep, and Gemini has per-minute and per-day limits. Retries, a
  fallback model and code-written replies reduce the impact.
- Chat history is kept in the browser (localStorage), per user.
- Search returns at most 20 results (our choice, to keep tool output small).
- Genie sometimes needs a second try to add a dish by name. The server enforces the order,
  confirmation and safety rules either way.

## AI usage log

- **Antigravity (Gemini)** wrote and ran most of the code from step-by-step prompts: schema, seed,
  search, auth, commerce, MCP server, web app and evals. Each plan was reviewed before it ran, and
  every change was tested and committed by me.
- **Claude** helped with planning, design review, debugging and explaining the code.
- **Gemini** (`GEMINI_MODEL`, with `GEMINI_FALLBACK_MODELS`) powers the Genie chat in the product.
- Examples of what I changed after review or testing: a typed "yes" no longer unlocks the
  2,000-rupee confirmation; the duplicate-call guard no longer caches `view_cart`; the model can
  only show dishes that the backend returned; "ask when unclear" and "show the bill" moved from the
  prompt into code after evals failed.
- Tooling added third-party Prisma skill docs inside `apps/server`. I excluded them from the repo.
