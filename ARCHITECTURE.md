# Architecture

## Web app notes

- The Next.js web app (`apps/web`) never exposes the backend Bearer token to browser JavaScript. All auth, profile, cart, and order calls go through Next.js Route Handlers, which store the token in an `httpOnly`, `sameSite=lax` cookie (`secure` in production).
- **Logout behavior:** `POST /api/auth/logout` only clears the session cookie in the browser because the backend (`apps/server`) does not have a logout/revocation endpoint. Issued tokens remain valid on the backend until they expire (30 days).
- **CSRF protection:** All state-changing cart/order proxy routes (`POST`, `PATCH`, `DELETE`) reject cross-site requests whose `Origin` or `Sec-Fetch-Site` header shows a different origin (`403 FORBIDDEN_ORIGIN`).

## Genie chat flow, shopping UI & confirmation gate

- `POST /api/chat` reads the `twiggy_session` `httpOnly` cookie (`401` if missing), connects to `BACKEND_URL + "/mcp"` over Streamable HTTP with `Authorization: Bearer <token>`, loads the 8 MCP tools (plus the Genie-only local `present_dishes` tool), and runs Vercel AI SDK `streamText` with Google Gemini (`GEMINI_MODEL`, required with no hardcoded default; `GEMINI_FALLBACK_MODELS` optional; `GEMINI_API_KEY`) capped at 6 steps (`maxDuration = 60`).
- Language mode is detected in `src/lib/language-mode.ts` and passed as a system instruction (`Reply in English.` or `Reply in Hinglish.`). Current India time (`Asia/Kolkata`) is included in the system prompt so Genie can reason about open hours.
- Per-turn duplicate-call guard (`src/lib/tool-dedup.ts`) caches only `search_restaurants` and `get_menu`, clears its cache on `add_to_cart`/`preview_order`/`place_order`/`cancel_order`, and never caches `view_cart` or `track_order`.
- `place_order` is protected in code by `src/lib/confirmation-gate.ts`:
  - **Normal orders (≤ ₹2,000, no unverified allergens):** require a typed explicit yes and matching `confirmation_id` from an earlier `preview_order`.
  - **High-value (> ₹2,000) or unverified-allergen orders:** render an in-chat `OrderConfirmCard` built directly from the `preview_order` tool result (never from model wording) with **Cancel** and **Proceed with order** buttons. A typed `"yes"` can no longer unlock either flag. Clicking **Proceed with order** sends a structured user message (`metadata: { action: "confirm_flags", confirmation_id, flags }`) that is persisted in `localStorage` history and read strictly from the incoming `/api/chat` request payload (stripped before reaching the model so the model cannot spoof it). Clicking **Cancel** sends `"Cancel this order"`, refusing `place_order` until a new preview is made. Restored or superseded previews older than 5 minutes render as **Expired** with disabled buttons.
  - **Defense in depth:** the backend (`apps/server`) still independently enforces its own high-value/allergen flags, single-use confirmation ticket, 5-minute expiry, and cart/price/address fingerprint on every `place_order` call.
- Dish cards in chat use deterministic gradient + emoji placeholders when `image_url` is absent (only `https://` URLs allowed; `IMAGE_HOSTS` controls Next.js remote image hosts). Cart drawer calls `preview` only when clicking **Review and order** (never on open) and requires an explicit **Proceed** modal for `> 2000` or unverified allergens. `/orders` groups orders by checkout (supporting legacy orders without `checkout_id`) and auto-refreshes every 15s while any order is active.

## Dev-only test clock (`TEST_NOW_IST`)

- Both `apps/server/src/clock.ts` and `apps/web/src/lib/clock.ts` export `now(): Date` and `getClockOffsetMs(): number`.
- When `TEST_NOW_IST` (format `"YYYY-MM-DDTHH:mm"`, interpreted in `Asia/Kolkata`) is set locally, a fixed startup offset is computed once (`testTime - realTime`) so the clock keeps ticking normally from that time. A loud warning is logged at startup when active; invalid values are ignored with a warning.
- `TEST_NOW_IST` is **always ignored** (with a logged warning) when `NODE_ENV=production`, `RENDER`, or `VERCEL` is set.
- `apps/web/src/app/page.tsx` passes the server's `clockOffsetMs` to `ChatClient` and `OrderConfirmCard` so confirmation card expiry stays aligned with the server clock.
- **Important testing note:** database rows stored under real time are compared against the test clock, so use a `TEST_NOW_IST` value **later than the current real time (on the same day)** when testing locally.
