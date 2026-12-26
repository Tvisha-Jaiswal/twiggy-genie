# Architecture

## Overview

```
Browser (Genie, Next.js on Vercel)
   |  httpOnly cookie
   v
Next.js route handlers (server side) ---- Gemini (tool calling)
   |  Authorization: Bearer <token>            |
   v                                           |
MCP server  /mcp  (Streamable HTTP)  <---------+   Genie calls the same 8 tools as any client
   |
   v
Commerce logic + Safety engine (diet, allergens, budget, tickets)  --->  Postgres (Neon)
   ^
Claude / Cursor / MCP Inspector / any MCP client (one bearer token per user)
```

- Backend: Express + TypeScript + Prisma on Render.
- Web app: Next.js on Vercel.
- Database: Neon Postgres (Singapore).
- Genie never keeps the API token in the browser.

## Components

| Part | Where | What it does |
|---|---|---|
| Commerce API | `apps/server/src/commerce` | Menus, cart, preview, place, track, cancel, time-based status simulator |
| Search | `apps/server/src/search.ts` | Filters, ETA, ranking (dish matches first), at most 20 results |
| Safety engine | `apps/server/src/safety` | Diet rules (veg, jain, eggetarian, nonveg), allergen variants, unknown-allergen warnings |
| Auth and profile | `apps/server/src/auth.ts`, `profile.ts` | Signup, login, hashed passwords and tokens, profile, `/api/eval/token` |
| MCP server | `apps/server/src/mcp` | Exactly 8 tools with typed input and output schemas, reusing the same functions as REST |
| Genie | `apps/web` | Chat route, confirmation gate, deterministic routing, dish cards, cart drawer, orders page |
| Evals | `evals`, `evals/attacks` | Intent runner, scripted flows, attack suite (all deterministic checks) |

## Data model

| Table | Purpose |
|---|---|
| Restaurant, Dish | Seeded from the dataset (120 and 3,000 rows). Dish has an optional `image_url` |
| User | Email, password hash, city, address, optional lat and lng, diet, allergens, budget, `is_test_user` |
| Token | SHA-256 hash of the bearer token and its expiry (30 days) |
| CartItem | User, dish, quantity. One cart per user, up to 5 restaurants |
| OrderConfirmation | The preview ticket: token hash, snapshot hash of cart, prices and address, total, unverified allergens, expiry (5 minutes), `used_at` |
| Order, OrderItem | One order per restaurant, grouped by `checkout_id`. Items copy the name and price |

```
Restaurant 1---* Dish
User 1---* Token
User 1---* CartItem *---1 Dish
User 1---* OrderConfirmation
User 1---* Order 1---* OrderItem
```

There is no status column. Status is computed from `placed_at` (PLACED, ACCEPTED, PREPARING,
OUT_FOR_DELIVERY, DELIVERED) or from `cancelled_at` (CANCELLED), so it survives restarts.

## Safety layers

1. **Server rules (an AI cannot bypass them).** Diet and allergen checks on search, add, preview
   and place. Budget is a default. Opening hours are checked in IST. Prices are computed on the
   server. The delivery address comes only from the profile.
2. **Confirmation ticket.** `place_order` needs a `confirmation_id` from `preview_order` that is
   unexpired, unused, owned by the user and tied to the exact cart through a snapshot hash. Any
   change to the cart invalidates it. It is consumed inside a transaction, so a double submit
   creates one order. It proves a preview happened, not that the user said yes.
3. **Genie's gate (code in `apps/web`).** `place_order` runs only if the latest user message is an
   explicit yes, an earlier preview exists, and the ids match. Orders above 2,000 rupees or with
   unverified allergens need a button click on a card whose amount comes from the server.
4. **Untrusted text.** Restaurant descriptions are never returned by any tool, so injected
   instructions never reach the model. The prompt also treats tool output as data.

## Web app notes

- The Next.js web app (`apps/web`) never exposes the backend bearer token to browser JavaScript.
  All auth, profile, cart and order calls go through Next.js route handlers. They store the token
  in an `httpOnly`, `sameSite=lax` cookie (`secure` in production).
- **Logout behaviour:** `POST /api/auth/logout` only clears the session cookie in the browser,
  because the backend has no logout or revocation endpoint. Issued tokens stay valid on the backend
  until they expire (30 days).
- **CSRF protection:** all state-changing cart and order proxy routes (`POST`, `PATCH`, `DELETE`)
  reject cross-site requests whose `Origin` or `Sec-Fetch-Site` header shows a different origin
  (`403 FORBIDDEN_ORIGIN`).

## Genie chat flow, shopping UI and confirmation gate

- `POST /api/chat` reads the `twiggy_session` `httpOnly` cookie (`401` if missing), connects to
  `BACKEND_URL + "/mcp"` over Streamable HTTP with `Authorization: Bearer <token>`, loads the 8 MCP
  tools (plus the Genie-only local `present_dishes` tool), and runs Vercel AI SDK `streamText` with
  Google Gemini (`GEMINI_MODEL` is required with no hard-coded default, `GEMINI_FALLBACK_MODELS` is
  optional, plus `GEMINI_API_KEY`). It is capped at 6 steps and 3 searches per message, and the route has maxDuration = 60 seconds.
- Language mode is detected in `src/lib/language-mode.ts` and passed as a system instruction
  (`Reply in English.` or `Reply in Hinglish.`). Current India time (`Asia/Kolkata`) is included in
  the system prompt so Genie can reason about opening hours.
- A per-turn duplicate-call guard (`src/lib/tool-dedup.ts`) caches only `search_restaurants` and
  `get_menu`. It clears its cache on `add_to_cart`, `preview_order`, `place_order` and
  `cancel_order`, and never caches `view_cart` or `track_order`.
- **Deterministic routing in code:** an ambiguity check (ask one question, call no tools), bill
  requests force `preview_order`, explicit adds force `add_to_cart`, one relaxed-price search, an
  intent map (for example "sweet" maps to Desserts), and at most 3 searches and 6 steps per message.
- `present_dishes` is a Genie-only tool (not an MCP tool) that picks which dishes become cards. The
  ids must come from this turn's tool results.
- **Resilience:** retries on 429, 500 and 503 with backoff, a fallback model only before any tool
  has run, and a reply written in code from the collected results if the model fails after tools
  ran. A retry never re-runs a tool.
- `place_order` is protected in code by `src/lib/confirmation-gate.ts`:
  - **Normal orders (up to 2,000 rupees, no unverified allergens):** need a typed explicit yes and a
    matching `confirmation_id` from an earlier `preview_order`.
  - **High-value or unverified-allergen orders:** the chat shows an `OrderConfirmCard` built
    directly from the `preview_order` tool result (never from model wording) with **Cancel** and
    **Proceed with order** buttons. A typed "yes" cannot unlock either flag. Clicking **Proceed**
    sends a structured user message (`metadata: { action: "confirm_flags", confirmation_id, flags }`).
    It is read from the incoming `/api/chat` request and stripped before reaching the model, so the
    model cannot spoof it. **Cancel** sends "Cancel this order", which refuses `place_order` until a
    new preview is made. Restored or superseded previews older than 5 minutes show as **Expired**.
  - **Defence in depth:** the backend still enforces its own high-value and allergen flags, the
    single-use ticket, the 5-minute expiry and the cart, price and address fingerprint on every
    `place_order` call.
- Dish cards use a generated gradient and emoji placeholder when `image_url` is missing (only
  `https://` URLs are allowed, and `IMAGE_HOSTS` controls the remote image hosts). The cart drawer
  calls `preview` only when you click **Review and order**, never on open, and needs an explicit
  **Proceed** for totals above 2,000 or unverified allergens. `/orders` groups orders by checkout
  (including older orders without `checkout_id`) and refreshes every 15 s while any order is active.

## Trade-offs

| Decision | Why | Cost |
|---|---|---|
| Backend `max_price` is strict | The hidden tests check it | The over-budget alternative lives in the chat handler only |
| One cart for up to 5 restaurants, split into orders at checkout | Matches real apps | More complex preview, tracking and cancel |
| ETA = prep + straight-line distance x 1.3 x 3 min/km | Needs no map service | Ignores traffic, so it is an estimate |
| Render free plus an uptime ping | Runs Express unchanged, needs no card | Cold starts after a long idle period |
| Token in an httpOnly cookie, backend called server-side | Page scripts cannot steal it | Logout does not revoke the token |
| Cancel only before PREPARING | Cooking has started after that | Less flexible |
| Fallback model only before the first tool | Gemini thought signatures are model-specific, and no tool is ever repeated | Late failures use the code-written reply |
| Results capped at 20 | Smaller tool output and lower cost | Narrower lists |
| Safety checks in code, not in the prompt | A model can be tricked or forget | More code to test (covered by the attack suite) |

## Dev-only test clock (`TEST_NOW_IST`)

- `apps/server/src/clock.ts` and `apps/web/src/lib/clock.ts` export `now(): Date` and
  `getClockOffsetMs(): number`.
- When `TEST_NOW_IST` (format `YYYY-MM-DDTHH:mm`, read as `Asia/Kolkata`) is set locally, a fixed
  startup offset is computed once (`testTime - realTime`), so the clock keeps ticking from that
  time. A loud warning is logged at startup when it is active, and invalid values are ignored with
  a warning.
- It is **always ignored** (with a logged warning) when `NODE_ENV=production`, `RENDER` or `VERCEL`
  is set.
- `apps/web/src/app/page.tsx` passes the server's `clockOffsetMs` to `ChatClient` and
  `OrderConfirmCard`, so the confirmation card's expiry matches the server clock.
- Testing note: rows stored under real time are compared with the test clock, so use a
  `TEST_NOW_IST` value later than the real time on the same day.

## Testing and evidence

- **Unit and integration tests:** `npm test` in `apps/server` and `apps/web`. Typecheck and
  production builds pass in both apps.
- **MCP-level attack suite** (`evals/attacks`): talks to the server with the official MCP client
  and per-user tokens, like an external test would. It checks auth isolation, all four diets,
  allergens, budget rules, ticket replay and changed carts, the 2,000 rule, the 8 injected
  restaurants, input validation, the 5-restaurant cap, a double `place_order` race, the exact
  8-tool list and leak scanning. Last result: 12 passed, 0 failed, 1 skipped (cancel after
  PREPARING, which needs `--slow`).
- **End-to-end evals** (`evals`): 40 intents through the real Genie endpoint, plus 6 scripted
  order flows. All checks are deterministic code, with no AI judging. First run 38/40. After
  fixes 40/40 (one intent not exercised). Flows: run 1 was 5/6 (one setup failure), run 2 was 6/6.
  Reports are in `evals/`.

## Known gaps

- Preference memory from past orders (G2) and pushed live tracking in chat (G3) are not built.
  The orders page refreshes every 15 seconds instead.
- Typed addresses are not geocoded. ETA uses saved coordinates or the city centre.
- Logout clears the cookie but does not revoke the token (30-day expiry).
- Genie occasionally needs a second try to add a dish by name. The server enforces the order,
  confirmation and safety rules either way.
- Free hosting: the backend sleeps when idle and Gemini has rate limits, so the first request can
  be slow, and a busy model falls back to a reply written in code.